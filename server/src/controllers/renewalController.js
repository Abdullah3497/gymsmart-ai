import mongoose from 'mongoose';
import { Gym, Member, Membership, Payment, FollowUp, OutboundMessage, RenewalRequest } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { generateText, isGeminiConfigured, geminiUnavailableMessage } from '../services/gemini.js';
import { logActivity } from '../services/activity.js';
import { createMembershipForMember, expiryBuckets, syncExpiredMemberships } from '../services/membershipService.js';
import { buildMembershipBalances, PAYMENT_METHODS } from '../services/paymentLedger.js';
import { gymDateKey, startOfGymDay } from '../utils/dates.js';
import { runDailyJobsForGym } from '../services/dailyJobs.js';
import { backgroundWorkersEnabled } from '../config/env.js';
import { notifyCustomer, renewalRequestMessage } from '../services/customerMessages.js';

// Tell the member the outcome of the renewal request they sent from the portal. Never throws.
async function notifyRenewalRequest({ req, request, member, approved, membership, plan }) {
  if (req.body?.notifyMember === false || !member) return null;
  const gym = await Gym.findById(req.gymId).select('name phone whatsappNumber address city openingHours').lean();
  const { subject, text } = renewalRequestMessage({ gym, member, approved, membership, plan, notes: request.reviewNotes });
  return notifyCustomer({
    gymId: req.gymId,
    kind: approved ? 'renewal_request_approved' : 'renewal_request_rejected',
    memberId: member._id,
    email: member.email,
    phone: member.phone,
    subject,
    text,
    userId: req.user._id,
    dedupeKey: `renewal_request:${request._id}`,
  });
}
import { approveFollowUp as approveFollowUpRecord, rejectFollowUp as rejectFollowUpRecord, transitionOutboundMessage } from '../services/renewalDispatch.js';

export const renewalDashboard = asyncHandler(async (req, res) => {
  await syncExpiredMemberships(req.gymId);
  const b = expiryBuckets(req.gymId);
  const populate = ['currentPlan'];
  const [expiringToday, expiring3, expiring7, expired, rawFollowUps, renewalRequests] = await Promise.all([
    Member.find(b.expiringToday).populate(populate).sort({ membershipExpiryDate: 1 }),
    Member.find(b.expiring3).populate(populate).sort({ membershipExpiryDate: 1 }),
    Member.find(b.expiring7).populate(populate).sort({ membershipExpiryDate: 1 }),
    Member.find(b.expired).populate(populate).sort({ membershipExpiryDate: -1 }).limit(50),
    FollowUp.find({ gym: req.gymId }).sort({ createdAt: -1 }).limit(60).populate('member', 'fullName memberCode phone membershipStatus'),
    RenewalRequest.find({ gym: req.gymId })
      .populate('member', 'fullName memberCode phone membershipStatus')
      .populate('plan', 'name durationDays pricePkr')
      .sort({ createdAt: -1 })
      .limit(30),
  ]);
  const followUps = rawFollowUps.filter((f) => f.member && f.member.membershipStatus !== 'archived').slice(0, 40);
  res.json({
    counts: {
      expiringToday: expiringToday.length,
      expiring3: expiring3.length,
      expiring7: expiring7.length,
      expired: await Member.countDocuments(b.expired),
      pendingRequests: renewalRequests.filter((r) => r.status === 'pending').length,
    },
    expiringToday,
    expiring3,
    expiring7,
    expired,
    followUps,
    renewalRequests,
    geminiConfigured: isGeminiConfigured(),
    // false on a hosted copy: approved messages wait here and the gym's local server sends them.
    messagingOnThisServer: backgroundWorkersEnabled(),
  });
});

