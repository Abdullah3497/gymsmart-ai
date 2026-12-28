import { Member, OutboundMessage, FollowUp } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { transitionOutboundMessage } from './renewalDispatch.js';
import { verifyN8nSignature } from './n8nWebhook.js';

const DEFAULT_TIMEOUT_MS = 10000;
const DEFAULT_MAX_SEND_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 30000;

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function getWahaConfig(session) {
  const apiUrl = process.env.WAHA_API_URL || '';
  const apiKey = process.env.WAHA_API_KEY || '';
  if (!apiUrl && !apiKey) {
    throw new AppError('WAHA is not configured', 503);
  }
  if (!apiUrl || !apiKey || !session) {
    throw new AppError('WAHA URL, API key, and gym session must all be configured', 503);
  }
  if (apiKey.length < 32 || apiKey.startsWith('replace_with_')) {
    throw new AppError('WAHA API key is not configured correctly', 503);
  }

  let url;
  try {
    url = new URL(apiUrl);
  } catch {
    throw new AppError('WAHA API URL is invalid', 503);
  }
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && localHost && url.protocol === 'http:'))
  ) {
    throw new AppError('WAHA API URL must use HTTPS', 503);
  }

  return {
    url: new URL('/api/sendText', url),
    apiKey,
    session,
    timeout: positiveInteger(process.env.WAHA_HTTP_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
  };
}

/**
 * Single-gym mode (for WAHA Core, which supports only one session, usually "default").
 * Enabled only when BOTH WAHA_SESSION and WAHA_SESSION_GYM_ID are set. The named session is bound
 * to exactly one gym; other gyms are refused rather than sharing that gym's WhatsApp number.
 * Returns null when single-gym mode is off (multi-gym mode: one "gymsmart-<gymId>" session per gym).
 */
export function wahaSingleGymBinding() {
  const session = String(process.env.WAHA_SESSION || '').trim();
  const gymId = String(process.env.WAHA_SESSION_GYM_ID || '').trim().toLowerCase();
  if (!session || !gymId) return null;
  if (!/^[a-f\d]{24}$/.test(gymId) || !/^[A-Za-z0-9_-]{1,64}$/.test(session)) {
    throw new AppError('WAHA_SESSION and WAHA_SESSION_GYM_ID are not configured correctly', 503);
  }
  return { session, gymId };
}

export function wahaSessionForGym(gymId) {
  const id = gymId?.toString?.() || '';
  if (!/^[a-f\d]{24}$/i.test(id)) throw new AppError('Invalid gym session mapping', 400);
  const single = wahaSingleGymBinding();
  if (single) {
    if (id.toLowerCase() !== single.gymId) {
      throw new AppError('WhatsApp (WAHA) is not configured for this gym', 503);
    }
    return single.session;
  }
  return `gymsmart-${id.toLowerCase()}`;
}

export function normalizePakistaniWhatsAppNumber(value) {
  if (typeof value !== 'string' || !/^[+0-9()\s.-]+$/.test(value)) return null;
  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = `92${digits.slice(1)}`;
  if (digits.length === 10 && digits.startsWith('3')) digits = `92${digits}`;
  if (!/^923\d{9}$/.test(digits)) return null;
  return `${digits}@c.us`;
}

function providerMessageId(payload) {
  const id = payload?.id;
  if (typeof id === 'string') return id.slice(0, 256);
  if (id && typeof id === 'object') {
    const serialized = id._serialized || id.id;
    if (typeof serialized === 'string') return serialized.slice(0, 256);
  }
  if (typeof payload?.messageId === 'string') return payload.messageId.slice(0, 256);
  return '';
}

function retryDelay(attempt) {
  const base = positiveInteger(process.env.WAHA_RETRY_BASE_DELAY_MS, DEFAULT_RETRY_BASE_MS);
  return Math.min(base * (2 ** Math.min(attempt - 1, 10)), 3600000);
}

export function maxWahaSendAttempts() {
  return positiveInteger(process.env.WAHA_MAX_SEND_ATTEMPTS, DEFAULT_MAX_SEND_ATTEMPTS);
}

function logEvent(level, event, details) {
  const entry = JSON.stringify({ level, event, ...details });
  if (level === 'error') console.error(entry);
  else console.info(entry);
}

/**
 * WhatsApp increasingly identifies senders by a privacy "linked ID" (`<digits>@lid`) instead of
 * their phone number. Ask WAHA for the phone number behind a LID so inbound messages can still be
 * matched to a member. Returns a normalized `923…@c.us` chat ID, or null when WAHA has no mapping
 * or the number is not a Pakistani mobile. Network failures throw a 503 so WAHA retries the webhook.
 */
