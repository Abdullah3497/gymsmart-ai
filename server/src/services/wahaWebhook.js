import { timingSafeEqual } from 'node:crypto';
import { ChatwootInboundSyncJob, ChatwootMessage, Gym, Member, OutboundMessage } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { transitionOutboundMessage } from './renewalDispatch.js';
import {
  normalizePakistaniWhatsAppNumber,
  resolveWahaLidToPhone,
  wahaSessionForGym,
  wahaSingleGymBinding,
} from './waha.js';

function objectValue(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function verifyWebhookSecret(req) {
  const secret = process.env.WAHA_WEBHOOK_SECRET || '';
  const provided = req.get('x-waha-webhook-secret') || '';
  const expectedBuffer = Buffer.from(secret);
  const providedBuffer = Buffer.from(provided);
  if (
    secret.length < 32 ||
    secret.startsWith('replace_with_') ||
    expectedBuffer.length !== providedBuffer.length ||
    !timingSafeEqual(expectedBuffer, providedBuffer)
  ) {
    throw new AppError('Invalid WAHA webhook authentication', 401);
  }
}

function providerMessageId(payload) {
  const data = objectValue(payload._data);
  const key = objectValue(payload.key);
  const id = objectValue(payload.id);
  const value = id._serialized || payload.id || data.id?._serialized || key.id;
  return typeof value === 'string' && value.length <= 256 ? value : '';
}

function messageTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value < 1e12 ? value * 1000 : value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return new Date(value);
  return new Date();
}

function memberPhonePattern(chatId) {
  const national = chatId.split('@')[0].slice(2);
  const spacedDigits = national.split('').join('\\D*');
  return new RegExp(`^\\D*(?:(?:00|\\+)?92\\D*)?0?${spacedDigits}\\D*$`, 'i');
}

async function findMemberByPhone(gymId, chatId) {
  const candidates = await Member.find({
    gym: gymId,
    phone: { $regex: memberPhonePattern(chatId) },
  })
    .select('_id phone')
    .limit(50);
  const matches = candidates.filter(
    (member) => normalizePakistaniWhatsAppNumber(member.phone) === chatId
  );
  return matches.length === 1 ? matches[0] : null;
}

