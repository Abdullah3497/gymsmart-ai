import { ChatwootMessage, OutboundMessage } from '../models/index.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { processN8nCallback, retryDeadLetterN8nEvent } from '../services/n8nWebhook.js';
import {
  listRenewalOutboxAttention,
  reconcileWahaSend,
  retryFailedWahaSend,
} from '../services/renewalRecovery.js';
import { dispatchApprovedRenewal } from '../services/waha.js';
import { processWahaWebhook } from '../services/wahaWebhook.js';
import { AppError } from '../utils/AppError.js';

export const n8nDispatch = asyncHandler(async (req, res) => {
  const result = await dispatchApprovedRenewal(req);
  if (!result.ok) {
    const statusCode = result.errorCode === 'invalid_recipient_number' ? 422 : result.retryable ? 503 : 502;
    return res.status(statusCode).json(result);
  }
  res.json(result);
});

export const n8nCallback = asyncHandler(async (req, res) => {
  const outbound = await processN8nCallback(req);
  res.json({ ok: true, outboxId: outbound._id, status: outbound.status });
});

export const wahaWebhook = asyncHandler(async (req, res) => {
  res.json(await processWahaWebhook(req));
});

export const renewalOutboxAttention = asyncHandler(async (req, res) => {
  const result = await listRenewalOutboxAttention({
    gymId: req.gymId,
    page: req.query.page,
    limit: req.query.limit,
  });
  res.json(result);
});

export const reconcileRenewalOutbox = asyncHandler(async (req, res) => {
  const { action, providerMessageId, note } = req.body || {};
  if (
    typeof action !== 'string' ||
    (providerMessageId !== undefined &&
      (typeof providerMessageId !== 'string' || providerMessageId.length > 256)) ||
    (note !== undefined && (typeof note !== 'string' || note.length > 500))
  ) {
    throw new AppError('Invalid outbox reconciliation payload', 400);
  }
  const outbound = await reconcileWahaSend({
    outboxId: req.params.outboxId,
    gymId: req.gymId,
    actorId: req.user._id,
    action,
    providerMessageId,
    note,
  });
  res.json({
    ok: true,
    outboxId: outbound._id,
    status: outbound.status,
    providerMessageId: outbound.providerMessageId || null,
  });
});

export const retryWahaOutbox = asyncHandler(async (req, res) => {
  const { note } = req.body || {};
  if (note !== undefined && (typeof note !== 'string' || note.length > 500)) {
    throw new AppError('Invalid retry note', 400);
  }
  const outbound = await retryFailedWahaSend({
    outboxId: req.params.outboxId,
    gymId: req.gymId,
    actorId: req.user._id,
    note,
  });
  res.json({
    ok: true,
    outboxId: outbound._id,
    eventId: outbound.n8nEventId,
    status: outbound.status,
  });
});

export const retryN8nEvent = asyncHandler(async (req, res) => {
  const outbound = await retryDeadLetterN8nEvent({
    outboxId: req.params.outboxId,
    gymId: req.gymId,
    actorId: req.user._id,
  });
  res.json({
    ok: true,
    outboxId: outbound._id,
    eventId: outbound.n8nEventId,
    status: outbound.n8nDispatchStatus,
    manualRetryCount: outbound.n8nManualRetryCount,
  });
});

export const listMessages = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const status = req.query.status;
  const outboundFilter = { gym: req.gymId };
  if (status && status !== 'all') outboundFilter.status = status;

  const [outboundItems, outboundTotal, inboundItems] = await Promise.all([
    OutboundMessage.find(outboundFilter)
      .select(
        'followUp member messageContent status n8nDispatchStatus n8nDispatchAttempts attemptCount lastError n8nLastError providerMessageId queuedAt sentAt deliveredAt failedAt createdAt'
      )
      .populate('member', 'fullName memberCode phone')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    OutboundMessage.countDocuments(outboundFilter),
    ChatwootMessage.find({ gym: req.gymId, direction: 'incoming' })
      .select('member content providerMessageId syncStatus lastError sentAt createdAt')
      .populate('member', 'fullName memberCode phone')
      .sort({ sentAt: -1 })
      .limit(30),
  ]);

  res.json({
    outbound: {
      items: outboundItems,
      total: outboundTotal,
      page,
      pages: Math.ceil(outboundTotal / limit) || 1,
    },
    inbound: inboundItems,
  });
});