export async function resolveWahaLidToPhone({ session, lid, fetchImpl = fetch }) {
  if (typeof lid !== 'string' || !/^\d{5,30}@lid$/i.test(lid)) return null;
  const config = getWahaConfig(session);
  const url = new URL(
    `/api/${encodeURIComponent(session)}/lids/${encodeURIComponent(lid)}`,
    config.url
  );
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeout);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      headers: { Accept: 'application/json', 'X-Api-Key': config.apiKey },
      signal: controller.signal,
    });
  } catch {
    logEvent('warn', 'waha_lid_lookup_failed', { errorCode: 'network_error' });
    throw new AppError('WAHA contact lookup failed', 503);
  } finally {
    clearTimeout(timeout);
  }
  if (response.status === 404) return null;
  if (!response.ok) {
    logEvent('warn', 'waha_lid_lookup_failed', { errorCode: `http_${response.status}` });
    throw new AppError('WAHA contact lookup failed', 503);
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    return null;
  }
  const pn = typeof data?.pn === 'string' ? data.pn : '';
  return normalizePakistaniWhatsAppNumber(pn.replace(/@(c\.us|s\.whatsapp\.net)$/i, ''));
}

async function postWahaText({ config, chatId, text, fetchImpl }) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeout);
  try {
    const response = await fetchImpl(config.url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Api-Key': config.apiKey,
      },
      body: JSON.stringify({ session: config.session, chatId, text }),
      signal: controller.signal,
    });

    if (response.status === 429) {
      const error = new Error('waha_http_429');
      error.retryable = true;
      throw error;
    }
    if (!response.ok) throw new Error(`waha_http_${response.status}`);

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      // WAHA acceptance is authoritative even if its optional response body is unreadable.
    }
    return providerMessageId(payload);
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('waha_timeout_unknown');
    if (/^waha_http_[0-9]{3}$/.test(error?.message || '')) throw error;
    throw new Error('waha_network_error_unknown');
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Send a free-text WhatsApp message from the gym's WAHA session (staff replies typed in Chatwoot,
 * AI auto-replies). Returns WAHA's message ID ('' if WAHA did not return one). Throws on failure
 * with a code such as waha_http_401, waha_timeout_unknown or waha_network_error_unknown; callers
 * must not retry automatically, because a timeout may still have delivered the message.
 */
/** The gym's own connected WhatsApp number (digits), e.g. to send the owner's daily report. */
export async function wahaOwnNumber({ gymId, fetchImpl = fetch }) {
  const config = getWahaConfig(wahaSessionForGym(gymId));
  const url = new URL(`/api/sessions/${encodeURIComponent(config.session)}`, config.url);
  const response = await fetchImpl(url, {
    headers: { 'X-Api-Key': config.apiKey, Accept: 'application/json' },
    signal: AbortSignal.timeout(config.timeout),
  });
  if (!response.ok) return '';
  const body = await response.json().catch(() => ({}));
  return String(body?.me?.id || '').replace(/@c\.us$/, '').replace(/\D/g, '');
}

export async function sendWahaText({ gymId, phone, text, fetchImpl = fetch }) {
  const chatId = normalizePakistaniWhatsAppNumber(phone);
  if (!chatId) throw new AppError('Member does not have a valid WhatsApp phone number', 400);
  if (typeof text !== 'string' || !text.trim() || text.length > 4000) {
    throw new AppError('WhatsApp message text is empty or too long', 400);
  }
  const config = getWahaConfig(wahaSessionForGym(gymId));
  return postWahaText({ config, chatId, text, fetchImpl });
}

function responseFor(outbound, { duplicate = false, retryable = false, errorCode = '' } = {}) {
  return {
    ok: outbound.status !== 'failed',
    duplicate,
    eventId: outbound.n8nEventId,
    gymId: outbound.gym.toString(),
    outboxId: outbound._id.toString(),
    status: outbound.status,
    providerMessageId: outbound.providerMessageId || null,
    retryAt: outbound.sendNextAttemptAt || null,
    retryable,
    ...(errorCode ? { errorCode } : {}),
  };
}

