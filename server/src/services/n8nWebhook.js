import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Member, OutboundMessage, WebhookReceipt } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { transitionOutboundMessage } from './renewalDispatch.js';

const DEFAULT_MAX_SKEW_SECONDS = 300;
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_RETRY_BASE_MS = 30000;
const DEFAULT_RETRY_MAX_MS = 3600000;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_MAX_MANUAL_RETRIES = 3;
const WORKER_INTERVAL_MS = 10000;
const WORKER_BATCH_SIZE = 25;

let workerTimer;
let cycleRunning = false;

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function getSecret() {
  const secret = process.env.N8N_WEBHOOK_SECRET || '';
  if (secret.length < 32 || secret.startsWith('replace_with_')) {
    throw new AppError('n8n webhook secret is not configured correctly', 503);
  }
  return secret;
}

function getWebhookUrl() {
  const urlValue = process.env.N8N_WEBHOOK_URL || '';
  const secret = process.env.N8N_WEBHOOK_SECRET || '';
  if (!urlValue && !secret) return null;
  if (!urlValue || !secret) {
    throw new AppError('n8n webhook URL and secret must be configured together', 503);
  }

  let url;
  try {
    url = new URL(urlValue);
  } catch {
    throw new AppError('n8n webhook URL is invalid', 503);
  }
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && localHost && url.protocol === 'http:'))
  ) {
    throw new AppError('n8n webhook URL must use HTTPS', 503);
  }
  getSecret();
  return url;
}

export function createWebhookSignature({ secret, timestamp, eventId, rawBody }) {
  const digest = createHmac('sha256', secret)
    .update(`${timestamp}.${eventId}.`)
    .update(rawBody)
    .digest('hex');
  return `sha256=${digest}`;
}

export function verifyN8nSignature(req) {
  const secret = getSecret();
  const timestampHeader = req.get('x-gymsmart-timestamp');
  const eventId = req.get('x-gymsmart-event-id');
  const signature = req.get('x-gymsmart-signature');
  const timestamp = Number(timestampHeader);
  const maxSkew = positiveInteger(process.env.N8N_WEBHOOK_MAX_SKEW_SECONDS, DEFAULT_MAX_SKEW_SECONDS);

  if (
    !timestampHeader ||
    !/^[0-9]{1,12}$/.test(timestampHeader) ||
    !Number.isSafeInteger(timestamp) ||
    !eventId ||
    eventId.length > 128 ||
    !/^[A-Za-z0-9._:-]+$/.test(eventId) ||
    !req.rawBody ||
    !/^sha256=[a-f0-9]{64}$/.test(signature || '')
  ) {
    throw new AppError('Invalid webhook authentication headers', 401);
  }
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > maxSkew) {
    throw new AppError('Webhook timestamp expired', 401);
  }

  const expected = Buffer.from(createWebhookSignature({ secret, timestamp: timestampHeader, eventId, rawBody: req.rawBody }));
  const received = Buffer.from(signature);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    throw new AppError('Invalid webhook signature', 401);
  }
  return { eventId, timestamp };
}

function retryDelay(attempt) {
  const base = positiveInteger(process.env.N8N_RETRY_BASE_DELAY_MS, DEFAULT_RETRY_BASE_MS);
  const maximum = positiveInteger(process.env.N8N_RETRY_MAX_DELAY_MS, DEFAULT_RETRY_MAX_MS);
  return Math.min(base * (2 ** Math.min(attempt - 1, 20)), maximum);
}

function maximumAttempts() {
  return positiveInteger(process.env.N8N_MAX_ATTEMPTS, DEFAULT_MAX_ATTEMPTS);
}

function maximumManualRetries() {
  return positiveInteger(process.env.N8N_MAX_MANUAL_RETRIES, DEFAULT_MAX_MANUAL_RETRIES);
}

function logEvent(level, event, details) {
  const entry = JSON.stringify({ level, event, ...details });
  if (level === 'error') console.error(entry);
  else console.info(entry);
}

function safeDeliveryError(error) {
  if (error?.name === 'AbortError') return 'request_timeout';
  if (typeof error?.message === 'string' && /^n8n_http_[0-9]{3}$/.test(error.message)) return error.message;
  return 'network_error';
}

