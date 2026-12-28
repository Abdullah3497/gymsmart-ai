import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  ChatwootContact,
  ChatwootConversation,
  ChatwootInboundSyncJob,
  ChatwootMessage,
  ChatwootSyncJob,
  ChatwootWebhookReceipt,
  FollowUp,
  Gym,
  Member,
  MembershipPlan,
  OutboundMessage,
} from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { decryptIntegrationSecret } from '../utils/integrationSecrets.js';
import { isGeminiConfigured } from './gemini.js';
import { loadGymExtras } from './gymFacts.js';
import { sendWahaText } from './waha.js';
import { AUTO_REPLY_LIMITS, draftAutoReply } from './whatsappAutoReply.js';

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_BASE_MS = 30000;
const DEFAULT_RETRY_MAX_MS = 3600000;
const DEFAULT_MAX_SKEW_SECONDS = 300;
const WORKER_INTERVAL_MS = 15000;
const WORKER_BATCH_SIZE = 25;

let workerTimer;
let cycleRunning = false;

class ChatwootServiceError extends Error {
  constructor(code, { retryable = false, statusCode = 502 } = {}) {
    super(code);
    this.code = code;
    this.retryable = retryable;
    this.statusCode = statusCode;
  }
}

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

async function getApiConfig(gymId) {
  const gym = await Gym.findById(gymId).select(
    '+chatwootBaseUrl +chatwootAccountId +chatwootInboxId +chatwootApiTokenEncrypted +chatwootAiApiTokenEncrypted'
  );
  if (!gym) return null;
  const baseUrl = gym.chatwootBaseUrl || '';
  const accountId = gym.chatwootAccountId || '';
  const inboxId = gym.chatwootInboxId || '';
  const tokenCiphertext = gym.chatwootApiTokenEncrypted;
  const configuredValues = Boolean(baseUrl || accountId || inboxId || tokenCiphertext);
  if (!configuredValues) return null;
  if (
    !baseUrl ||
    !accountId ||
    !inboxId ||
    !tokenCiphertext ||
    !/^[1-9]\d*$/.test(accountId) ||
    !/^[1-9]\d*$/.test(inboxId)
  ) {
    throw new AppError('Chatwoot URL, token, account, and inbox must all be configured', 503);
  }

  const apiToken = decryptIntegrationSecret(tokenCiphertext);
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new AppError('Chatwoot URL is invalid', 503);
  }
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(process.env.NODE_ENV !== 'production' && localHost && url.protocol === 'http:'))
  ) {
    throw new AppError('Chatwoot URL must use HTTPS', 503);
  }

  return {
    baseUrl: url.origin,
    apiToken,
    aiApiToken: gym.chatwootAiApiTokenEncrypted
      ? decryptIntegrationSecret(gym.chatwootAiApiTokenEncrypted)
      : '',
    accountId,
    inboxId,
    timeout: positiveInteger(process.env.CHATWOOT_HTTP_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
  };
}

function maxAttempts() {
  return positiveInteger(process.env.CHATWOOT_MAX_ATTEMPTS, DEFAULT_MAX_ATTEMPTS);
}

function retryDelay(attempt) {
  const base = positiveInteger(process.env.CHATWOOT_RETRY_BASE_DELAY_MS, DEFAULT_RETRY_BASE_MS);
  const maximum = positiveInteger(process.env.CHATWOOT_RETRY_MAX_DELAY_MS, DEFAULT_RETRY_MAX_MS);
  return Math.min(base * (2 ** Math.min(attempt - 1, 20)), maximum);
}

function logEvent(level, event, details = {}) {
  const line = JSON.stringify({ level, event, ...details });
  if (level === 'error') console.error(line);
  else console.info(line);
}

function isRetryableStatus(status) {
  return status === 408 || status === 429 || status >= 500;
}

function chatwootErrorCode(error) {
  return error instanceof ChatwootServiceError ? error.code : 'chatwoot_worker_error';
}

function asId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const id = String(value);
  return /^[A-Za-z0-9._:-]{1,256}$/.test(id) ? id : '';
}

function numericId(value) {
  const id = asId(value);
  return /^[1-9]\d*$/.test(id) ? id : '';
}

function asExternalId(value) {
  if (typeof value !== 'string' || value.length > 256) return '';
  return /^[A-Za-z0-9._:@/-]{1,256}$/.test(value) ? value : '';
}