export const generateReminder = asyncHandler(async (req, res) => {
  const { memberId, language = 'en', type = 'renewal' } = req.body;
  if (!['en', 'roman_urdu'].includes(language)) {
    throw new AppError('Language must be en or roman_urdu', 400);
  }
  if (!['renewal', 'payment'].includes(type)) {
    throw new AppError('Reminder type must be renewal or payment', 400);
  }
  const member = await Member.findOne({
    _id: memberId,
    gym: req.gymId,
    membershipStatus: { $ne: 'archived' },
  }).populate('currentPlan', 'name pricePkr');
  if (!member) throw new AppError('Member not found', 404);
  if (!isGeminiConfigured()) {
    throw new AppError(geminiUnavailableMessage(), 503);
  }

  const membership = member.currentMembership
    ? await Membership.findOne({
        _id: member.currentMembership,
        gym: req.gymId,
        member: member._id,
      }).populate('plan', 'name')
    : null;
  if (member.currentMembership && !membership) {
    throw new AppError('Current membership record was not found', 409);
  }

  const firstName = member.fullName.split(' ')[0];
  const expiryDate = membership?.endDate || member.membershipExpiryDate;
  const expiry = expiryDate ? gymDateKey(expiryDate) : 'unknown';
  const planName = membership?.plan?.name || member.currentPlan?.name || 'membership';
  const price = membership?.pricePkr ?? member.currentPlan?.pricePkr ?? '';

  const langHint =
    language === 'roman_urdu'
      ? 'Write in Roman Urdu (Urdu written in English letters). Keep it warm and professional.'
      : 'Write in clear, professional English.';

  let prompt;
  if (type === 'payment') {
    const payments = membership
      ? await Payment.find({ gym: req.gymId, membership: membership._id }).select('membership amountPaid voidedAt')
      : [];
    const [balance] = membership ? buildMembershipBalances([membership], payments) : [];
    const remaining = balance?.remainingBalance ?? price;
    if (!remaining || remaining <= 0) {
      throw new AppError('This member has no outstanding balance on their current membership', 400);
    }
    prompt = `You draft gym payment reminder messages for a small gym in Pakistan.
${langHint}
Do not invent extra facts. Use only this information:
- First name: ${firstName}
- Plan: ${planName}
- Remaining balance PKR: ${remaining}
- Due/Plan fee PKR: ${price}

Write a polite, short WhatsApp-ready payment reminder (max 80 words) asking them to clear the remaining balance at reception or via transfer. No emoji overload. Sign off as the gym team. Return only the message text.`;
  } else {
    prompt = `You draft gym membership renewal reminders for a small gym in Pakistan.
${langHint}
Do not invent extra facts. Use only this information:
- First name: ${firstName}
- Plan: ${planName}
- Expiry date: ${expiry}
- Price PKR: ${price}

Write a short WhatsApp-ready reminder (max 80 words) inviting them to renew. No emojis overload. Sign off as the gym team. Return only the message text.`;
  }

  const message = await generateText(prompt);
  const followUp = await FollowUp.create({
    gym: req.gymId,
    member: member._id,
    membership: membership?._id || null,
    type,
    language,
    generatedMessage: message.trim(),
    editedMessage: message.trim(),
    status: 'draft',
  });
  await logActivity(req.gymId, req.user._id, `Generated ${type} reminder`, 'FollowUp', followUp._id);
  res.status(201).json(await followUp.populate('member', 'fullName memberCode phone'));
});

export const updateFollowUp = asyncHandler(async (req, res) => {
  const followUp = await FollowUp.findOne({ _id: req.params.id, gym: req.gymId });
  if (!followUp) throw new AppError('Follow-up not found', 404);
  const { editedMessage, status, outcome } = req.body;
  if (status === 'approved') {
    return approveFollowUp(req, res);
  }
  if (status === 'rejected') {
    return rejectFollowUp(req, res);
  }
  if (status) {
    if (status !== 'sent') throw new AppError('Use the approval or rejection action to change follow-up status', 400);
    if (followUp.status !== 'queued') {
      throw new AppError('Only queued messages can be marked as manually sent', 409);
    }
    const outbound = await OutboundMessage.findOne({ gym: req.gymId, followUp: followUp._id });
    if (!outbound) throw new AppError('Outbound message not found', 404);
    const sent = await transitionOutboundMessage({
      outboundId: outbound._id,
      gymId: req.gymId,
      nextStatus: 'sent',
    });
    followUp.status = 'sent';
    followUp.sentAt = sent.sentAt;
  } else if (editedMessage !== undefined) {
    if (followUp.status !== 'draft') {
      throw new AppError('Only draft messages can be edited', 409);
    }
    followUp.editedMessage = String(editedMessage);
  }
  if (outcome) followUp.outcome = outcome;
  await followUp.save();
  res.json(await followUp.populate('member', 'fullName memberCode phone'));
});