function shouldRetry(errorCode) {
  return (
    errorCode === 'request_timeout' ||
    errorCode === 'network_error' ||
    errorCode === 'n8n_http_408' ||
    errorCode === 'n8n_http_429' ||
    /^n8n_http_5[0-9]{2}$/.test(errorCode)
  );
}

function formatWhatsAppPhone(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.startsWith('03') && digits.length === 11) {
    return `92${digits.slice(1)}`;
  }
  return digits;
}

async function postEvent(url, outbound, fetchImpl) {
  const secret = getSecret();
  const member = await Member.findById(outbound.member).select('fullName name phone membershipStatus').lean();
  if (!member || member.membershipStatus === 'archived') {
    throw new AppError('Archived or missing member cannot receive notifications', 409);
  }
  const phone = formatWhatsAppPhone(member?.phone);
  if (!phone) {
    throw new AppError('Member does not have a valid WhatsApp phone number', 400);
  }

  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({
    eventId: outbound.n8nEventId,
    gymId: outbound.gym.toString(),
    outboxId: outbound._id.toString(),
    memberRef: outbound.member.toString(),
    memberName: member?.fullName || member?.name || '',
    phone,
    approvedMessage: outbound.messageContent,
    timestamp: outbound.n8nEventCreatedAt.toISOString(),
  });
  const signature = createWebhookSignature({
    secret,
    timestamp,
    eventId: outbound.n8nEventId,
    rawBody: body,
  });
  const controller = new AbortController();
  const timeout = positiveInteger(process.env.N8N_WEBHOOK_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        'x-gymsmart-timestamp': timestamp,
        'x-gymsmart-event-id': outbound.n8nEventId,
        'x-gymsmart-signature': signature,
      },
      body,
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`n8n_http_${response.status}`);
  } finally {
    clearTimeout(timer);
  }
}

