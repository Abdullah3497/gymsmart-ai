import { randomUUID } from 'node:crypto';
import { ChatwootSyncJob, FollowUp, OutboundMessage } from '../models/index.js';
import { Member } from '../models/Member.js';
import { AppError } from '../utils/AppError.js';
import { maxWahaSendAttempts, normalizePakistaniWhatsAppNumber } from './waha.js';
import {
  ensureApprovedFollowUpOutbox,
  ensureChatwootSyncJob,
  transitionOutboundMessage,
} from './renewalDispatch.js';

const DEFAULT_STALE_SEND_MS = 300000;
const DEFAULT_RECOVERY_INTERVAL_MS = 30000;
const RECOVERY_BATCH_SIZE = 100;

let workerTimer;
let cycleRunning = false;

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function staleWahaThresholdMs() {
  const configured = positiveInteger(process.env.WAHA_STALE_SEND_MS, DEFAULT_STALE_SEND_MS);
  const requestTimeout = positiveInteger(process.env.WAHA_HTTP_TIMEOUT_MS, 10000);
  return Math.max(configured, requestTimeout * 2);
}

function staleSendingFilter(cutoff) {
  return {
    status: 'sending',
    $or: [
      { sendingAt: { $lte: cutoff } },
      { sendingAt: null, updatedAt: { $lte: cutoff } },
    ],
  };
}

async function flagStaleSendingOutboxes(now) {
  const cutoff = new Date(now.getTime() - staleWahaThresholdMs());
  const candidates = await OutboundMessage.find(staleSendingFilter(cutoff))
    .select('_id gym')
    .limit(RECOVERY_BATCH_SIZE);
  let flagged = 0;

  for (const candidate of candidates) {
    try {
      await transitionOutboundMessage({
        outboundId: candidate._id,
        gymId: candidate.gym,
        nextStatus: 'manual_review',
        errorMessage: 'provider_outcome_unknown',
        operatorAction: {
          action: 'stale_send_flagged',
          note: 'WAHA send exceeded the configured stale threshold.',
        },
      });
      flagged += 1;
    } catch (error) {
      if (error.statusCode !== 409) throw error;
    }
  }
  return flagged;
}

async function ensureApprovedOutboxes() {
  const followUps = await FollowUp.find({
    status: 'approved',
    approvedBy: { $ne: null },
    approvedAt: { $ne: null },
    approvedMessage: { $ne: '' },
  })
    .select('_id gym')
    .limit(RECOVERY_BATCH_SIZE);
  let ensured = 0;
  for (const followUp of followUps) {
    await ensureApprovedFollowUpOutbox({ followUpId: followUp._id, gymId: followUp.gym });
    ensured += 1;
  }
  return ensured;
}

function followUpState(outbound) {
  return {
    status: outbound.status,
    queuedAt: outbound.queuedAt || null,
    processingAt: outbound.processingAt || null,
    sendingAt: outbound.sendingAt || null,
    sentAt: outbound.sentAt || null,
    deliveredAt: outbound.deliveredAt || null,
    failedAt: outbound.failedAt || null,
    manualReviewAt: outbound.manualReviewAt || null,
    lastError: outbound.lastError || '',
  };
}

async function repairFollowUpStatuses() {
  const mismatches = await OutboundMessage.aggregate([
    {
      $lookup: {
        from: FollowUp.collection.name,
        localField: 'followUp',
        foreignField: '_id',
        as: 'followUpRecord',
      },
    },
    { $unwind: '$followUpRecord' },
    {
      $match: {
        $expr: {
          $and: [
            { $eq: ['$gym', '$followUpRecord.gym'] },
            { $ne: ['$status', '$followUpRecord.status'] },
          ],
        },
      },
    },
    {
      $project: {
        _id: 1,
        gym: 1,
        followUp: 1,
        status: 1,
        queuedAt: 1,
        processingAt: 1,
        sendingAt: 1,
        sentAt: 1,
        deliveredAt: 1,
        failedAt: 1,
        manualReviewAt: 1,
        lastError: 1,
        previousFollowUpStatus: '$followUpRecord.status',
      },
    },
    { $limit: RECOVERY_BATCH_SIZE },
  ]);
  let repaired = 0;

  for (const outbound of mismatches) {
    const result = await FollowUp.updateOne(
      {
        _id: outbound.followUp,
        gym: outbound.gym,
        status: outbound.previousFollowUpStatus,
      },
      { $set: followUpState(outbound) }
    );
    if (result.modifiedCount) repaired += 1;
  }
  return repaired;
}

