import { randomUUID } from 'node:crypto';
import { ChatwootSyncJob, FollowUp, Member, OutboundMessage } from '../models/index.js';
import { AppError } from '../utils/AppError.js';

const OUTBOUND_TRANSITIONS = {
  queued: ['processing', 'sending', 'sent', 'delivered', 'failed'],
  processing: ['sending', 'sent', 'delivered', 'failed'],
  sending: ['sent', 'delivered', 'failed', 'manual_review'],
  sent: ['delivered', 'failed'],
  failed: ['queued'],
  manual_review: ['sent', 'delivered', 'failed'],
  delivered: [],
  cancelled: [],
};

function conflict(message) {
  return new AppError(message, 409);
}

export async function ensureApprovedFollowUpOutbox({ followUpId, gymId }) {
  let followUp = await FollowUp.findOne({ _id: followUpId, gym: gymId });
  if (!followUp) throw new AppError('Follow-up not found', 404);

  if (followUp.status !== 'approved' && followUp.status !== 'queued') {
    throw conflict(`A follow-up in ${followUp.status} status cannot be approved`);
  }
  if (!followUp.approvedBy || !followUp.approvedAt || !followUp.approvedMessage) {
    throw conflict('Approved follow-up is missing approval details');
  }

  let outbound = await OutboundMessage.findOne({ gym: gymId, followUp: followUp._id });
  if (!outbound) {
    if (followUp.status !== 'approved' || !followUp.approvedMessage) {
      throw conflict('Approved follow-up is missing its outbound queue record');
    }

    try {
      outbound = await OutboundMessage.create({
        gym: gymId,
        followUp: followUp._id,
        member: followUp.member,
        membership: followUp.membership,
        messageContent: followUp.approvedMessage,
        idempotencyKey: randomUUID(),
        n8nEventId: randomUUID(),
        n8nEventCreatedAt: new Date(),
        status: 'queued',
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      outbound = await OutboundMessage.findOne({ gym: gymId, followUp: followUp._id });
      if (!outbound || outbound.messageContent !== followUp.approvedMessage) throw error;
    }
  }

  if (outbound.messageContent !== followUp.approvedMessage) {
    throw conflict('Queued message does not match the approved message');
  }

  if (followUp.status === 'approved') {
    followUp =
      (await FollowUp.findOneAndUpdate(
        { _id: followUp._id, gym: gymId, status: 'approved' },
        { $set: { status: 'queued', queuedAt: outbound.queuedAt } },
        { returnDocument: 'after', runValidators: true }
      )) || (await FollowUp.findOne({ _id: followUpId, gym: gymId }));
  }

  if (!followUp) throw new AppError('Follow-up not found', 404);
  return { followUp, outbound };
}

export async function approveFollowUp({ followUpId, gymId, approverId, editedMessage }) {
  let followUp = await FollowUp.findOne({ _id: followUpId, gym: gymId });
  if (!followUp) throw new AppError('Follow-up not found', 404);

  const member = await Member.findOne({ _id: followUp.member, gym: gymId }).select('membershipStatus');
  if (!member || member.membershipStatus === 'archived') {
    throw conflict('Archived members cannot receive renewal notifications');
  }

  if (followUp.status === 'draft') {
    const message = String(editedMessage ?? followUp.editedMessage ?? '').trim();
    if (!message) throw new AppError('A renewal message is required for approval', 400);

    followUp = await FollowUp.findOneAndUpdate(
      { _id: followUpId, gym: gymId, status: 'draft' },
      {
        $set: {
          status: 'approved',
          editedMessage: message,
          approvedMessage: message,
          approvedBy: approverId,
          approvedAt: new Date(),
          lastError: '',
        },
      },
      { returnDocument: 'after', runValidators: true }
    );
    if (!followUp) {
      followUp = await FollowUp.findOne({ _id: followUpId, gym: gymId });
      if (!followUp) throw new AppError('Follow-up not found', 404);
    }
  }

  return ensureApprovedFollowUpOutbox({ followUpId, gymId });
}

export async function rejectFollowUp({ followUpId, gymId, rejectedBy }) {
  const followUp = await FollowUp.findOne({ _id: followUpId, gym: gymId });
  if (!followUp) throw new AppError('Follow-up not found', 404);
  if (followUp.status === 'rejected') return followUp;
  if (followUp.status !== 'draft') {
    throw conflict(`A follow-up in ${followUp.status} status cannot be rejected`);
  }

  const rejected = await FollowUp.findOneAndUpdate(
    { _id: followUpId, gym: gymId, status: 'draft' },
    { $set: { status: 'rejected', rejectedBy, rejectedAt: new Date() } },
    { returnDocument: 'after', runValidators: true }
  );
  if (rejected) return rejected;

  const latest = await FollowUp.findOne({ _id: followUpId, gym: gymId });
  if (!latest) throw new AppError('Follow-up not found', 404);
  if (latest.status === 'rejected') return latest;
  throw conflict(`A follow-up in ${latest.status} status cannot be rejected`);
}

export async function transitionOutboundMessage({
  outboundId,
  gymId,
  nextStatus,
  errorMessage = '',
  providerMessageId,
  nextAttemptAt = null,
  operatorAction,
  n8nEventRetryId,
}) {
  const outbound = await OutboundMessage.findOne({ _id: outboundId, gym: gymId });
  if (!outbound) throw new AppError('Outbound message not found', 404);

  if (!OUTBOUND_TRANSITIONS[outbound.status]?.includes(nextStatus)) {
    throw conflict(`Outbound message cannot transition from ${outbound.status} to ${nextStatus}`);
  }
  if (nextStatus === 'failed' && !String(errorMessage).trim()) {
    throw new AppError('An error message is required when marking delivery failed', 400);
  }

  const now = new Date();
  const set = { status: nextStatus };
  if (nextStatus === 'queued') {
    set.queuedAt = now;
    set.failedAt = null;
    set.manualReviewAt = null;
    set.lastError = '';
    set.sendNextAttemptAt = null;
  }
  if (nextStatus === 'queued' && n8nEventRetryId) {
    set.n8nEventId = n8nEventRetryId;
    set.n8nEventCreatedAt = now;
    set.n8nDispatchStatus = 'pending';
    set.n8nDispatchAttempts = 0;
    set.n8nNextAttemptAt = now;
    set.n8nAcknowledgedAt = null;
    set.n8nDeadLetteredAt = null;
    set.n8nLastError = '';
  }
  if (nextStatus === 'processing') set.processingAt = now;
  if (nextStatus === 'sending') set.sendingAt = now;
  if (nextStatus === 'sent') set.sentAt = now;
  if (nextStatus === 'delivered') set.deliveredAt = now;
  if (nextStatus === 'manual_review') {
    set.manualReviewAt = now;
    set.lastError = String(errorMessage || 'provider_outcome_unknown').slice(0, 2000);
    set.sendNextAttemptAt = null;
  }
  if (nextStatus === 'sent' || nextStatus === 'delivered') set.lastError = '';
  if (nextStatus === 'failed') {
    set.failedAt = now;
    set.lastError = String(errorMessage).trim().slice(0, 2000);
    set.sendNextAttemptAt = nextAttemptAt;
  }
  if (providerMessageId !== undefined) set.providerMessageId = String(providerMessageId).slice(0, 256);

  const update = { $set: set, ...(nextStatus === 'sending' ? { $inc: { attemptCount: 1 } } : {}) };
  if (operatorAction) {
    update.$push = {
      operatorHistory: {
        action: operatorAction.action,
        actor: operatorAction.actorId || null,
        occurredAt: now,
        note: String(operatorAction.note || '').trim().slice(0, 500),
        providerMessageId:
          providerMessageId === undefined ? '' : String(providerMessageId).slice(0, 256),
      },
    };
  }

  const updated = await OutboundMessage.findOneAndUpdate(
    { _id: outbound._id, gym: gymId, status: outbound.status },
    update,
    { returnDocument: 'after', runValidators: true }
  );
  if (!updated) throw conflict('Outbound message status changed; reload before retrying');

  const followUp = await FollowUp.findOneAndUpdate(
    { _id: outbound.followUp, gym: gymId, status: outbound.status },
    {
      $set: {
        status: nextStatus,
        ...(set.sendingAt ? { sendingAt: set.sendingAt } : {}),
        ...(set.processingAt ? { processingAt: set.processingAt } : {}),
        ...(set.sentAt ? { sentAt: set.sentAt } : {}),
        ...(set.deliveredAt ? { deliveredAt: set.deliveredAt } : {}),
        ...(set.failedAt ? { failedAt: set.failedAt, lastError: set.lastError } : {}),
        ...(set.manualReviewAt ? { manualReviewAt: set.manualReviewAt, lastError: set.lastError } : {}),
        ...(nextStatus === 'queued' ? { queuedAt: set.queuedAt, failedAt: null, lastError: '' } : {}),
        ...(nextStatus === 'sent' || nextStatus === 'delivered' ? { lastError: '' } : {}),
      },
    },
    { returnDocument: 'after', runValidators: true }
  );
  if (!followUp) throw conflict('Outbound message changed but its follow-up status could not be synchronized');

  if (nextStatus === 'sent' || nextStatus === 'delivered') {
    await ensureChatwootSyncJob(updated, now);
  }

  return updated;
}

export async function ensureChatwootSyncJob(outbound, now = new Date()) {
  if (!['sent', 'delivered'].includes(outbound.status)) return null;
  const job = await ChatwootSyncJob.findOneAndUpdate(
    { outbound: outbound._id },
    {
      $setOnInsert: {
        gym: outbound.gym,
        member: outbound.member,
        outbound: outbound._id,
        idempotencyKey: outbound.idempotencyKey,
        status: 'queued',
        nextAttemptAt: now,
      },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  );
  if (
    !job ||
    job.gym.toString() !== outbound.gym.toString() ||
    job.member.toString() !== outbound.member.toString()
  ) {
    throw conflict('Chatwoot sync job does not match the outbound tenant');
  }
  return job;
}