async function deliverOne(candidate, { fetchImpl = fetch, now = new Date() } = {}) {
  const maxAttempts = maximumAttempts();
  if (candidate.n8nDispatchAttempts >= maxAttempts) {
    await OutboundMessage.updateOne(
      {
        _id: candidate._id,
        n8nDispatchStatus: candidate.n8nDispatchStatus,
        n8nDispatchAttempts: { $gte: maxAttempts },
      },
      {
        $set: {
          n8nDispatchStatus: 'dead_letter',
          n8nNextAttemptAt: null,
          n8nDeadLetteredAt: now,
          n8nLastError: candidate.n8nLastError || 'retry_limit_reached',
        },
      }
    );
    return false;
  }

  const timeout = positiveInteger(process.env.N8N_WEBHOOK_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
  const staleBefore = new Date(now.getTime() - timeout * 2);
  const claimable = {
    _id: candidate._id,
    $or: [
      {
        n8nDispatchStatus: { $in: ['pending', 'failed'] },
        n8nNextAttemptAt: { $lte: now },
      },
      {
        n8nDispatchStatus: 'sending',
        n8nLastAttemptAt: { $lte: staleBefore },
      },
    ],
  };
  const claimed = await OutboundMessage.findOneAndUpdate(
    claimable,
    {
      $set: { n8nDispatchStatus: 'sending', n8nLastAttemptAt: now },
      $inc: { n8nDispatchAttempts: 1, n8nTotalDispatchAttempts: 1 },
    },
    { returnDocument: 'after' }
  );
  if (!claimed) return false;

  const context = {
    eventId: claimed.n8nEventId,
    gymId: claimed.gym.toString(),
    outboxId: claimed._id.toString(),
    attempt: claimed.n8nDispatchAttempts,
  };

  try {
    const url = getWebhookUrl();
    if (!url) {
      await OutboundMessage.updateOne(
        { _id: claimed._id, n8nEventId: claimed.n8nEventId, n8nDispatchStatus: 'sending' },
        { $set: { n8nDispatchStatus: 'pending', n8nLastError: 'not_configured' } }
      );
      return false;
    }

    await postEvent(url, claimed, fetchImpl);
    await OutboundMessage.updateOne(
      { _id: claimed._id, n8nEventId: claimed.n8nEventId, n8nDispatchStatus: 'sending' },
      {
        $set: {
          n8nDispatchStatus: 'acknowledged',
          n8nAcknowledgedAt: new Date(),
          n8nLastError: '',
        },
      }
    );
    logEvent('info', 'n8n_event_acknowledged', context);
    return true;
  } catch (error) {
    const errorCode = error instanceof AppError ? 'configuration_error' : safeDeliveryError(error);
    const canRetry = shouldRetry(errorCode) && claimed.n8nDispatchAttempts < maxAttempts;
    const nextAttemptAt = canRetry
      ? new Date(now.getTime() + retryDelay(claimed.n8nDispatchAttempts))
      : null;
    await OutboundMessage.updateOne(
      { _id: claimed._id, n8nEventId: claimed.n8nEventId, n8nDispatchStatus: 'sending' },
      {
        $set: {
          n8nDispatchStatus: canRetry ? 'failed' : 'dead_letter',
          n8nNextAttemptAt: nextAttemptAt,
          n8nDeadLetteredAt: canRetry ? null : new Date(),
          n8nLastError: errorCode,
        },
      }
    );
    logEvent('error', 'n8n_event_delivery_failed', { ...context, errorCode });
    return false;
  }
}

export async function deliverPendingN8nEvents({ fetchImpl = fetch, now = new Date() } = {}) {
  let url;
  try {
    url = getWebhookUrl();
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const result = await OutboundMessage.updateMany(
      {
        status: 'queued',
        n8nDispatchStatus: { $in: ['pending', 'failed'] },
      },
      {
        $set: {
          n8nDispatchStatus: 'dead_letter',
          n8nNextAttemptAt: null,
          n8nDeadLetteredAt: now,
          n8nLastError: 'configuration_error',
        },
      }
    );
    return { attempted: 0, acknowledged: 0, deadLettered: result.modifiedCount };
  }
  if (!url) return { attempted: 0, acknowledged: 0 };
  if (cycleRunning) return { attempted: 0, acknowledged: 0 };

  cycleRunning = true;
  try {
    const legacyQueued = await OutboundMessage.find({
      status: 'queued',
      $or: [
        { n8nEventId: { $exists: false } },
        { n8nEventId: null },
        { n8nDispatchStatus: { $exists: false } },
      ],
    })
      .select('_id queuedAt createdAt')
      .limit(WORKER_BATCH_SIZE);
    for (const legacy of legacyQueued) {
      const eventFields = {
        n8nEventId: randomUUID(),
        n8nEventCreatedAt: legacy.queuedAt || legacy.createdAt || now,
        n8nDispatchStatus: 'pending',
        n8nDispatchAttempts: 0,
        n8nLastAttemptAt: null,
        n8nNextAttemptAt: now,
        n8nAcknowledgedAt: null,
        n8nLastError: '',
      };
      await OutboundMessage.updateOne(
        {
          _id: legacy._id,
          status: 'queued',
          $or: [
            { n8nEventId: { $exists: false } },
            { n8nEventId: null },
            { n8nDispatchStatus: { $exists: false } },
          ],
        },
        { $set: eventFields }
      );
    }

    const staleBefore = new Date(now.getTime() - positiveInteger(process.env.N8N_WEBHOOK_TIMEOUT_MS, DEFAULT_TIMEOUT_MS) * 2);
    const candidates = await OutboundMessage.find({
      $or: [
        {
          n8nDispatchStatus: { $in: ['pending', 'failed'] },
          n8nNextAttemptAt: { $lte: now },
        },
        {
          n8nDispatchStatus: 'sending',
          n8nLastAttemptAt: { $lte: staleBefore },
        },
      ],
    })
      .sort({ n8nNextAttemptAt: 1, createdAt: 1 })
      .limit(WORKER_BATCH_SIZE);

    let acknowledged = 0;
    for (const candidate of candidates) {
      if (await deliverOne(candidate, { fetchImpl, now })) acknowledged += 1;
    }
    return { attempted: candidates.length, acknowledged };
  } finally {
    cycleRunning = false;
  }
}

export function startN8nDeliveryWorker() {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    deliverPendingN8nEvents().catch((error) => {
      logEvent('error', 'n8n_delivery_cycle_failed', {
        errorCode: error instanceof AppError ? 'configuration_error' : 'worker_error',
      });
    });
  }, WORKER_INTERVAL_MS);
  workerTimer.unref();
}