async function repairChatwootJobs(now) {
  const missingJobs = await OutboundMessage.aggregate([
    { $match: { status: { $in: ['sent', 'delivered'] } } },
    {
      $lookup: {
        from: ChatwootSyncJob.collection.name,
        localField: '_id',
        foreignField: 'outbound',
        as: 'syncJobs',
      },
    },
    { $match: { syncJobs: { $eq: [] } } },
    { $project: { _id: 1, gym: 1, member: 1, idempotencyKey: 1, status: 1 } },
    { $limit: RECOVERY_BATCH_SIZE },
  ]);
  let restored = 0;
  for (const outbound of missingJobs) {
    await ensureChatwootSyncJob(outbound, now);
    restored += 1;
  }
  return restored;
}

export async function reconcileRenewalState({ now = new Date() } = {}) {
  if (cycleRunning) {
    return {
      staleMarked: 0,
      approvedOutboxesEnsured: 0,
      followUpsRepaired: 0,
      chatwootJobsRestored: 0,
    };
  }

  cycleRunning = true;
  try {
    const staleMarked = await flagStaleSendingOutboxes(now);
    const approvedOutboxesEnsured = await ensureApprovedOutboxes();
    const followUpsRepaired = await repairFollowUpStatuses();
    const chatwootJobsRestored = await repairChatwootJobs(now);
    return { staleMarked, approvedOutboxesEnsured, followUpsRepaired, chatwootJobsRestored };
  } finally {
    cycleRunning = false;
  }
}

export function startRenewalRecoveryWorker() {
  if (workerTimer) return;
  const run = () => {
    reconcileRenewalState().catch((error) => {
      console.error(JSON.stringify({
        level: 'error',
        event: 'renewal_recovery_cycle_failed',
        errorCode: error instanceof AppError ? 'recovery_conflict' : 'worker_error',
      }));
    });
  };
  run();
  workerTimer = setInterval(run, positiveInteger(process.env.RENEWAL_RECOVERY_INTERVAL_MS, DEFAULT_RECOVERY_INTERVAL_MS));
  workerTimer.unref();
}