export const approveFollowUp = asyncHandler(async (req, res) => {
  const result = await approveFollowUpRecord({
    followUpId: req.params.id,
    gymId: req.gymId,
    approverId: req.user._id,
    editedMessage: req.body?.editedMessage,
  });
  await logActivity(req.gymId, req.user._id, 'Approved renewal message', 'FollowUp', result.followUp._id);
  const followUp = await result.followUp.populate('member', 'fullName memberCode phone');
  res.json({ ...followUp.toObject(), outbound: result.outbound });
});

export const rejectFollowUp = asyncHandler(async (req, res) => {
  const followUp = await rejectFollowUpRecord({
    followUpId: req.params.id,
    gymId: req.gymId,
    rejectedBy: req.user._id,
  });
  await logActivity(req.gymId, req.user._id, 'Rejected renewal message', 'FollowUp', followUp._id);
  res.json(await followUp.populate('member', 'fullName memberCode phone'));
});

// The member's preferred start date, if it does not overlap their open memberships.
async function preferredStartIfFree(gymId, memberId, preferred) {
  if (!preferred) return undefined;
  const overlap = await Membership.exists({
    gym: gymId,
    member: memberId,
    status: { $in: ['active', 'scheduled', 'pending_payment'] },
    endDate: { $gt: preferred },
  });
  return overlap ? undefined : preferred;
}

/**
 * Cancel an approved reminder that never reached WhatsApp (still queued or failed before sending).
 * Anything that may have been sent is refused; the record and its history are kept.
 */
export const cancelOutboxMessage = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Outbound message not found', 404);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
  if (reason.length < 3) throw new AppError('A reason is required to cancel a reminder', 400);
  const outbound = await OutboundMessage.findOneAndUpdate(
    {
      _id: req.params.id,
      gym: req.gymId,
      status: { $in: ['queued', 'failed'] },
      sendingAt: null,
      providerMessageId: '',
    },
    {
      $set: { status: 'cancelled', n8nNextAttemptAt: null, sendNextAttemptAt: null },
      $push: { operatorHistory: { action: 'cancelled', actor: req.user._id, occurredAt: new Date(), note: reason } },
    },
    { returnDocument: 'after' }
  );
  if (!outbound) {
    const exists = await OutboundMessage.exists({ _id: req.params.id, gym: req.gymId });
    throw new AppError(
      exists ? 'Only reminders that never reached WhatsApp (queued or failed) can be cancelled' : 'Outbound message not found',
      exists ? 409 : 404
    );
  }
  await FollowUp.updateOne({ _id: outbound.followUp, gym: req.gymId }, { $set: { status: 'cancelled' } });
  await logActivity(req.gymId, req.user._id, 'Cancelled unsent reminder', 'OutboundMessage', outbound._id, { reason });
  res.json(outbound);
});

/** Run today's expiry check and reminder drafting now (normally automatic once a day). */
export const runExpiryCheck = asyncHandler(async (req, res) => {
  const result = await runDailyJobsForGym(req.gymId);
  await logActivity(req.gymId, req.user._id, 'Ran expiry check', 'Gym', req.gymId, result);
  res.json(result);
});