export async function dispatchApprovedRenewal(req, { fetchImpl = fetch } = {}) {
  const { eventId: signedEventId, timestamp } = verifyN8nSignature(req);
  const { eventId, gymId, outboxId } = req.body || {};
  if (
    typeof eventId !== 'string' ||
    eventId !== signedEventId ||
    typeof gymId !== 'string' ||
    !/^[a-f\d]{24}$/i.test(gymId) ||
    typeof outboxId !== 'string' ||
    !/^[a-f\d]{24}$/i.test(outboxId) ||
    req.body.timestamp !== timestamp
  ) {
    throw new AppError('Invalid n8n dispatch payload', 400);
  }

  let outbound = await OutboundMessage.findOne({ _id: outboxId, gym: gymId, n8nEventId: eventId });
  if (!outbound) throw new AppError('Approved outbound event not found', 404);
  if (outbound.n8nDispatchStatus !== 'acknowledged') {
    throw new AppError('n8n event delivery has not been acknowledged', 409);
  }

  const followUp = await FollowUp.findOne({
    _id: outbound.followUp,
    gym: outbound.gym,
    approvedBy: { $ne: null },
    approvedAt: { $ne: null },
    approvedMessage: outbound.messageContent,
  });
  if (!followUp) throw new AppError('Outbound message is not backed by an approved renewal', 403);

  if (['sent', 'delivered'].includes(outbound.status)) return responseFor(outbound, { duplicate: true });
  if (outbound.status === 'sending') return responseFor(outbound, { duplicate: true, retryable: false });
  if (!['queued', 'processing', 'failed'].includes(outbound.status) ||
    !['queued', 'processing', 'failed'].includes(followUp.status)) {
    throw new AppError('Renewal is not approved for WhatsApp dispatch', 403);
  }
  if (outbound.status === 'failed') {
    if (!outbound.sendNextAttemptAt) {
      throw new AppError('Outbound message requires manual review before retry', 409);
    }
    if (outbound.sendNextAttemptAt > new Date()) {
      throw new AppError('Outbound message retry is not due yet', 429, {
        retryAt: outbound.sendNextAttemptAt,
      });
    }
    const maximumAttempts = maxWahaSendAttempts();
    if (outbound.attemptCount >= maximumAttempts) {
      throw new AppError('Outbound message retry limit reached', 409);
    }
    outbound = await transitionOutboundMessage({
      outboundId: outbound._id,
      gymId: outbound.gym,
      nextStatus: 'queued',
    });
  }
  if (!['queued', 'processing'].includes(outbound.status)) {
    throw new AppError('Outbound message is not eligible for dispatch', 409);
  }

  const member = await Member.findOne({ _id: outbound.member, gym: outbound.gym }).select('phone membershipStatus');
  if (!member) throw new AppError('Outbound member not found', 404);
  if (member.membershipStatus === 'archived') {
    const failed = await transitionOutboundMessage({
      outboundId: outbound._id,
      gymId: outbound.gym,
      nextStatus: 'failed',
      errorMessage: 'member_archived',
    });
    logEvent('info', 'waha_dispatch_skipped_archived', { eventId, gymId, outboxId });
    return responseFor(failed, { errorCode: 'member_archived' });
  }
  const chatId = normalizePakistaniWhatsAppNumber(member.phone);
  if (!chatId) {
    const failed = await transitionOutboundMessage({
      outboundId: outbound._id,
      gymId: outbound.gym,
      nextStatus: 'failed',
      errorMessage: 'invalid_recipient_number',
    });
    logEvent('error', 'waha_dispatch_rejected', {
      eventId,
      gymId,
      outboxId,
      errorCode: 'invalid_recipient_number',
    });
    return responseFor(failed, { errorCode: 'invalid_recipient_number' });
  }

  const config = getWahaConfig(wahaSessionForGym(outbound.gym));
  const maximumAttempts = maxWahaSendAttempts();
  if (outbound.attemptCount >= maximumAttempts) {
    throw new AppError('Outbound message retry limit reached', 409);
  }

  const sending = await transitionOutboundMessage({
    outboundId: outbound._id,
    gymId: outbound.gym,
    nextStatus: 'sending',
  });
  const context = {
    eventId,
    gymId,
    outboxId,
    attempt: sending.attemptCount,
  };

  let messageId;
  try {
    messageId = await postWahaText({
      config,
      chatId,
      text: outbound.messageContent,
      fetchImpl,
    });
  } catch (error) {
    const errorCode = /^waha_http_[0-9]{3}$/.test(error.message)
      ? error.message
      : error.message === 'waha_timeout_unknown'
        ? 'provider_timeout_unknown'
        : 'provider_network_error_unknown';
    const canRetry =
      error.retryable === true &&
      sending.attemptCount < maximumAttempts;
    const nextAttemptAt = canRetry
      ? new Date(Date.now() + retryDelay(sending.attemptCount))
      : null;
    const failed = await transitionOutboundMessage({
      outboundId: sending._id,
      gymId: sending.gym,
      nextStatus: 'failed',
      errorMessage: errorCode,
      nextAttemptAt,
    });
    logEvent('error', 'waha_message_failed', { ...context, errorCode, retryable: canRetry });
    return responseFor(failed, { retryable: canRetry, errorCode });
  }

  const sent = await transitionOutboundMessage({
    outboundId: sending._id,
    gymId: sending.gym,
    nextStatus: 'sent',
    providerMessageId: messageId,
  });
  logEvent('info', 'waha_message_accepted', context);
  return responseFor(sent);
}