function objectValue(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function responseObject(payload) {
  const root = objectValue(payload);
  const wrapped = objectValue(root.payload);
  return objectValue(wrapped.contact || root.contact || root.payload || payload);
}

function responseArray(payload) {
  if (Array.isArray(payload)) return payload;
  const root = objectValue(payload);
  if (Array.isArray(root.payload)) return root.payload;
  if (Array.isArray(root.data)) return root.data;
  if (Array.isArray(root.messages)) return root.messages;
  if (Array.isArray(root.payload?.messages)) return root.payload.messages;
  return [];
}

function contactPhone(value) {
  if (typeof value !== 'string' || !/^[+0-9()\s.-]+$/.test(value)) return '';
  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = `92${digits.slice(1)}`;
  if (digits.length === 10 && digits.startsWith('3')) digits = `92${digits}`;
  return /^923\d{9}$/.test(digits) ? `+${digits}` : '';
}

function contactIdentifier(gymId, memberId) {
  return `gymsmart:${gymId.toString()}:${memberId.toString()}`;
}

function accountPath(config, path) {
  return `/api/v1/accounts/${config.accountId}${path}`;
}

async function chatwootRequest(config, path, { method = 'GET', body, fetchImpl = fetch } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeout);
  try {
    const response = await fetchImpl(new URL(path, config.baseUrl), {
      method,
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${config.apiToken}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new ChatwootServiceError(`chatwoot_http_${response.status}`, {
        retryable: isRetryableStatus(response.status),
        statusCode: response.status,
      });
    }

    if (response.status === 204) return {};
    try {
      return await response.json();
    } catch {
      throw new ChatwootServiceError('chatwoot_invalid_response');
    }
  } catch (error) {
    if (error instanceof ChatwootServiceError) throw error;
    if (error?.name === 'AbortError') {
      throw new ChatwootServiceError('chatwoot_timeout', { retryable: true, statusCode: 503 });
    }
    throw new ChatwootServiceError('chatwoot_network_error', { retryable: true, statusCode: 503 });
  } finally {
    clearTimeout(timeout);
  }
}

async function patchChatwootContact(config, contact, payload, fetchImpl) {
  const contactId = numericId(contact.id);
  if (!contactId) throw new ChatwootServiceError('chatwoot_contact_id_missing');
  const result = await chatwootRequest(
    config,
    accountPath(config, `/contacts/${encodeURIComponent(contactId)}`),
    { method: 'PATCH', body: payload, fetchImpl }
  );
  const updated = responseObject(result);
  return {
    ...contact,
    ...updated,
    id: numericId(updated.id) || contactId,
    contact_inboxes: updated.contact_inboxes || contact.contact_inboxes,
  };
}

function mappingUpdateFilter(mapping, leaseId) {
  return { _id: mapping._id, syncLeaseId: leaseId };
}

async function findChatwootContact(config, identifier, fetchImpl) {
  const query = new URLSearchParams({ q: identifier });
  const result = await chatwootRequest(
    config,
    accountPath(config, `/contacts/search?${query}`),
    { fetchImpl }
  );
  return responseArray(result).find((contact) => contact.identifier === identifier) || null;
}

function sourceIdForContact(contact, inboxId) {
  const inboxes = Array.isArray(contact.contact_inboxes) ? contact.contact_inboxes : [];
  const match = inboxes.find((item) => {
    const id = item.inbox?.id ?? item.inbox_id;
    return id !== undefined && String(id) === inboxId;
  });
  return asExternalId(match?.source_id || contact.source_id);
}

async function claimContactMapping({ gymId, memberId, config, now = new Date() }) {
  const mapping = await ChatwootContact.findOneAndUpdate(
    { gym: gymId, member: memberId },
    {
      $setOnInsert: {
        gym: gymId,
        member: memberId,
        accountId: config.accountId,
        inboxId: config.inboxId,
        status: 'pending',
        nextAttemptAt: now,
      },
    },
    { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true }
  );

  if (mapping.accountId !== config.accountId || mapping.inboxId !== config.inboxId) {
    mapping.accountId = config.accountId;
    mapping.inboxId = config.inboxId;
    mapping.contactId = null;
    mapping.sourceId = '';
    mapping.status = 'pending';
    mapping.lastError = '';
    await mapping.save();
  }

  const leaseId = randomUUID();
  const claimed = await ChatwootContact.findOneAndUpdate(
    {
      _id: mapping._id,
      $or: [
        { syncLeaseUntil: null },
        { syncLeaseUntil: { $exists: false } },
        { syncLeaseUntil: { $lte: now } },
      ],
    },
    {
      $set: {
        status: 'syncing',
        syncLeaseId: leaseId,
        syncLeaseUntil: new Date(now.getTime() + config.timeout * 3),
      },
      $inc: { attemptCount: 1 },
    },
    { returnDocument: 'after' }
  );

  if (!claimed) throw new ChatwootServiceError('chatwoot_contact_sync_in_progress', { statusCode: 409 });
  return { mapping: claimed, leaseId };
}

export async function syncMemberContact({ gymId, memberId, fetchImpl = fetch }) {
  const config = await getApiConfig(gymId);
  if (!config) throw new AppError('Chatwoot is not configured', 503);

  const member = await Member.findOne({ _id: memberId, gym: gymId });
  if (!member) throw new AppError('Member not found', 404);

  const { mapping, leaseId } = await claimContactMapping({ gymId, memberId, config });
  const identifier = contactIdentifier(gymId, memberId);
  const payload = {
    name: member.fullName,
    identifier,
    inbox_id: Number(config.inboxId),
    custom_attributes: {
      gymSmartGymId: gymId.toString(),
      gymSmartMemberId: memberId.toString(),
    },
    ...(member.email ? { email: member.email } : {}),
    ...(contactPhone(member.phone) ? { phone_number: contactPhone(member.phone) } : {}),
  };

  // Chatwoot allows a phone number on only one contact per account. If it rejects the contact
  // (422, e.g. "Phone number has already been taken" by a stale contact), save it without the
  // phone so the member's conversation, and any WhatsApp reply waiting on it, is not lost.
  const writeContact = async (write) => {
    try {
      return await write(payload);
    } catch (error) {
      if (!(error instanceof ChatwootServiceError) || error.statusCode !== 422 || !payload.phone_number) {
        throw error;
      }
      logEvent('warn', 'chatwoot_contact_phone_rejected', {
        gymId: gymId.toString(),
        memberId: memberId.toString(),
      });
      const { phone_number: _rejectedPhone, ...withoutPhone } = payload;
      return write(withoutPhone);
    }
  };

  try {
    let contact = null;
    if (mapping.contactId) {
      try {
        contact = await writeContact((body) => patchChatwootContact(
          config,
          { id: mapping.contactId, contact_inboxes: [{ inbox: { id: config.inboxId }, source_id: mapping.sourceId }] },
          body,
          fetchImpl
        ));
      } catch (error) {
        if (!(error instanceof ChatwootServiceError) || error.statusCode !== 404) throw error;
        mapping.contactId = null;
        mapping.sourceId = '';
        await ChatwootContact.updateOne(mappingUpdateFilter(mapping, leaseId), {
          $set: { contactId: null, sourceId: '' },
        });
      }
    }

    if (!contact) {
      const existing = await findChatwootContact(config, identifier, fetchImpl);
      if (existing) {
        contact = await writeContact((body) => patchChatwootContact(config, existing, body, fetchImpl));
      } else {
        try {
          const result = await writeContact((body) => chatwootRequest(config, accountPath(config, '/contacts'), {
            method: 'POST',
            body,
            fetchImpl,
          }));
          contact = responseObject(result);
        } catch (error) {
          if (!(error instanceof ChatwootServiceError) || error.statusCode !== 409) throw error;
          const duplicate = await findChatwootContact(config, identifier, fetchImpl);
          if (!duplicate) throw error;
          contact = await writeContact((body) => patchChatwootContact(config, duplicate, body, fetchImpl));
        }
      }
    }

    const contactId = numericId(contact.id);
    if (!contactId) throw new ChatwootServiceError('chatwoot_contact_id_missing');
    const sourceId = sourceIdForContact(contact, config.inboxId) || mapping.sourceId;
    const updated = await ChatwootContact.findOneAndUpdate(
      mappingUpdateFilter(mapping, leaseId),
      {
        $set: {
          accountId: config.accountId,
          inboxId: config.inboxId,
          contactId,
          sourceId,
          status: 'synced',
          attemptCount: 0,
          nextAttemptAt: null,
          lastError: '',
          syncLeaseId: '',
          syncLeaseUntil: null,
        },
      },
      { returnDocument: 'after' }
    );
    if (!updated) throw new ChatwootServiceError('chatwoot_contact_lease_lost', { retryable: true });
    return updated;
  } catch (error) {
    const code = chatwootErrorCode(error);
    const attempts = mapping.attemptCount;
    const retryAt =
      error.retryable && attempts < maxAttempts()
        ? new Date(Date.now() + retryDelay(attempts))
        : null;
    await ChatwootContact.updateOne(
      mappingUpdateFilter(mapping, leaseId),
      {
        $set: {
          status: 'failed',
          lastError: code,
          nextAttemptAt: retryAt,
          syncLeaseId: '',
          syncLeaseUntil: null,
        },
      }
    );
    throw error;
  }
}

/**
 * Re-queue a member's incoming WhatsApp messages whose Chatwoot sync failed permanently (for
 * example because the contact could not be saved). Called after a successful manual contact sync,
 * so fixing the contact also delivers the replies that were waiting on it. Returns the count.
 */
export async function requeueFailedInboundForMember({ gymId, memberId }) {
  const jobs = await ChatwootInboundSyncJob.find({ gym: gymId, member: memberId, status: 'failed' })
    .select('_id message')
    .limit(200);
  if (!jobs.length) return 0;
  const now = new Date();
  await ChatwootInboundSyncJob.updateMany(
    { _id: { $in: jobs.map((job) => job._id) }, gym: gymId, status: 'failed' },
    {
      $set: {
        status: 'queued',
        attemptCount: 0,
        nextAttemptAt: now,
        lastError: '',
        leaseId: '',
        leaseExpiresAt: null,
      },
    }
  );
  await ChatwootMessage.updateMany(
    { _id: { $in: jobs.map((job) => job.message) }, gym: gymId, direction: 'incoming', syncStatus: 'failed' },
    { $set: { syncStatus: 'pending', lastError: '' } }
  );
  return jobs.length;
}

async function mapConversation({ config, contact, member, gymId, fetchImpl }) {
  const leaseId = randomUUID();
  const now = new Date();
  const locked = await ChatwootContact.findOneAndUpdate(
    {
      _id: contact._id,
      $or: [
        { conversationLeaseUntil: null },
        { conversationLeaseUntil: { $exists: false } },
        { conversationLeaseUntil: { $lte: now } },
      ],
    },
    {
      $set: {
        conversationLeaseId: leaseId,
        conversationLeaseUntil: new Date(now.getTime() + config.timeout * 3),
      },
    },
    { returnDocument: 'after' }
  );
  if (!locked) throw new ChatwootServiceError('chatwoot_conversation_sync_in_progress', { retryable: true });

  try {
    let mapped = await ChatwootConversation.findOne({
      gym: gymId,
      member: member._id,
      accountId: config.accountId,
      inboxId: config.inboxId,
      status: { $in: ['open', 'pending'] },
    }).sort({ lastMessageAt: -1 });
    if (mapped) {
      // Staff may have resolved it in Chatwoot since; a resolved conversation is closed and the
      // member's next message starts a new one (which also hands the member back to the AI).
      let liveStatus = '';
      try {
        const live = responseObject(
          await chatwootRequest(
            config,
            accountPath(config, `/conversations/${encodeURIComponent(mapped.conversationId)}`),
            { fetchImpl }
          )
        );
        liveStatus = String(live.status || '').toLowerCase();
      } catch {
        return mapped; // cannot check right now: keep using the known conversation
      }
      if (!['resolved', 'snoozed'].includes(liveStatus)) return mapped;
      await ChatwootConversation.updateOne({ _id: mapped._id }, { $set: { status: liveStatus } });
    }

    const result = await chatwootRequest(
      config,
      accountPath(config, `/contacts/${encodeURIComponent(contact.contactId)}/conversations`),
      { fetchImpl }
    );
    const existing = responseArray(result).find((item) => {
      const inboxId = item.inbox_id ?? item.inbox?.id;
      return (
        String(inboxId) === config.inboxId &&
        !['resolved', 'snoozed'].includes(String(item.status || '').toLowerCase())
      );
    });

    let conversationId = numericId(existing?.id);
    let status = typeof existing?.status === 'string' ? existing.status : 'open';
    if (!conversationId) {
      if (!contact.sourceId) {
        throw new ChatwootServiceError('chatwoot_contact_inbox_source_missing');
      }
      const created = await chatwootRequest(config, accountPath(config, '/conversations'), {
        method: 'POST',
        body: {
          source_id: contact.sourceId,
          inbox_id: Number(config.inboxId),
          contact_id: Number(contact.contactId),
          status: 'open',
          custom_attributes: {
            gymSmartGymId: gymId.toString(),
            gymSmartMemberId: member._id.toString(),
          },
        },
        fetchImpl,
      });
      const response = responseObject(created);
      conversationId = numericId(response.id);
      status = typeof response.status === 'string' ? response.status : 'open';
      if (!conversationId) throw new ChatwootServiceError('chatwoot_conversation_id_missing');
    }

    try {
      mapped = await ChatwootConversation.findOneAndUpdate(
        { accountId: config.accountId, conversationId },
        {
          $setOnInsert: {
            gym: gymId,
            member: member._id,
            accountId: config.accountId,
            inboxId: config.inboxId,
            contactId: contact.contactId,
            conversationId,
          },
          $set: { status, lastMessageAt: new Date() },
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
      mapped = await ChatwootConversation.findOne({
        accountId: config.accountId,
        conversationId,
        gym: gymId,
        member: member._id,
      });
    }
    if (!mapped || mapped.gym.toString() !== gymId.toString() || mapped.member.toString() !== member._id.toString()) {
      throw new ChatwootServiceError('chatwoot_conversation_tenant_mismatch');
    }
    return mapped;
  } finally {
    await ChatwootContact.updateOne(
      { _id: contact._id, conversationLeaseId: leaseId },
      { $set: { conversationLeaseId: '', conversationLeaseUntil: null } }
    );
  }
}

async function syncOutboundMessage({ config, outbound, member, contact, fetchImpl }) {
  const conversation = await mapConversation({
    config,
    contact,
    member,
    gymId: outbound.gym,
    fetchImpl,
  });
  const providerMessageId = asExternalId(outbound.providerMessageId);
  const externalId = providerMessageId || outbound.idempotencyKey;
  let localMessage;
  try {
    localMessage = await ChatwootMessage.findOneAndUpdate(
      { accountId: config.accountId, externalId },
      {
        $setOnInsert: {
          gym: outbound.gym,
          member: member._id,
          accountId: config.accountId,
          conversationId: conversation.conversationId,
          externalId,
          providerMessageId,
          direction: 'outgoing',
          private: true,
          content: outbound.messageContent,
          syncStatus: 'pending',
        },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
    localMessage = await ChatwootMessage.findOne({ accountId: config.accountId, externalId });
  }
  if (
    !localMessage ||
    localMessage.gym.toString() !== outbound.gym.toString() ||
    localMessage.member.toString() !== member._id.toString()
  ) {
    throw new ChatwootServiceError('chatwoot_message_tenant_mismatch');
  }
  if (localMessage.syncStatus === 'synced' && localMessage.chatwootMessageId) {
    return { conversation, message: localMessage };
  }

  const messagesResult = await chatwootRequest(
    config,
    accountPath(config, `/conversations/${encodeURIComponent(conversation.conversationId)}/messages`),
    { fetchImpl }
  );
  const alreadyCreated = responseArray(messagesResult).find(
    (message) => message.source_id && String(message.source_id) === externalId
  );

  let created = alreadyCreated;
  if (!created) {
    created = responseObject(
      await chatwootRequest(
        config,
        accountPath(config, `/conversations/${encodeURIComponent(conversation.conversationId)}/messages`),
        {
          method: 'POST',
          body: {
            content: outbound.messageContent,
            message_type: 'outgoing',
            private: true,
            source_id: externalId,
          },
          fetchImpl,
        }
      )
    );
  }
  const chatwootMessageId = numericId(created.id);
  if (!chatwootMessageId) throw new ChatwootServiceError('chatwoot_message_id_missing');

  const message = await ChatwootMessage.findOneAndUpdate(
    { _id: localMessage._id, gym: outbound.gym, member: member._id },
    {
      $set: {
        conversationId: conversation.conversationId,
        chatwootMessageId,
        syncStatus: 'synced',
        lastError: '',
        sentAt: outbound.sentAt || new Date(),
      },
    },
    { returnDocument: 'after' }
  );
  return { conversation, message };
}

/**
 * Put a notification GymSmart sent a member on WhatsApp (welcome message, receipt, renewal
 * confirmation) into the member's Chatwoot conversation as a private note, creating the Chatwoot
 * contact and conversation if needed. So a new member appears in Chatwoot with their welcome
 * message. Runs on the gym computer after the WhatsApp send. Never throws; returns the outcome.
 */
export async function addMemberNoticeToChatwoot({ gymId, memberId, noticeId, text, fetchImpl = fetch }) {
  try {
    const config = await getApiConfig(gymId);
    if (!config) return 'off';
    const member = await Member.findOne({ _id: memberId, gym: gymId });
    if (!member || member.membershipStatus === 'archived') return 'skipped';
    const contact = await syncMemberContact({ gymId, memberId, fetchImpl });
    const conversation = await mapConversation({ config, contact, member, gymId, fetchImpl });
    const externalId = `gymsmart-notice:${noticeId}`;
    let local;
    try {
      local = await ChatwootMessage.findOneAndUpdate(
        { accountId: config.accountId, externalId },
        {
          $setOnInsert: {
            gym: gymId,
            member: member._id,
            accountId: config.accountId,
            conversationId: conversation.conversationId,
            externalId,
            direction: 'outgoing',
            private: true,
            content: text,
            syncStatus: 'pending',
            sentAt: new Date(),
          },
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
      local = await ChatwootMessage.findOne({ accountId: config.accountId, externalId });
    }
    if (!local || local.member.toString() !== member._id.toString()) return 'failed';
    if (local.syncStatus === 'synced') return 'duplicate';
    const created = responseObject(
      await chatwootRequest(
        config,
        accountPath(config, `/conversations/${encodeURIComponent(conversation.conversationId)}/messages`),
        {
          method: 'POST',
          body: { content: text, message_type: 'outgoing', private: true, source_id: externalId },
          fetchImpl,
        }
      )
    );
    const chatwootMessageId = numericId(created.id);
    await ChatwootMessage.updateOne(
      { _id: local._id },
      { $set: { syncStatus: 'synced', lastError: '', conversationId: conversation.conversationId, ...(chatwootMessageId ? { chatwootMessageId } : {}) } }
    );
    return 'synced';
  } catch (error) {
    logEvent('error', 'chatwoot_member_notice_failed', { gymId: String(gymId), errorCode: chatwootErrorCode(error) });
    return 'failed';
  }
}

/** Delete a member's contact (and so their conversations) in Chatwoot. Best effort; never throws. */
export async function deleteChatwootContactsForMember({ gymId, memberId, fetchImpl = fetch }) {
  try {
    const config = await getApiConfig(gymId);
    if (!config) return 'off';
    const mappings = await ChatwootContact.find({ gym: gymId, member: memberId, contactId: { $ne: null } }).select('contactId');
    for (const mapping of mappings) {
      const contactId = numericId(mapping.contactId);
      if (!contactId) continue;
      try {
        await chatwootRequest(config, accountPath(config, `/contacts/${encodeURIComponent(contactId)}`), { method: 'DELETE', fetchImpl });
      } catch (error) {
        if (!(error instanceof ChatwootServiceError) || error.statusCode !== 404) throw error;
      }
    }
    return 'deleted';
  } catch (error) {
    logEvent('error', 'chatwoot_contact_delete_failed', { gymId: String(gymId), errorCode: chatwootErrorCode(error) });
    return 'failed';
  }
}

async function syncOneOutboundJob(job, { config, fetchImpl }) {
  const outbound = await OutboundMessage.findOne({
    _id: job.outbound,
    gym: job.gym,
    member: job.member,
    status: { $in: ['sent', 'delivered'] },
  });
  if (!outbound) throw new ChatwootServiceError('outbound_message_not_ready', { statusCode: 409 });

  const followUp = await FollowUp.findOne({
    _id: outbound.followUp,
    gym: outbound.gym,
    approvedBy: { $ne: null },
    approvedAt: { $ne: null },
    approvedMessage: outbound.messageContent,
  });
  if (!followUp) throw new ChatwootServiceError('outbound_message_not_approved', { statusCode: 403 });

  const member = await Member.findOne({ _id: outbound.member, gym: outbound.gym });
  if (!member) throw new ChatwootServiceError('outbound_member_not_found', { statusCode: 404 });
  const contact = await syncMemberContact({
    gymId: outbound.gym,
    memberId: member._id,
    fetchImpl,
  });
  return syncOutboundMessage({ config, outbound, member, contact, fetchImpl });
}

function createWebhookSignature({ secret, timestamp, rawBody }) {
  const digest = createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest('hex');
  return `sha256=${digest}`;
}

export function signChatwootWebhook({ secret, timestamp, rawBody }) {
  return createWebhookSignature({ secret, timestamp, rawBody });
}

async function getWebhookConfig(req) {
  const body = objectValue(req.body);
  const message = eventMessage(body);
  const accountId = resolveEventId(body, message);
  if (!accountId) throw new AppError('Invalid Chatwoot webhook event', 401);
  const gym = await Gym.findOne({ chatwootAccountId: accountId }).select(
    '+chatwootInboxId +chatwootWebhookSecretEncrypted'
  );
  if (!gym?.chatwootWebhookSecretEncrypted) {
    throw new AppError('Chatwoot webhook configuration not found', 401);
  }
  return {
    gymId: gym._id,
    accountId,
    inboxId: gym.chatwootInboxId,
    secret: decryptIntegrationSecret(gym.chatwootWebhookSecretEncrypted),
    maxSkew: positiveInteger(
      process.env.CHATWOOT_WEBHOOK_MAX_SKEW_SECONDS,
      DEFAULT_MAX_SKEW_SECONDS
    ),
  };
}

async function verifyChatwootWebhook(req) {
  const timestampHeader = req.get('x-chatwoot-timestamp');
  const signature = req.get('x-chatwoot-signature');
  const timestamp = Number(timestampHeader);
  if (
    !timestampHeader ||
    !/^[0-9]{1,12}$/.test(timestampHeader) ||
    !Number.isSafeInteger(timestamp) ||
    !req.rawBody ||
    !/^sha256=[a-f0-9]{64}$/.test(signature || '')
  ) {
    throw new AppError('Invalid Chatwoot webhook authentication headers', 401);
  }
  const config = await getWebhookConfig(req);
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > config.maxSkew) {
    throw new AppError('Chatwoot webhook timestamp expired', 401);
  }
  const expected = Buffer.from(
    createWebhookSignature({
      secret: config.secret,
      timestamp: timestampHeader,
      rawBody: req.rawBody,
    })
  );
  const received = Buffer.from(signature);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    throw new AppError('Invalid Chatwoot webhook signature', 401);
  }
  const deliveryHeader = req.get('x-chatwoot-delivery');
  const deliveryId =
    deliveryHeader && /^[A-Za-z0-9._:-]{1,128}$/.test(deliveryHeader)
      ? deliveryHeader
      : createHash('sha256').update(timestampHeader).update('.').update(req.rawBody).digest('hex');
  const { secret, ...verified } = config;
  return { ...verified, timestamp, deliveryId };
}

function eventMessage(body) {
  const message = objectValue(body.message);
  return Object.keys(message).length ? message : body;
}

function resolveEventId(body, message) {
  return numericId(body.account?.id ?? body.account_id ?? message.account_id);
}

function resolveEventInboxId(body, message, conversation) {
  return numericId(
    message.inbox?.id ??
      message.inbox_id ??
      conversation.inbox_id ??
      conversation.inbox?.id ??
      body.inbox?.id
  );
}

function resolveEventContactId(body, message, conversation) {
  const metaSender = objectValue(conversation.meta?.sender);
  const sender = objectValue(message.sender || body.sender);
  return numericId(
    conversation.contact?.id ??
      conversation.contact_id ??
      conversation.contact_inbox?.contact_id ??
      conversation.meta?.contact?.id ??
      metaSender.id ??
      body.contact?.id ??
      (String(sender.type || sender.sender_type || '').toLowerCase() === 'contact' ? sender.id : '')
  );
}

function eventDirection(message) {
  if (message.message_type === 0 || message.message_type === 'incoming') return 'incoming';
  if (message.message_type === 1 || message.message_type === 'outgoing') return 'outgoing';
  return '';
}

function eventTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value < 1e12 ? value * 1000 : value);
  }
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return new Date(value);
  return new Date();
}

export async function processChatwootWebhook(req) {
  const verified = await verifyChatwootWebhook(req);
  const body = objectValue(req.body);
  const event = typeof body.event === 'string' ? body.event : '';
  if (event !== 'message_created') return { ok: true, ignored: true };

  const message = eventMessage(body);
  const conversation = objectValue(message.conversation || body.conversation);
  const messageId = numericId(message.id ?? message.message_id);
  const accountId = resolveEventId(body, message);
  const inboxId = resolveEventInboxId(body, message, conversation);
  if (!messageId || accountId !== verified.accountId || inboxId !== verified.inboxId) {
    throw new AppError('Invalid Chatwoot message event', 400);
  }
  const direction = eventDirection(message);
  if (!direction) return { ok: true, ignored: true };
  if (message.content === null || message.content === undefined) {
    return { ok: true, ignored: true };
  }
  if (typeof message.content !== 'string' || message.content.length > 10000) {
    throw new AppError('Invalid Chatwoot message content', 400);
  }

  let receipt;
  try {
    receipt = await ChatwootWebhookReceipt.create({
      gym: verified.gymId,
      accountId: verified.accountId,
      deliveryId: verified.deliveryId,
      receivedAt: new Date(verified.timestamp * 1000),
      expiresAt: new Date((verified.timestamp + verified.maxSkew * 2) * 1000),
    });
  } catch (error) {
    if (error.code === 11000) return { ok: true, duplicate: true };
    throw error;
  }

  try {
    const contactId = resolveEventContactId(body, message, conversation);
    const conversationId = numericId(conversation.id ?? message.conversation_id);
    if (!contactId || !conversationId) return { ok: true, ignored: true };

    const mapping = await ChatwootContact.findOne({
      gym: verified.gymId,
      accountId: verified.accountId,
      inboxId: verified.inboxId,
      contactId,
    });
    if (!mapping) return { ok: true, ignored: true };
    const member = await Member.findOne({ _id: mapping.member, gym: mapping.gym });
    if (!member) return { ok: true, ignored: true };

    const conversationStatus =
      typeof conversation.status === 'string' ? conversation.status : 'open';
    try {
      const mappedConversation = await ChatwootConversation.findOneAndUpdate(
        { accountId: verified.accountId, conversationId },
        {
          $setOnInsert: {
            gym: mapping.gym,
            member: mapping.member,
            accountId: verified.accountId,
            inboxId: verified.inboxId,
            contactId,
            conversationId,
          },
          $set: { status: conversationStatus, lastMessageAt: eventTime(message.created_at) },
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
      );
      if (
        mappedConversation.gym.toString() !== mapping.gym.toString() ||
        mappedConversation.member.toString() !== mapping.member.toString()
      ) {
        throw new AppError('Chatwoot conversation tenant mapping conflict', 409);
      }
    } catch (error) {
      if (error.code !== 11000) throw error;
      const existing = await ChatwootConversation.findOne({
        accountId: verified.accountId,
        conversationId,
        gym: mapping.gym,
        member: mapping.member,
      });
      if (!existing) throw new AppError('Chatwoot conversation tenant mapping conflict', 409);
    }

    const sourceId = asExternalId(message.source_id);
    const externalId = sourceId || `chatwoot:${messageId}`;
    const existingMessage = await ChatwootMessage.findOne({
      accountId: verified.accountId,
      externalId,
    });
    if (
      existingMessage &&
      (existingMessage.gym.toString() !== mapping.gym.toString() ||
        existingMessage.member.toString() !== mapping.member.toString())
    ) {
      throw new AppError('Chatwoot message tenant mapping conflict', 409);
    }

    const storedMessage = await ChatwootMessage.findOneAndUpdate(
      { accountId: verified.accountId, externalId },
      {
        $setOnInsert: {
          gym: mapping.gym,
          member: mapping.member,
          accountId: verified.accountId,
          externalId,
          content: message.content,
          // Keep the original WhatsApp time for messages GymSmart already stored.
          sentAt: eventTime(message.created_at),
        },
        $set: {
          conversationId,
          chatwootMessageId: messageId,
          providerMessageId: existingMessage?.providerMessageId || sourceId,
          direction,
          private: message.private === true,
          syncStatus: 'synced',
          lastError: '',
        },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );

    logEvent('info', 'chatwoot_webhook_message_synced', {
      deliveryId: verified.deliveryId,
      gymId: mapping.gym.toString(),
      memberId: mapping.member.toString(),
      conversationId,
      messageId,
      direction,
    });

    // A staff member replied in Chatwoot: send that reply to the member's WhatsApp (exactly once).
    if (
      direction === 'outgoing' &&
      message.private !== true &&
      objectValue(message.sender || body.sender).type === 'user' &&
      !isGymSmartAuthored(message, storedMessage) &&
      message.content.trim()
    ) {
      const whatsapp = await deliverStaffReply({
        gymId: mapping.gym,
        member,
        storedMessage,
        conversationId,
      });
      // A person replying in a conversation assigned to the AI takes it over.
      await takeOverFromAi({
        gymId: mapping.gym,
        conversationId,
        assigneeId: numericId(objectValue(objectValue(conversation.meta).assignee).id ?? conversation.assignee_id),
        staffUserId: numericId(objectValue(message.sender || body.sender).id),
      });
      return { ok: true, whatsapp };
    }
    return { ok: true };
  } catch (error) {
    await ChatwootWebhookReceipt.deleteOne({ _id: receipt._id });
    throw error;
  }
}

// Messages GymSmart itself posted into Chatwoot (synced member messages, AI replies) are never
// re-sent to WhatsApp when Chatwoot echoes them back through the webhook.
function isGymSmartAuthored(message, storedMessage) {
  const sourceId = typeof message.source_id === 'string' ? message.source_id : '';
  return (
    sourceId.startsWith('gymsmart-') ||
    sourceId.startsWith('waha:') ||
    objectValue(message.content_attributes).gymsmart_ai === true ||
    storedMessage?.aiGenerated === true
  );
}

function whatsappErrorCode(error) {
  if (/^waha_[a-z0-9_]+$/.test(error?.message || '')) return error.message;
  if (error instanceof AppError) return 'whatsapp_not_available';
  return 'whatsapp_send_failed';
}

// Chatwoot user id of the AI agent (from its token), cached per token for the process lifetime.
const aiAgentIds = new Map();
async function aiAgentUserId(config, fetchImpl = fetch) {
  if (!config.aiApiToken) return '';
  if (aiAgentIds.has(config.aiApiToken)) return aiAgentIds.get(config.aiApiToken);
  const profile = responseObject(
    await chatwootRequest(aiConfig(config), '/api/v1/profile', { fetchImpl })
  );
  const id = numericId(profile.id);
  if (id) aiAgentIds.set(config.aiApiToken, id);
  return id;
}

const ONBOARD_MAX_ATTEMPTS = 5;

/**
 * New members: create their Chatwoot contact and conversation and assign it to the AI agent, so
 * the AI answers their WhatsApp questions from the start. Only members queued at creation
 * (chatwootOnboarding.status 'pending') are handled; older members are never added. Runs on the
 * gym computer. Never throws; returns how many were done.
 */
export async function onboardNewMembersInChatwoot({ fetchImpl = fetch, now = new Date(), limit = 20 } = {}) {
  let done = 0;
  const due = await Member.find({
    'chatwootOnboarding.status': 'pending',
    'chatwootOnboarding.nextAttemptAt': { $lte: now },
  })
    .select('_id gym')
    .limit(limit)
    .lean();
  for (const item of due) {
    const claimed = await Member.findOneAndUpdate(
      { _id: item._id, 'chatwootOnboarding.status': 'pending', 'chatwootOnboarding.nextAttemptAt': { $lte: now } },
      { $set: { 'chatwootOnboarding.nextAttemptAt': new Date(now.getTime() + 2 * 60 * 1000) }, $inc: { 'chatwootOnboarding.attempts': 1 } },
      { returnDocument: 'after' }
    );
    if (!claimed) continue;
    const gymId = claimed.gym;
    const finish = (fields) =>
      Member.updateOne({ _id: claimed._id }, { $set: Object.fromEntries(Object.entries(fields).map(([k, v]) => [`chatwootOnboarding.${k}`, v])) });
    try {
      const config = await getApiConfig(gymId);
      if (!config) {
        await finish({ status: 'failed', lastError: 'chatwoot_not_configured' });
        continue;
      }
      if (claimed.membershipStatus === 'archived') {
        await finish({ status: 'done', lastError: 'archived' });
        continue;
      }
      const contact = await syncMemberContact({ gymId, memberId: claimed._id, fetchImpl });
      const conversation = await mapConversation({ config, contact, member: claimed, gymId, fetchImpl });
      const aiId = await aiAgentUserId(config, fetchImpl);
      if (aiId) {
        await chatwootRequest(
          config,
          accountPath(config, `/conversations/${encodeURIComponent(conversation.conversationId)}/assignments`),
          { method: 'POST', body: { assignee_id: Number(aiId) }, fetchImpl }
        );
      }
      await finish({ status: 'done', lastError: '', conversationId: String(conversation.conversationId), assignedToAi: Boolean(aiId) });
      done += 1;
    } catch (error) {
      const code = chatwootErrorCode(error);
      const attempts = claimed.chatwootOnboarding?.attempts || 1;
      await finish(
        attempts >= ONBOARD_MAX_ATTEMPTS
          ? { status: 'failed', lastError: code }
          : { status: 'pending', lastError: code, nextAttemptAt: new Date(now.getTime() + attempts * 60 * 1000) }
      );
      logEvent('error', 'chatwoot_member_onboard_failed', { gymId: String(gymId), errorCode: code });
    }
  }
  return done;
}

async function takeOverFromAi({ gymId, conversationId, assigneeId, staffUserId, fetchImpl = fetch }) {
  try {
    if (!assigneeId || !staffUserId) return;
    const config = await getApiConfig(gymId);
    if (!config?.aiApiToken) return;
    const aiId = await aiAgentUserId(config, fetchImpl);
    if (!aiId || aiId !== assigneeId || aiId === staffUserId) return;
    await chatwootRequest(
      config,
      accountPath(config, `/conversations/${encodeURIComponent(conversationId)}/assignments`),
      { method: 'POST', body: { assignee_id: Number(staffUserId) }, fetchImpl }
    );
  } catch (error) {
    logEvent('error', 'chatwoot_ai_takeover_failed', {
      gymId: gymId.toString(),
      errorCode: chatwootErrorCode(error),
    });
  }
}

// Posts made by the AI use the AI agent's token when the gym configured one.
function aiConfig(config) {
  return config.aiApiToken ? { ...config, apiToken: config.aiApiToken } : config;
}

async function postPrivateNote(gymId, conversationId, content, fetchImpl = fetch, { asAi = false } = {}) {
  try {
    const config = await getApiConfig(gymId);
    if (!config) return;
    await chatwootRequest(
      asAi ? aiConfig(config) : config,
      accountPath(config, `/conversations/${encodeURIComponent(conversationId)}/messages`),
      { method: 'POST', body: { content, message_type: 'outgoing', private: true }, fetchImpl }
    );
  } catch (error) {
    logEvent('error', 'chatwoot_private_note_failed', {
      gymId: gymId.toString(),
      conversationId: String(conversationId),
      errorCode: chatwootErrorCode(error),
    });
  }
}

/**
 * Send a staff reply typed in Chatwoot to the member's WhatsApp. Claimed atomically so a repeated
 * webhook never sends twice; never retried automatically (a timeout may still have delivered it).
 * On failure a private note tells staff the member did not receive it. Never throws.
 */
export async function deliverStaffReply({ gymId, member, storedMessage, conversationId, fetchImpl = fetch }) {
  const claimed = await ChatwootMessage.findOneAndUpdate(
    { _id: storedMessage._id, gym: gymId, whatsappStatus: { $in: ['', null] } },
    { $set: { whatsappStatus: 'sending' } },
    { returnDocument: 'after' }
  );
  if (!claimed) return 'duplicate';

  if (member.membershipStatus === 'archived') {
    await ChatwootMessage.updateOne(
      { _id: claimed._id, gym: gymId },
      { $set: { whatsappStatus: 'skipped', lastError: 'member_archived' } }
    );
    await postPrivateNote(gymId, conversationId, 'Not sent to WhatsApp: this member is archived in GymSmart.', fetchImpl);
    return 'skipped';
  }

  try {
    const providerMessageId = await sendWahaText({ gymId, phone: member.phone, text: claimed.content, fetchImpl });
    await ChatwootMessage.updateOne(
      { _id: claimed._id, gym: gymId },
      {
        $set: {
          whatsappStatus: 'sent',
          lastError: '',
          ...(providerMessageId ? { providerMessageId } : {}),
        },
      }
    );
    logEvent('info', 'whatsapp_staff_reply_sent', {
      gymId: gymId.toString(),
      memberId: member._id.toString(),
      conversationId: String(conversationId),
    });
    return 'sent';
  } catch (error) {
    const errorCode = whatsappErrorCode(error);
    await ChatwootMessage.updateOne(
      { _id: claimed._id, gym: gymId },
      { $set: { whatsappStatus: 'failed', lastError: errorCode } }
    );
    logEvent('error', 'whatsapp_staff_reply_failed', {
      gymId: gymId.toString(),
      memberId: member._id.toString(),
      errorCode,
    });
    await postPrivateNote(
      gymId,
      conversationId,
      `Not delivered to WhatsApp (${errorCode}). The member did not receive this reply; please contact them another way.`,
      fetchImpl
    );
    return 'failed';
  }
}

async function markAutoReply(messageIds, gymId, status, reason) {
  await ChatwootMessage.updateMany(
    { _id: { $in: messageIds }, gym: gymId, autoReplyStatus: { $in: ['', null, 'claimed'] } },
    { $set: { autoReplyStatus: status } }
  );
  if (status === 'skipped') {
    logEvent('info', 'whatsapp_auto_reply_skipped', { gymId: gymId.toString(), reason: reason || 'skipped', messages: messageIds.length });
  }
  return reason || status;
}

/**
 * AI auto-reply to a member's unanswered WhatsApp messages (already synced to Chatwoot), answered
 * together in one reply. Only runs when the gym owner enabled it. Once staff reply manually in a
 * conversation, the AI stays silent in it; resolving the conversation in Chatwoot closes it, and the
 * member's next message opens a new conversation the AI answers again. Returns a short status.
 */
export async function maybeAutoReply({ gymId, memberId, messages, fetchImpl = fetch, now = new Date() }) {
  const ids = messages.map((message) => message._id);
  const gym = await Gym.findById(gymId).select(
    'name phone whatsappNumber address city openingHours facilities services paymentMethods whatsappAutoReply'
  );
  if (!gym?.whatsappAutoReply || !isGeminiConfigured()) return 'disabled';
  const config = await getApiConfig(gymId);
  if (!config) return 'disabled';
  const latest = messages[messages.length - 1];
  const conversationId = String(latest.conversationId || '');
  if (!/^\d+$/.test(conversationId)) return 'waiting';

  const member = await Member.findOne({ _id: memberId, gym: gymId }).populate('currentPlan', 'name');
  if (!member || member.membershipStatus === 'archived') {
    return markAutoReply(ids, gymId, 'skipped', 'member_unavailable');
  }
  // Who answers is decided by the Chatwoot assignee: the AI agent -> AI; a person -> that person;
  // unassigned -> AI, unless staff already replied manually in this conversation.
  let assigneeId = '';
  let aiId = '';
  try {
    const live = responseObject(
      await chatwootRequest(config, accountPath(config, `/conversations/${encodeURIComponent(conversationId)}`), {
        fetchImpl,
      })
    );
    assigneeId = numericId(objectValue(objectValue(live.meta).assignee).id ?? live.assignee_id);
    aiId = await aiAgentUserId(config, fetchImpl);
  } catch (error) {
    // Unknown assignee: answer nothing now; retried next cycle until the messages go stale.
    logEvent('error', 'whatsapp_auto_reply_assignee_check_failed', {
      gymId: gymId.toString(),
      errorCode: chatwootErrorCode(error),
    });
    return 'retry_later';
  }
  if (assigneeId && assigneeId !== aiId) return markAutoReply(ids, gymId, 'skipped', 'assigned_to_staff');
  if (!assigneeId) {
    const staffReplied = await ChatwootMessage.exists({
      gym: gymId,
      member: member._id,
      conversationId,
      direction: 'outgoing',
      aiGenerated: { $ne: true },
      whatsappStatus: { $in: ['sending', 'sent', 'failed'] },
    });
    if (staffReplied) return markAutoReply(ids, gymId, 'skipped', 'staff_replied');
  }
  const recentAiReplies = await ChatwootMessage.countDocuments({
    gym: gymId,
    member: member._id,
    aiGenerated: true,
    sentAt: { $gte: new Date(now.getTime() - 60 * 60 * 1000) },
  });
  if (recentAiReplies >= AUTO_REPLY_LIMITS.maxRepliesPerHour) {
    await postPrivateNote(
      gymId,
      conversationId,
      `AI auto-reply paused: it already sent ${AUTO_REPLY_LIMITS.maxRepliesPerHour} replies to this member in the last hour. Please reply to the member.`,
      fetchImpl,
      { asAi: true }
    );
    return markAutoReply(ids, gymId, 'skipped', 'rate_limited');
  }
  const claimed = [];
  for (const message of messages) {
    const doc = await ChatwootMessage.findOneAndUpdate(
      { _id: message._id, gym: gymId, autoReplyStatus: { $in: ['', null] } },
      { $set: { autoReplyStatus: 'claimed' } },
      { returnDocument: 'after' }
    );
    if (doc) claimed.push(doc);
  }
  if (!claimed.length) return 'duplicate';
  const claimedIds = claimed.map((message) => message._id);

  const [history, plans, extras] = await Promise.all([
    ChatwootMessage.find({ gym: gymId, member: member._id, private: false, _id: { $nin: claimedIds } })
      .sort({ sentAt: -1 })
      .limit(AUTO_REPLY_LIMITS.historyMessages)
      .select('direction content')
      .lean(),
    MembershipPlan.find({ gym: gymId, isActive: true }).select('name pricePkr durationDays').limit(20).lean(),
    loadGymExtras(gymId),
  ]);

  let draft;
  try {
    draft = await draftAutoReply({
      gym,
      plans,
      member,
      trainers: extras.trainers,
      products: extras.products,
      history: history.reverse(),
      messages: claimed.map((message) => message.content),
    });
  } catch (error) {
    logEvent('error', 'whatsapp_auto_reply_ai_failed', {
      gymId: gymId.toString(),
      errorCode: error?.code || 'gemini_error',
    });
    return markAutoReply(claimedIds, gymId, 'failed', 'ai_unavailable');
  }
  if (!draft) return markAutoReply(claimedIds, gymId, 'skipped', 'no_reply');

  let providerMessageId = '';
  try {
    providerMessageId = await sendWahaText({ gymId, phone: member.phone, text: draft.reply, fetchImpl });
  } catch (error) {
    const errorCode = whatsappErrorCode(error);
    logEvent('error', 'whatsapp_auto_reply_send_failed', { gymId: gymId.toString(), errorCode });
    await postPrivateNote(gymId, conversationId, `AI auto-reply could not be sent to WhatsApp (${errorCode}). Please reply to the member.`, fetchImpl, { asAi: true });
    return markAutoReply(claimedIds, gymId, 'failed', 'send_failed');
  }

  const lastClaimed = claimed[claimed.length - 1];
  const externalId = `gymsmart-ai:${gymId}:${lastClaimed.providerMessageId || lastClaimed._id}`;
  const reply = await ChatwootMessage.create({
    gym: gymId,
    member: member._id,
    accountId: config.accountId,
    conversationId,
    externalId,
    providerMessageId,
    direction: 'outgoing',
    private: false,
    content: draft.reply,
    syncStatus: 'pending',
    whatsappStatus: 'sent',
    aiGenerated: true,
    sentAt: new Date(),
  });
  try {
    const created = responseObject(
      await chatwootRequest(
        aiConfig(config),
        accountPath(config, `/conversations/${encodeURIComponent(conversationId)}/messages`),
        {
          method: 'POST',
          body: {
            content: draft.reply,
            message_type: 'outgoing',
            private: false,
            source_id: externalId,
            content_attributes: { gymsmart_ai: true },
          },
          fetchImpl,
        }
      )
    );
    const chatwootMessageId = numericId(created.id);
    await ChatwootMessage.updateOne(
      { _id: reply._id, gym: gymId },
      { $set: { syncStatus: 'synced', ...(chatwootMessageId ? { chatwootMessageId } : {}) } }
    );
  } catch (error) {
    // The member already has the reply on WhatsApp; only the Chatwoot copy is missing.
    await ChatwootMessage.updateOne(
      { _id: reply._id, gym: gymId },
      { $set: { syncStatus: 'failed', lastError: chatwootErrorCode(error) } }
    );
  }
  if (draft.handoff) {
    await postPrivateNote(
      gymId,
      conversationId,
      `AI auto-reply handed this conversation to staff${draft.reason ? `: ${draft.reason}` : ''}. Please reply to the member.`,
      fetchImpl,
      { asAi: true }
    );
  }
  logEvent('info', 'whatsapp_auto_reply_sent', {
    gymId: gymId.toString(),
    memberId: member._id.toString(),
    combinedMessages: claimed.length,
    handoff: draft.handoff,
  });
  return markAutoReply(claimedIds, gymId, 'sent', draft.handoff ? 'sent_handoff' : 'sent');
}

/**
 * Worker step: answer members whose unanswered WhatsApp messages have gone quiet for the quiet
 * period, combining quick back-to-back messages into one reply. Messages older than the stale
 * limit (by their WhatsApp time) are never answered.
 */
export async function processPendingAutoReplies({ fetchImpl = fetch, now = new Date() } = {}) {
  if (!isGeminiConfigured()) return { members: 0 };
  const gyms = await Gym.find({ whatsappAutoReply: true }).select('_id').lean();
  if (!gyms.length) return { members: 0 };
  const pending = await ChatwootMessage.find({
    gym: { $in: gyms.map((gym) => gym._id) },
    direction: 'incoming',
    private: false,
    autoReplyStatus: { $in: ['', null] },
    createdAt: { $gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
  })
    .sort({ createdAt: 1 })
    .limit(500)
    .lean();

  const groups = new Map();
  for (const message of pending) {
    const key = `${message.gym}:${message.member}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(message);
  }

  let handled = 0;
  for (const group of groups.values()) {
    const { gym: gymId, member: memberId } = group[0];
    const stale = group.filter((m) => now.getTime() - new Date(m.sentAt).getTime() > AUTO_REPLY_LIMITS.staleMessageMs);
    if (stale.length) await markAutoReply(stale.map((m) => m._id), gymId, 'skipped', 'stale');
    const fresh = group.filter((m) => !stale.includes(m));
    if (!fresh.length) continue;
    // Wait until every message has reached Chatwoot and the member has been quiet for a moment.
    const newest = Math.max(...fresh.map((m) => new Date(m.createdAt).getTime()));
    if (fresh.some((m) => m.syncStatus !== 'synced') || now.getTime() - newest < AUTO_REPLY_LIMITS.quietPeriodMs) {
      continue;
    }
    try {
      await maybeAutoReply({ gymId, memberId, messages: fresh, fetchImpl, now });
      handled += 1;
    } catch (error) {
      logEvent('error', 'whatsapp_auto_reply_failed', {
        gymId: gymId.toString(),
        errorCode: error?.code || 'auto_reply_error',
      });
    }
  }
  return { members: handled };
}

async function processOutboundJob(candidate, { config, fetchImpl, now }) {
  const leaseId = randomUUID();
  const max = maxAttempts();
  const staleBefore = new Date(now.getTime() - config.timeout * 3);
  const claimed = await ChatwootSyncJob.findOneAndUpdate(
    {
      _id: candidate._id,
      attemptCount: { $lt: max },
      $or: [
        { status: 'queued', nextAttemptAt: { $lte: now } },
        { status: 'failed', nextAttemptAt: { $lte: now } },
        { status: 'processing', leaseExpiresAt: { $lte: staleBefore } },
      ],
    },
    {
      $set: {
        status: 'processing',
        leaseId,
        leaseExpiresAt: new Date(now.getTime() + config.timeout * 3),
        lastError: '',
      },
      $inc: { attemptCount: 1 },
    },
    { returnDocument: 'after' }
  );
  if (!claimed) return false;

  try {
    const { conversation, message } = await syncOneOutboundJob(claimed, { config, fetchImpl });
    await ChatwootSyncJob.updateOne(
      { _id: claimed._id, leaseId },
      {
        $set: {
          status: 'completed',
          chatwootConversationId: conversation.conversationId,
          chatwootMessageId: message.chatwootMessageId,
          nextAttemptAt: null,
          lastError: '',
          leaseId: '',
          leaseExpiresAt: null,
        },
      }
    );
    logEvent('info', 'chatwoot_outbound_sync_completed', {
      gymId: claimed.gym.toString(),
      memberId: claimed.member.toString(),
      outboxId: claimed.outbound.toString(),
      attempt: claimed.attemptCount,
    });
    return true;
  } catch (error) {
    const errorCode = chatwootErrorCode(error);
    const canRetry = error.retryable === true && claimed.attemptCount < max;
    await ChatwootSyncJob.updateOne(
      { _id: claimed._id, leaseId },
      {
        $set: {
          status: 'failed',
          nextAttemptAt: canRetry ? new Date(Date.now() + retryDelay(claimed.attemptCount)) : null,
          lastError: errorCode,
          leaseId: '',
          leaseExpiresAt: null,
        },
      }
    );
    await ChatwootMessage.updateOne(
      { accountId: config.accountId, externalId: claimed.idempotencyKey, gym: claimed.gym },
      { $set: { syncStatus: 'failed', lastError: errorCode } }
    );
    logEvent('error', 'chatwoot_outbound_sync_failed', {
      gymId: claimed.gym.toString(),
      memberId: claimed.member.toString(),
      outboxId: claimed.outbound.toString(),
      attempt: claimed.attemptCount,
      errorCode,
      retryable: canRetry,
    });
    return false;
  }
}

async function ensureInboundSyncJob(message) {
  return ChatwootInboundSyncJob.findOneAndUpdate(
    { gym: message.gym, providerMessageId: message.providerMessageId },
    {
      $setOnInsert: {
        gym: message.gym,
        member: message.member,
        message: message._id,
        providerMessageId: message.providerMessageId,
        status: 'queued',
        nextAttemptAt: new Date(),
      },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  );
}

async function processInboundJob(candidate, { config, fetchImpl, now }) {
  const max = maxAttempts();
  const leaseId = randomUUID();
  const claimed = await ChatwootInboundSyncJob.findOneAndUpdate(
    {
      _id: candidate._id,
      attemptCount: { $lt: max },
      $or: [
        { status: 'queued', nextAttemptAt: { $lte: now } },
        { status: 'failed', nextAttemptAt: { $lte: now } },
        { status: 'processing', leaseExpiresAt: { $lte: now } },
      ],
    },
    {
      $set: {
        status: 'processing',
        leaseId,
        leaseExpiresAt: new Date(now.getTime() + config.timeout * 3),
        lastError: '',
      },
      $inc: { attemptCount: 1 },
    },
    { returnDocument: 'after' }
  );
  if (!claimed) return false;

  try {
    const [localMessage, member] = await Promise.all([
      ChatwootMessage.findOne({
        _id: claimed.message,
        gym: claimed.gym,
        member: claimed.member,
        providerMessageId: claimed.providerMessageId,
        direction: 'incoming',
      }),
      Member.findOne({ _id: claimed.member, gym: claimed.gym }),
    ]);
    if (!localMessage || !member) {
      throw new ChatwootServiceError('chatwoot_inbound_mapping_missing', { statusCode: 404 });
    }

    const contact = await syncMemberContact({
      gymId: claimed.gym,
      memberId: member._id,
      fetchImpl,
    });
    const conversation = await mapConversation({
      config,
      contact,
      member,
      gymId: claimed.gym,
      fetchImpl,
    });
    const externalId = localMessage.externalId;
    const updatedLocalMessage = await ChatwootMessage.findOneAndUpdate(
      { _id: localMessage._id, gym: claimed.gym, member: member._id },
      {
        $set: {
          accountId: config.accountId,
          conversationId: conversation.conversationId,
          syncStatus: 'pending',
        },
      },
      { returnDocument: 'after' }
    );
    if (!updatedLocalMessage) {
      throw new ChatwootServiceError('chatwoot_inbound_message_missing', { statusCode: 404 });
    }

    const messagesResult = await chatwootRequest(
      config,
      accountPath(config, `/conversations/${encodeURIComponent(conversation.conversationId)}/messages`),
      { fetchImpl }
    );
    const alreadyCreated = responseArray(messagesResult).find(
      (message) => message.source_id && String(message.source_id) === externalId
    );
    let created = alreadyCreated;
    if (!created) {
      created = responseObject(
        await chatwootRequest(
          config,
          accountPath(config, `/conversations/${encodeURIComponent(conversation.conversationId)}/messages`),
          {
            method: 'POST',
            body: {
              content: localMessage.content,
              message_type: 'incoming',
              private: false,
              source_id: externalId,
            },
            fetchImpl,
          }
        )
      );
    }
    const chatwootMessageId = numericId(created.id);
    if (!chatwootMessageId) throw new ChatwootServiceError('chatwoot_message_id_missing');

    await ChatwootMessage.updateOne(
      { _id: localMessage._id, gym: claimed.gym, member: member._id },
      { $set: { chatwootMessageId, syncStatus: 'synced', lastError: '' } }
    );
    const result = await ChatwootInboundSyncJob.updateOne(
      { _id: claimed._id, leaseId },
      {
        $set: {
          status: 'completed',
          chatwootConversationId: conversation.conversationId,
          chatwootMessageId,
          nextAttemptAt: null,
          lastError: '',
          leaseId: '',
          leaseExpiresAt: null,
        },
      }
    );
    if (!result.modifiedCount) {
      throw new ChatwootServiceError('chatwoot_inbound_lease_lost', { retryable: true });
    }
    logEvent('info', 'chatwoot_inbound_sync_completed', {
      gymId: claimed.gym.toString(),
      memberId: claimed.member.toString(),
      providerMessageId: claimed.providerMessageId,
      attempt: claimed.attemptCount,
    });
    // The AI auto-reply (if enabled) runs later in the cycle, once the member has stopped typing.
    return true;
  } catch (error) {
    const errorCode = chatwootErrorCode(error);
    const canRetry = error.retryable === true && claimed.attemptCount < max;
    await ChatwootInboundSyncJob.updateOne(
      { _id: claimed._id, leaseId },
      {
        $set: {
          status: 'failed',
          nextAttemptAt: canRetry ? new Date(Date.now() + retryDelay(claimed.attemptCount)) : null,
          lastError: errorCode,
          leaseId: '',
          leaseExpiresAt: null,
        },
      }
    );
    await ChatwootMessage.updateOne(
      { _id: claimed.message, gym: claimed.gym },
      { $set: { syncStatus: 'failed', lastError: errorCode } }
    );
    logEvent('error', 'chatwoot_inbound_sync_failed', {
      gymId: claimed.gym.toString(),
      memberId: claimed.member.toString(),
      providerMessageId: claimed.providerMessageId,
      attempt: claimed.attemptCount,
      errorCode,
      retryable: canRetry,
    });
    return false;
  }
}

export async function processPendingChatwootSync({ fetchImpl = fetch, now = new Date() } = {}) {
  if (cycleRunning) return { attempted: 0, completed: 0 };

  cycleRunning = true;
  try {
    const max = maxAttempts();
    const staleBefore = new Date(now.getTime() - DEFAULT_TIMEOUT_MS * 3);
    await Promise.all([
      ChatwootContact.updateMany(
        {
          status: 'syncing',
          syncLeaseUntil: { $lte: now },
          attemptCount: { $gte: max },
        },
        {
          $set: {
            status: 'failed',
            lastError: 'retry_limit_reached',
            nextAttemptAt: null,
            syncLeaseId: '',
            syncLeaseUntil: null,
          },
        }
      ),
      ChatwootSyncJob.updateMany(
        {
          status: 'processing',
          leaseExpiresAt: { $lte: staleBefore },
          attemptCount: { $gte: max },
        },
        {
          $set: {
            status: 'failed',
            lastError: 'retry_limit_reached',
            nextAttemptAt: null,
            leaseId: '',
            leaseExpiresAt: null,
          },
        }
      ),
      ChatwootInboundSyncJob.updateMany(
        {
          status: 'processing',
          leaseExpiresAt: { $lte: new Date(now.getTime() - DEFAULT_TIMEOUT_MS * 3) },
          attemptCount: { $gte: max },
        },
        {
          $set: {
            status: 'failed',
            lastError: 'retry_limit_reached',
            nextAttemptAt: null,
            leaseId: '',
            leaseExpiresAt: null,
          },
        }
      ),
    ]);

    const retryableContacts = await ChatwootContact.find({
      $or: [
        { status: 'pending', nextAttemptAt: { $lte: now } },
        { status: 'failed', nextAttemptAt: { $lte: now } },
        { status: 'syncing', syncLeaseUntil: { $lte: now } },
      ],
    })
      .select('gym member')
      .limit(WORKER_BATCH_SIZE);
    for (const contact of retryableContacts) {
      try {
        const config = await getApiConfig(contact.gym);
        if (!config) continue;
        await syncMemberContact({
          gymId: contact.gym,
          memberId: contact.member,
          fetchImpl,
        });
      } catch (error) {
        logEvent('error', 'chatwoot_contact_sync_failed', {
          gymId: contact.gym.toString(),
          memberId: contact.member.toString(),
          errorCode: chatwootErrorCode(error),
        });
      }
    }

    const pendingInboundMessages = await ChatwootMessage.find({
      direction: 'incoming',
      syncStatus: 'pending',
      providerMessageId: { $gt: '' },
    })
      .select('gym member providerMessageId')
      .limit(WORKER_BATCH_SIZE);
    for (const message of pendingInboundMessages) {
      await ensureInboundSyncJob(message);
    }

    const candidates = await ChatwootSyncJob.find({
      $or: [
        { status: 'queued', nextAttemptAt: { $lte: now } },
        { status: 'failed', nextAttemptAt: { $lte: now } },
        { status: 'processing', leaseExpiresAt: { $lte: staleBefore } },
      ],
    })
      .sort({ nextAttemptAt: 1, createdAt: 1 })
      .limit(WORKER_BATCH_SIZE);
    let completed = 0;
    for (const candidate of candidates) {
      const config = await getApiConfig(candidate.gym);
      if (config && (await processOutboundJob(candidate, { config, fetchImpl, now }))) {
        completed += 1;
      }
    }

    const inboundCandidates = await ChatwootInboundSyncJob.find({
      $or: [
        { status: 'queued', nextAttemptAt: { $lte: now } },
        { status: 'failed', nextAttemptAt: { $lte: now } },
        { status: 'processing', leaseExpiresAt: { $lte: now } },
      ],
    })
      .sort({ nextAttemptAt: 1, createdAt: 1 })
      .limit(WORKER_BATCH_SIZE);
    for (const candidate of inboundCandidates) {
      const config = await getApiConfig(candidate.gym);
      if (config && (await processInboundJob(candidate, { config, fetchImpl, now }))) {
        completed += 1;
      }
    }
    try {
      await processPendingAutoReplies({ fetchImpl, now });
    } catch (error) {
      logEvent('error', 'whatsapp_auto_reply_cycle_failed', { errorCode: error?.code || 'auto_reply_error' });
    }
    return {
      attempted: candidates.length + inboundCandidates.length + retryableContacts.length,
      completed,
    };
  } finally {
    cycleRunning = false;
  }
}

export function startChatwootSyncWorker() {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    processPendingChatwootSync().catch((error) => {
      logEvent('error', 'chatwoot_sync_cycle_failed', {
        errorCode: error instanceof AppError ? 'configuration_error' : 'worker_error',
      });
    });
  }, WORKER_INTERVAL_MS);
  workerTimer.unref();
}

export async function retryChatwootSync({ outboxId, gymId }) {
  const outbound = await OutboundMessage.findOne({
    _id: outboxId,
    gym: gymId,
    status: { $in: ['sent', 'delivered'] },
  });
  if (!outbound) throw new AppError('Sent outbound message not found', 404);
  const job = await ChatwootSyncJob.findOne({ outbound: outbound._id, gym: gymId });
  if (!job) throw new AppError('Chatwoot sync job not found', 404);
  if (job.status === 'completed') return job;
  if (job.status === 'queued') return job;
  if (job.status === 'processing') throw new AppError('Chatwoot sync is already in progress', 409);
  if (job.attemptCount >= maxAttempts()) {
    throw new AppError('Chatwoot retry limit reached', 409);
  }

  const updated = await ChatwootSyncJob.findOneAndUpdate(
    { _id: job._id, gym: gymId, status: 'failed', attemptCount: { $lt: maxAttempts() } },
    { $set: { status: 'queued', nextAttemptAt: new Date(), lastError: '' } },
    { returnDocument: 'after' }
  );
  if (!updated) throw new AppError('Chatwoot sync status changed; reload before retrying', 409);
  return updated;
}

export async function listMemberChatwootMessages({ gymId, memberId, page = 1, limit = 20 }) {
  const member = await Member.findOne({ _id: memberId, gym: gymId }).select('_id');
  if (!member) throw new AppError('Member not found', 404);

  const safePage = positiveInteger(page, 1);
  const safeLimit = Math.min(50, positiveInteger(limit, 20));
  const filter = { gym: gymId, member: member._id };
  const [items, total] = await Promise.all([
    ChatwootMessage.find(filter)
      .select('-accountId')
      .sort({ sentAt: -1, _id: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit),
    ChatwootMessage.countDocuments(filter),
  ]);
  return { items, total, page: safePage, pages: Math.ceil(total / safeLimit) || 1 };
}

export function chatwootApiError(error) {
  if (error instanceof ChatwootServiceError) {
    return new AppError(
      error.retryable ? 'Chatwoot is temporarily unavailable' : 'Chatwoot synchronization failed',
      error.statusCode,
      { errorCode: error.code }
    );
  }
  return error;
}