export async function listRenewalOutboxAttention({ gymId, page = 1, limit = 20 }) {
  const safePage = positiveInteger(page, 1);
  const safeLimit = Math.min(50, positiveInteger(limit, 20));
  const cutoff = new Date(Date.now() - staleWahaThresholdMs());
  const filter = {
    gym: gymId,
    $or: [
      { status: 'manual_review' },
      { status: 'failed' },
      { n8nDispatchStatus: { $in: ['failed', 'dead_letter'] } },
      staleSendingFilter(cutoff),
    ],
  };
  const [items, total] = await Promise.all([
    OutboundMessage.find(filter)
      .select(
        'followUp member messageContent status sendingAt sentAt failedAt manualReviewAt providerMessageId sendNextAttemptAt lastError attemptCount n8nEventId n8nDispatchStatus n8nDispatchAttempts n8nTotalDispatchAttempts n8nManualRetryCount n8nLastError n8nDeadLetteredAt operatorHistory createdAt updatedAt'
      )
      .populate('member', 'fullName memberCode')
      .sort({ updatedAt: -1, _id: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit),
    OutboundMessage.countDocuments(filter),
  ]);
  const invalidNumberMemberIds = items
    .filter((item) => item.status === 'failed' && item.lastError === 'invalid_recipient_number')
    .map((item) => item.member?._id || item.member)
    .filter(Boolean);
  const membersWithValidPhone = invalidNumberMemberIds.length
    ? await Member.find({ _id: { $in: invalidNumberMemberIds }, gym: gymId }).select('_id phone')
    : [];
  const validPhoneIds = new Set(
    membersWithValidPhone
      .filter((member) => normalizePakistaniWhatsAppNumber(member.phone))
      .map((member) => member._id.toString())
  );
  const now = new Date();
  const canRetry = (item) => {
    if (
      item.status !== 'failed' ||
      item.providerMessageId ||
      item.attemptCount >= maxWahaSendAttempts()
    ) {
      return false;
    }
    if (item.lastError === 'operator_confirmed_not_sent') return true;
    if (/^waha_http_5[0-9]{2}$/.test(item.lastError || '')) return true;
    if (item.lastError === 'invalid_recipient_number') {
      const memberId = (item.member?._id || item.member).toString();
      return validPhoneIds.has(memberId);
    }
    return (
      item.lastError === 'waha_http_429' &&
      item.sendNextAttemptAt &&
      item.sendNextAttemptAt <= now
    );
  };
  return {
    items: items.map((item) => ({ ...item.toObject(), canRetry: canRetry(item) })),
    total,
    page: safePage,
    pages: Math.ceil(total / safeLimit) || 1,
  };
}

export async function retryFailedWahaSend({
  outboxId,
  gymId,
  actorId,
  note = '',
  now = new Date(),
}) {
  const outbound = await OutboundMessage.findOne({ _id: outboxId, gym: gymId });
  if (!outbound) throw new AppError('Outbound message not found', 404);
  if (outbound.status !== 'failed') {
    throw new AppError('Only failed WhatsApp messages can be retried', 409);
  }
  if (outbound.providerMessageId) {
    throw new AppError('A provider message ID exists; reconcile the delivery instead of retrying', 409);
  }
  if (outbound.attemptCount >= maxWahaSendAttempts()) {
    throw new AppError('WhatsApp send attempt limit reached', 409);
  }

  if (outbound.lastError === 'invalid_recipient_number') {
    const member = await Member.findOne({ _id: outbound.member, gym: outbound.gym }).select('phone');
    if (!member || !normalizePakistaniWhatsAppNumber(member.phone)) {
      throw new AppError('Correct the member WhatsApp number before retrying', 409);
    }
  } else if (outbound.lastError === 'waha_http_429') {
    if (!outbound.sendNextAttemptAt) {
      throw new AppError('WhatsApp retry is not available for this failure', 409);
    }
    if (outbound.sendNextAttemptAt > now) {
      throw new AppError('WhatsApp retry is not due yet', 429, {
        retryAt: outbound.sendNextAttemptAt,
      });
    }
  } else if (
    outbound.lastError !== 'operator_confirmed_not_sent' &&
    !/^waha_http_5[0-9]{2}$/.test(outbound.lastError || '')
  ) {
    throw new AppError('This failure may have an ambiguous provider outcome and cannot be retried safely', 409);
  }

  const previousEventId = outbound.n8nEventId || 'unknown';
  return transitionOutboundMessage({
    outboundId: outbound._id,
    gymId,
    nextStatus: 'queued',
    n8nEventRetryId: randomUUID(),
    operatorAction: {
      action: 'waha_manual_retry',
      actorId,
      note: `Previous event ${previousEventId}. ${String(note).trim()}`.slice(0, 500),
    },
  });
}

export async function reconcileWahaSend({
  outboxId,
  gymId,
  actorId,
  action,
  providerMessageId,
  note,
}) {
  if (!['confirmed_sent', 'confirmed_failed', 'manual_review'].includes(action)) {
    throw new AppError('Invalid reconciliation action', 400);
  }
  const outbound = await OutboundMessage.findOne({ _id: outboxId, gym: gymId });
  if (!outbound) throw new AppError('Outbound message not found', 404);
  if (!['sending', 'manual_review'].includes(outbound.status)) {
    throw new AppError('Only ambiguous sends can be reconciled', 409);
  }
  if (
    outbound.status === 'sending' &&
    Date.now() - new Date(outbound.sendingAt || outbound.updatedAt).getTime() < staleWahaThresholdMs()
  ) {
    throw new AppError('WAHA send has not exceeded the stale threshold', 409);
  }

  const nextStatus =
    action === 'confirmed_sent'
      ? 'sent'
      : action === 'confirmed_failed'
        ? 'failed'
        : 'manual_review';
  return transitionOutboundMessage({
    outboundId: outbound._id,
    gymId,
    nextStatus,
    errorMessage: action === 'confirmed_failed' ? 'operator_confirmed_not_sent' : '',
    ...(providerMessageId ? { providerMessageId } : {}),
    operatorAction: { action, actorId, note },
  });
}