export const approveRenewalRequest = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Renewal request not found', 404);
  // Atomically claim the request: of two simultaneous approvals only one gets past this point.
  const request = await RenewalRequest.findOneAndUpdate(
    { _id: req.params.id, gym: req.gymId, status: 'pending' },
    { $set: { status: 'processing' } },
    { returnDocument: 'after' }
  );
  if (!request) {
    const existing = await RenewalRequest.findOne({ _id: req.params.id, gym: req.gymId }).select('status');
    if (!existing) throw new AppError('Renewal request not found', 404);
    throw new AppError(`Renewal request is already ${existing.status}`, 409);
  }
  const release = () =>
    RenewalRequest.updateOne({ _id: request._id, gym: req.gymId, status: 'processing' }, { $set: { status: 'pending' } });

  let result;
  let member;
  try {
    member = await Member.findOne({ _id: request.member, gym: req.gymId });
    if (!member || member.membershipStatus === 'archived') {
      throw new AppError('Member is archived or not found', 409);
    }

    const gym = await Gym.findById(req.gymId).select('paymentMethods');
    const allowedMethods = gym?.paymentMethods?.length ? gym.paymentMethods : PAYMENT_METHODS;
    const body = req.body || {};
    const chosenMethod = body.method || request.paymentMethod || 'cash';
    // The member's preferred date is used only when it does not cut into the current membership.
    const today = startOfGymDay();
    const preferred = request.preferredStartDate && request.preferredStartDate > today ? request.preferredStartDate : undefined;

    result = await createMembershipForMember({
      gymId: req.gymId,
      member,
      planId: request.plan,
      startDate: body.startDate || (await preferredStartIfFree(req.gymId, member._id, preferred)),
      amountPaid: Number(body.amountPaid) || 0,
      method: chosenMethod,
      allowedMethods,
      actor: req.user,
      complimentary: body.complimentary === true,
      complimentaryReason: body.complimentaryReason,
      discountPkr: body.discountPkr,
      discountReason: body.discountReason,
      activateOnCredit: body.activateOnCredit === true,
      creditReason: body.creditReason,
    });
  } catch (error) {
    await release();
    throw error;
  }
  const reviewNotes = req.body?.reviewNotes || '';

  request.status = 'approved';
  request.reviewedBy = req.user._id;
  request.reviewedAt = new Date();
  request.reviewNotes = String(reviewNotes || '').trim().slice(0, 500);
  request.resultingMembership = result.membership._id;
  await request.save();

  await logActivity(req.gymId, req.user._id, 'Approved member renewal request', 'RenewalRequest', request._id, {
    member: member.fullName,
  });
  const notification = await notifyRenewalRequest({ req, request, member, approved: true, membership: result.membership, plan: result.plan });

  const populated = await RenewalRequest.findById(request._id)
    .populate('member', 'fullName memberCode phone')
    .populate('plan', 'name durationDays pricePkr');
  res.json({ request: populated, membership: result.membership, payment: result.payment, notification });
});

export const rejectRenewalRequest = asyncHandler(async (req, res) => {
  const request = await RenewalRequest.findOne({ _id: req.params.id, gym: req.gymId });
  if (!request) throw new AppError('Renewal request not found', 404);
  if (request.status !== 'pending') {
    throw new AppError(`Renewal request is already ${request.status}`, 409);
  }

  request.status = 'rejected';
  request.reviewedBy = req.user._id;
  request.reviewedAt = new Date();
  request.reviewNotes = String(req.body?.reviewNotes || '').trim().slice(0, 500);
  await request.save();

  await logActivity(req.gymId, req.user._id, 'Rejected member renewal request', 'RenewalRequest', request._id);
  const member = await Member.findOne({ _id: request.member, gym: req.gymId }).select('fullName phone email').lean();
  await notifyRenewalRequest({ req, request, member, approved: false });
  const populated = await RenewalRequest.findById(request._id)
    .populate('member', 'fullName memberCode phone')
    .populate('plan', 'name durationDays pricePkr');
  res.json(populated);
});