export async function retryDeadLetterN8nEvent({ outboxId, gymId, actorId }) {
  const outbound = await OutboundMessage.findOne({
    _id: outboxId,
    gym: gymId,
    status: 'queued',
    n8nDispatchStatus: 'dead_letter',
  });
  if (!outbound) throw new AppError('Dead-lettered n8n event not found', 404);
  if (outbound.n8nManualRetryCount >= maximumManualRetries()) {
    throw new AppError('n8n manual retry limit reached', 409);
  }

  const now = new Date();
  const updated = await OutboundMessage.findOneAndUpdate(
    {
      _id: outbound._id,
      gym: gymId,
      status: 'queued',
      n8nDispatchStatus: 'dead_letter',
    },
    {
      $set: {
        n8nDispatchStatus: 'pending',
        n8nDispatchAttempts: 0,
        n8nNextAttemptAt: now,
        n8nDeadLetteredAt: null,
        n8nLastError: '',
      },
      $inc: { n8nManualRetryCount: 1 },
      $push: {
        operatorHistory: {
          action: 'n8n_manual_retry',
          actor: actorId,
          occurredAt: now,
          note: '',
          providerMessageId: '',
        },
      },
    },
    { returnDocument: 'after', runValidators: true }
  );
  if (!updated) throw new AppError('n8n event status changed; reload before retrying', 409);
  return updated;
}

const CALLBACK_TRANSITIONS = {
  queued: ['processing', 'sending', 'sent', 'delivered', 'failed'],
  processing: ['sending', 'sent', 'delivered', 'failed'],
  sending: ['sent', 'delivered', 'failed'],
  sent: ['delivered', 'failed'],
  manual_review: ['sent', 'delivered', 'failed'],
};

export async function processN8nCallback(req) {
  const { eventId: callbackEventId, timestamp } = verifyN8nSignature(req);
  const { eventId, gymId, outboxId, status, providerMessageId } = req.body || {};
  if (
    typeof eventId !== 'string' ||
    typeof gymId !== 'string' ||
    typeof outboxId !== 'string' ||
    !/^[a-f\d]{24}$/i.test(gymId) ||
    !/^[a-f\d]{24}$/i.test(outboxId) ||
    !['processing', 'sending', 'sent', 'delivered', 'failed'].includes(status) ||
    (providerMessageId !== undefined &&
      (typeof providerMessageId !== 'string' || providerMessageId.length > 256))
  ) {
    throw new AppError('Invalid n8n callback payload', 400);
  }

  let receipt;
  try {
    receipt = await WebhookReceipt.create({
      eventId: callbackEventId,
      receivedAt: new Date(timestamp * 1000),
      expiresAt: new Date((timestamp + positiveInteger(process.env.N8N_WEBHOOK_MAX_SKEW_SECONDS, DEFAULT_MAX_SKEW_SECONDS) * 2) * 1000),
    });
  } catch (error) {
    if (error.code === 11000) throw new AppError('Webhook event was already processed', 409);
    throw error;
  }

  try {
    const outbound = await OutboundMessage.findOne({ _id: outboxId, gym: gymId });
    if (!outbound) throw new AppError('Outbound message not found', 404);
    if (outbound.n8nEventId !== eventId) throw new AppError('Callback does not match the outbound event', 409);
    if (
      providerMessageId &&
      outbound.providerMessageId &&
      outbound.providerMessageId !== providerMessageId
    ) {
      throw new AppError('Callback provider message does not match the outbound record', 409);
    }
    if (outbound.status === status) {
      if (providerMessageId && !outbound.providerMessageId) {
        outbound.providerMessageId = providerMessageId;
        await outbound.save();
      }
      return outbound;
    }
    if (!CALLBACK_TRANSITIONS[outbound.status]?.includes(status)) {
      throw new AppError(`Outbound message cannot transition from ${outbound.status} to ${status}`, 409);
    }

    const updated = await transitionOutboundMessage({
      outboundId: outbound._id,
      gymId: outbound.gym,
      nextStatus: status,
      errorMessage: status === 'failed' ? 'n8n reported delivery failure' : '',
      providerMessageId,
    });
    logEvent('info', 'n8n_callback_accepted', {
      eventId: callbackEventId,
      gymId: outbound.gym.toString(),
      outboxId: outbound._id.toString(),
      status,
    });
    return updated;
  } catch (error) {
    await WebhookReceipt.deleteOne({ _id: receipt._id });
    throw error;
  }
}