async function ensureInboundJob(message) {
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

// Logs why an inbound event was dropped (no message content or phone numbers).
function ignored(reason, extra = {}) {
  if (process.env.NODE_ENV !== 'test') {
    console.info(JSON.stringify({ level: 'info', event: 'waha_inbound_ignored', reason, ...extra }));
  }
  return { ok: true, ignored: true };
}

export async function processWahaWebhook(req, { fetchImpl = fetch } = {}) {
  verifyWebhookSecret(req);
  const body = objectValue(req.body);
  const event = typeof body.event === 'string' ? body.event : '';
  if (!['message', 'message.any', 'message.ack'].includes(event)) {
    return { ok: true, ignored: true };
  }

  const session = typeof body.session === 'string' ? body.session : '';
  // The gym is derived only from server configuration/session naming, never from payload fields.
  const single = wahaSingleGymBinding();
  let gymId;
  if (single) {
    if (session !== single.session) throw new AppError('Unknown WAHA session', 404);
    gymId = single.gymId;
  } else {
    const match = /^gymsmart-([a-f\d]{24})$/i.exec(session);
    if (!match) throw new AppError('Unknown WAHA session', 404);
    gymId = match[1].toLowerCase();
  }
  const gym = await Gym.findById(gymId).select('_id');
  const expectedSession = gym ? wahaSessionForGym(gym._id) : '';
  if (!gym || (single ? expectedSession !== session : expectedSession !== session.toLowerCase())) {
    throw new AppError('Unknown WAHA session', 404);
  }

  const payload = objectValue(body.payload);

  if (event === 'message.ack') {
    const id = providerMessageId(payload);
    if (!id) return { ok: true, ignored: true };
    const ackNum = Number(payload.ack);
    const ackName = String(payload.ackName || '').toUpperCase();
    const isDelivered =
      (Number.isFinite(ackNum) && ackNum >= 3) ||
      ['DEVICE', 'READ', 'PLAYED'].includes(ackName);
    if (!isDelivered) return { ok: true, ignored: true };

    const outbound = await OutboundMessage.findOne({ gym: gym._id, providerMessageId: id });
    if (!outbound) return { ok: true, ignored: true };
    if (outbound.status === 'delivered') return { ok: true, duplicate: true };
    if (outbound.status !== 'sent') return { ok: true, ignored: true };

    try {
      await transitionOutboundMessage({
        outboundId: outbound._id,
        gymId: gym._id,
        nextStatus: 'delivered',
      });
    } catch (error) {
      if (error.statusCode === 409) return { ok: true, duplicate: true };
      throw error;
    }
    return { ok: true, delivered: true, outboxId: outbound._id };
  }

  if (payload.fromMe === true || payload.from_me === true) return ignored('from_me', { webhookEvent: event });
  const from = typeof payload.from === 'string' ? payload.from : payload.chatId;
  if (typeof from !== 'string' || /@(g\.us|broadcast|newsletter)$/i.test(from)) {
    return ignored('not_a_direct_chat', { webhookEvent: event, kind: typeof from === 'string' ? from.split('@')[1] : typeof from });
  }

  const id = providerMessageId(payload);
  const content =
    typeof payload.body === 'string'
      ? payload.body
      : typeof payload.text?.body === 'string'
        ? payload.text.body
        : '';
  if (!id || !content || content.length > 10000) {
    return ignored(!id ? 'no_message_id' : !content ? 'no_text' : 'too_long', { webhookEvent: event, kind: from.split('@')[1] });
  }

  // Senders may be identified by a privacy linked ID (`<digits>@lid`); ask WAHA for the phone number.
  const chatId = /@lid$/i.test(from)
    ? await resolveWahaLidToPhone({ session, lid: from, fetchImpl })
    : normalizePakistaniWhatsAppNumber(from.replace(/@c\.us$/i, ''));
  if (!chatId) {
    return ignored('sender_phone_unknown', { webhookEvent: event, kind: from.split('@')[1] });
  }

  const member = await findMemberByPhone(gymId, chatId);
  if (!member) {
    console.info(JSON.stringify({
      level: 'info',
      event: 'waha_inbound_unmatched_member',
      gymId: gymId.toString(),
      providerMessageId: id,
    }));
    return { ok: true, ignored: true };
  }

  let message = await ChatwootMessage.findOne({
    gym: gymId,
    providerMessageId: id,
    direction: 'incoming',
  });
  if (message) {
    if (
      message.member.toString() !== member._id.toString() ||
      message.content !== content
    ) {
      throw new AppError('WAHA message ID payload conflict', 409);
    }
    await ensureInboundJob(message);
    return { ok: true, duplicate: true };
  }

  const externalId = `waha:${gymId}:${id}`;
  message = await ChatwootMessage.create({
    gym: gymId,
    member: member._id,
    accountId: `pending:${gymId}`,
    conversationId: `pending:${gymId}:${id}`,
    externalId,
    providerMessageId: id,
    direction: 'incoming',
    private: false,
    content,
    syncStatus: 'pending',
    sentAt: messageTime(payload.timestamp || payload.t),
  });

  try {
    await ChatwootInboundSyncJob.create({
      gym: gymId,
      member: member._id,
      message: message._id,
      providerMessageId: id,
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    await ChatwootMessage.deleteOne({ _id: message._id, gym: gymId, syncStatus: 'pending' });
    const duplicate = await ChatwootInboundSyncJob.findOne({ gym: gymId, providerMessageId: id });
    if (!duplicate) throw error;
    return { ok: true, duplicate: true };
  }

  console.info(JSON.stringify({
    level: 'info',
    event: 'waha_inbound_queued',
    gymId: gymId.toString(),
    memberId: member._id.toString(),
    providerMessageId: id,
  }));
  return { ok: true, queued: true };
}
