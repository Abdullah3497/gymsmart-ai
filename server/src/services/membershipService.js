import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { FollowUp, Gym, Member, Membership, MembershipPlan, Payment } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { addGymDays, startOfGymDay } from '../utils/dates.js';
import { derivePaymentStatus, toMinorUnits, validateInitialPayment } from './paymentLedger.js';

export { derivePaymentStatus } from './paymentLedger.js';

export async function nextMemberCode(gym) {
  // Atomic increment: concurrent member creation must never reuse a sequence number.
  const updated = await Gym.findOneAndUpdate(
    { _id: gym._id },
    { $inc: { memberSeq: 1 } },
    { returnDocument: 'after', projection: { memberSeq: 1 } }
  );
  if (!updated) throw new AppError('Gym not found', 404);
  gym.memberSeq = updated.memberSeq;
  return `GS-${String(updated.memberSeq).padStart(4, '0')}`;
}

// ---------------------------------------------------------------------------------------------
// Membership lifecycle
//
//   pending_payment  issued, but the gym's activation policy is not met (nothing paid, or a partial
//                    payment when partial activation is off). Never treated as paid.
//   scheduled        activation policy met, start date in the future (e.g. an early renewal).
//   active           activation policy met and today is within [startDate, endDate].
//   expired          endDate has passed.
//   cancelled        withdrawn by staff (only possible while nothing valid has been paid on it).
//
// Dates are Pakistan gym days. endDate is the last day of access (inclusive), extended by freezes.
// ---------------------------------------------------------------------------------------------

export const OPEN_MEMBERSHIP_STATUSES = ['active', 'scheduled', 'pending_payment'];

function minor(value) {
  return Math.round((Number(value) || 0) * 100);
}

export function activationSatisfied(membership, gym) {
  if (membership.complimentary || membership.activatedOnCredit) return true;
  const dueMinor = minor(membership.pricePkr);
  const paidMinor = membership.paidTotalMinor || 0;
  if (dueMinor === 0 || paidMinor >= dueMinor) return true;
  return paidMinor > 0 && gym?.allowPartialActivation !== false;
}

export function membershipStatusFor(membership, gym, today = startOfGymDay()) {
  if (membership.status === 'cancelled') return 'cancelled';
  if (membership.endDate < today) return 'expired';
  if (!activationSatisfied(membership, gym)) return 'pending_payment';
  if (membership.startDate > today) return 'scheduled';
  return 'active';
}

export function membershipPaymentStatus(membership) {
  if (membership.complimentary) return 'paid';
  return derivePaymentStatus(minor(membership.pricePkr), membership.paidTotalMinor || 0);
}

/** Today's freeze on this membership, if any. */
export function activeFreeze(membership, today = startOfGymDay()) {
  return (membership.freezes || []).find(
    (freeze) => !freeze.cancelledAt && freeze.startDate <= today && freeze.endDate >= today
  );
}

/**
 * Recompute the status of every membership of one member and the member's summary fields
 * (current membership, status, dates, payment status). Idempotent; safe to call any time.
 */
export async function refreshMemberMemberships(gymId, memberId, { today = startOfGymDay() } = {}) {
  const [gym, member, memberships] = await Promise.all([
    Gym.findById(gymId).select('allowPartialActivation'),
    Member.findOne({ _id: memberId, gym: gymId }),
    Membership.find({ gym: gymId, member: memberId }).sort({ startDate: 1, createdAt: 1 }),
  ]);
  if (!member) return null;

  let newlyExpired = 0;
  for (const membership of memberships) {
    const next = membershipStatusFor(membership, gym, today);
    if (next === membership.status) continue;
    const set = { status: next };
    if ((next === 'active' || next === 'scheduled') && !membership.activatedAt) set.activatedAt = new Date();
    const result = await Membership.updateOne(
      { _id: membership._id, gym: gymId, status: membership.status },
      { $set: set }
    );
    if (result.modifiedCount) {
      if (next === 'expired' && membership.status === 'active') newlyExpired += 1;
      Object.assign(membership, set);
    }
  }

  const live = memberships.filter((m) => m.status !== 'cancelled');
  const active = live.filter((m) => m.status === 'active').at(-1);
  const scheduled = live.filter((m) => m.status === 'scheduled');
  const pending = live.filter((m) => m.status === 'pending_payment').at(-1);
  const latestExpired = live
    .filter((m) => m.status === 'expired')
    .sort((a, b) => a.endDate - b.endDate)
    .at(-1);
  const current = active || pending || scheduled[0] || latestExpired || null;

  if (current) {
    let status = 'expired';
    if (active) status = 'active';
    else if (pending) status = 'pending_payment';
    else if (scheduled.length) status = 'scheduled';
    // With an early renewal already scheduled, access runs until the end of the last one.
    const chainEnd = [active, ...scheduled]
      .filter(Boolean)
      .reduce((max, m) => (!max || m.endDate > max ? m.endDate : max), null);
    member.currentMembership = current._id;
    member.currentPlan = current.plan;
    member.membershipStartDate = current.startDate;
    member.membershipExpiryDate = active ? chainEnd : current.endDate;
    member.paymentStatus = membershipPaymentStatus(current);
    if (member.membershipStatus !== 'archived') member.membershipStatus = status;
  } else if (member.membershipStatus !== 'archived' && member.membershipStatus !== 'expired') {
    // No membership record (e.g. legacy data): keep the known dates, but never report it active.
    member.membershipStatus = 'expired';
  }
  if (member.isModified()) await member.save();
  return { member, memberships, newlyExpired };
}

/** Move memberships through their lifecycle for one gym (expiry, scheduled starts). */
export async function syncExpiredMemberships(gymId) {
  const today = startOfGymDay();
  const [dueMemberships, staleMembers] = await Promise.all([
    Membership.find({
      gym: gymId,
      $or: [
        { status: { $in: ['active', 'pending_payment', 'scheduled'] }, endDate: { $lt: today } },
        { status: 'scheduled', startDate: { $lte: today } },
      ],
    }).select('member'),
    Member.find({
      gym: gymId,
      membershipStatus: { $in: ['active', 'scheduled'] },
      membershipExpiryDate: { $lt: today },
    }).select('_id'),
  ]);
  const memberIds = new Set([
    ...dueMemberships.map((m) => m.member.toString()),
    ...staleMembers.map((m) => m._id.toString()),
  ]);
  let newlyExpired = 0;
  for (const memberId of memberIds) {
    const result = await refreshMemberMemberships(gymId, memberId, { today });
    newlyExpired += result?.newlyExpired || 0;
  }
  return newlyExpired;
}

export async function nextReceiptNo(gymId, session) {
  const query = Gym.findOneAndUpdate(
    { _id: gymId },
    { $inc: { receiptSeq: 1 } },
    { returnDocument: 'after', projection: { receiptSeq: 1 } }
  );
  if (session) query.session(session);
  const gym = await query;
  if (!gym) throw new AppError('Gym not found', 404);
  return `RCP-${String(gym.receiptSeq).padStart(6, '0')}`;
}

function cleanReason(value) {
  return typeof value === 'string' ? value.trim().slice(0, 300) : '';
}

/**
 * Validate the commercial terms of a new membership. Complimentary memberships, discounts and
 * activation on credit need the gym owner and a recorded reason.
 */
export async function resolveMembershipTerms({
  gymId,
  planId,
  actor,
  amountPaid = 0,
  method = 'cash',
  allowedMethods,
  complimentary = false,
  complimentaryReason,
  discountPkr = 0,
  discountReason,
  activateOnCredit = false,
  creditReason,
}) {
  if (!planId || !mongoose.isValidObjectId(planId)) throw new AppError('A valid membership plan is required', 400);
  const plan = await MembershipPlan.findOne({ _id: planId, gym: gymId, isActive: true });
  if (!plan) throw new AppError('Active membership plan not found', 404);

  const isComplimentary = complimentary === true;
  const onCredit = activateOnCredit === true;
  const discount = discountPkr === undefined || discountPkr === null || discountPkr === '' ? 0 : Number(discountPkr);
  if (!Number.isFinite(discount) || discount < 0) throw new AppError('Discount must be a positive amount', 400);
  if (discount > plan.pricePkr) throw new AppError('Discount cannot exceed the plan price', 400);
  const special = isComplimentary || onCredit || discount > 0;
  if (special && actor?.role !== 'owner') {
    throw new AppError('Only the gym owner can authorise complimentary, discounted or credit memberships', 403);
  }
  const reasons = {
    complimentaryReason: isComplimentary ? cleanReason(complimentaryReason) : '',
    discountReason: discount > 0 ? cleanReason(discountReason) : '',
    creditReason: onCredit ? cleanReason(creditReason) : '',
  };
  if (isComplimentary && reasons.complimentaryReason.length < 3) {
    throw new AppError('A reason is required for a complimentary membership', 400);
  }
  if (discount > 0 && reasons.discountReason.length < 3) throw new AppError('A reason is required for a discount', 400);
  if (onCredit && reasons.creditReason.length < 3) {
    throw new AppError('A reason is required to activate a membership on credit', 400);
  }

  const netPrice = isComplimentary ? 0 : Math.round((plan.pricePkr - discount) * 100) / 100;
  const paidMinor = validateInitialPayment(isComplimentary ? 0 : amountPaid, netPrice, method, allowedMethods);
  if (isComplimentary && Number(amountPaid) > 0) {
    throw new AppError('A complimentary membership cannot take a payment', 400);
  }
  return {
    plan,
    netPrice,
    paidMinor,
    terms: {
      listPricePkr: plan.pricePkr,
      discountPkr: isComplimentary ? 0 : discount,
      complimentary: isComplimentary,
      activatedOnCredit: onCredit,
      authorizedBy: special ? actor._id : null,
      ...reasons,
    },
  };
}

async function openMembershipsOf(gymId, memberId) {
  return Membership.find({
    gym: gymId,
    member: memberId,
    status: { $in: OPEN_MEMBERSHIP_STATUSES },
  }).sort({ endDate: 1 });
}

export async function createMembershipForMember({
  gymId,
  member,
  planId,
  startDate,
  amountPaid = 0,
  method = 'cash',
  paidAt = new Date(),
  allowedMethods,
  actor = null,
  ...special
}) {
  const { plan, netPrice, paidMinor, terms } = await resolveMembershipTerms({
    gymId,
    planId,
    actor,
    amountPaid,
    method,
    allowedMethods,
    ...special,
  });
  const today = startOfGymDay();
  const open = await openMembershipsOf(gymId, member._id);
  const unpaid = open.find((m) => m.status === 'pending_payment');
  if (unpaid) {
    throw new AppError(
      'This member already has a membership awaiting payment. Record its payment or cancel it before renewing again.',
      409
    );
  }

  let start;
  const lastOpen = open.filter((m) => m.endDate >= today).sort((a, b) => a.endDate - b.endDate).at(-1);
  if (startDate) {
    try {
      start = startOfGymDay(startDate);
    } catch {
      throw new AppError('Start date is invalid', 400);
    }
    const overlapping = open.find((m) => m.endDate > start && m.startDate < addGymDays(start, plan.durationDays));
    if (overlapping) {
      const ends = overlapping.endDate.toLocaleDateString('en-PK', { timeZone: 'Asia/Karachi', day: 'numeric', month: 'short', year: 'numeric' });
      throw new AppError(
        `This start date overlaps the current membership, which runs until ${ends}. Leave the start date empty to continue from its end date.`,
        409
      );
    }
  } else {
    // Renewing early keeps the remaining days: the new period continues from the current end date.
    start = lastOpen && lastOpen.endDate > today ? startOfGymDay(lastOpen.endDate) : today;
  }
  const end = addGymDays(start, plan.durationDays);

  const membership = await Membership.create({
    gym: gymId,
    member: member._id,
    plan: plan._id,
    startDate: start,
    endDate: end,
    pricePkr: netPrice,
    paidTotalMinor: 0,
    paymentLedgerInitialized: false,
    status: 'pending_payment',
    ...terms,
  });

  const payment =
    paidMinor > 0
      ? await Payment.create({
          gym: gymId,
          member: member._id,
          membership: membership._id,
          plan: plan._id,
          amountDue: netPrice,
          amountPaid: paidMinor / 100,
          method,
          status: derivePaymentStatus(toMinorUnits(netPrice, { allowZero: true }), paidMinor),
          paidAt,
          idempotencyKey: randomUUID(),
          receiptNo: await nextReceiptNo(gymId),
          recordedBy: actor?._id || null,
        })
      : null;
  await Membership.updateOne(
    { _id: membership._id, gym: gymId },
    { $set: { paidTotalMinor: paidMinor, paymentLedgerInitialized: true } }
  );

  const refreshed = await refreshMemberMemberships(gymId, member._id, { today });
  const saved = refreshed.memberships.find((m) => m._id.toString() === membership._id.toString()) || membership;
  if (refreshed.member) Object.assign(member, refreshed.member.toObject());

  // A paid/authorised renewal answers open renewal reminders: record their outcome as renewed.
  if (saved.status === 'active' || saved.status === 'scheduled') {
    await FollowUp.updateMany(
      { gym: gymId, member: member._id, outcome: 'pending', status: { $ne: 'rejected' } },
      { $set: { outcome: 'renewed' } }
    );
  }

  return { membership: saved, payment, plan };
}

/** Withdraw a membership that has no valid payment on it (e.g. an unpaid renewal). */
export async function cancelMembership({ gymId, membershipId, actor, reason }) {
  if (!mongoose.isValidObjectId(membershipId)) throw new AppError('Membership not found', 404);
  const why = cleanReason(reason);
  if (why.length < 3) throw new AppError('A reason is required to cancel a membership', 400);
  const membership = await Membership.findOne({ _id: membershipId, gym: gymId });
  if (!membership) throw new AppError('Membership not found', 404);
  if (!['pending_payment', 'scheduled'].includes(membership.status)) {
    throw new AppError('Only memberships that have not started or are awaiting payment can be cancelled', 409);
  }
  const validPayments = await Payment.countDocuments({ gym: gymId, membership: membership._id, voidedAt: null });
  if (validPayments) {
    throw new AppError('This membership has payments. Void or refund them first; payments are never deleted.', 409);
  }
  const updated = await Membership.findOneAndUpdate(
    { _id: membership._id, gym: gymId, status: membership.status },
    { $set: { status: 'cancelled', cancelledAt: new Date(), cancelledBy: actor?._id || null, cancelReason: why } },
    { returnDocument: 'after' }
  );
  if (!updated) throw new AppError('Membership changed; reload and try again', 409);
  await refreshMemberMemberships(gymId, membership.member);
  return updated;
}

/** Freeze the member's active membership for a period, extending it (and later ones) by those days. */
export async function freezeMembership({ gymId, memberId, startDate, endDate, reason, actor }) {
  const why = cleanReason(reason);
  if (why.length < 3) throw new AppError('A reason is required to freeze a membership', 400);
  let start;
  let end;
  try {
    start = startOfGymDay(startDate || new Date());
    end = startOfGymDay(endDate);
  } catch {
    throw new AppError('Freeze start and end dates are required', 400);
  }
  const today = startOfGymDay();
  if (start < today) throw new AppError('A freeze cannot start in the past', 400);
  if (end < start) throw new AppError('Freeze end date must be on or after its start date', 400);
  const days = Math.round((end - start) / 86400000) + 1;
  if (days > 180) throw new AppError('A freeze can be at most 180 days', 400);

  await refreshMemberMemberships(gymId, memberId);
  const membership = await Membership.findOne({
    gym: gymId,
    member: memberId,
    status: 'active',
    startDate: { $lte: start },
    endDate: { $gte: start },
  });
  if (!membership) throw new AppError('The member has no active membership on the freeze start date', 409);
  const overlaps = (membership.freezes || []).some(
    (f) => !f.cancelledAt && f.startDate <= end && f.endDate >= start
  );
  if (overlaps) throw new AppError('This freeze overlaps an existing freeze', 409);

  const freeze = { startDate: start, endDate: end, days, reason: why, createdBy: actor?._id || null };
  const updated = await Membership.findOneAndUpdate(
    { _id: membership._id, gym: gymId, endDate: membership.endDate },
    { $push: { freezes: freeze }, $set: { endDate: addGymDays(membership.endDate, days) } },
    { returnDocument: 'after' }
  );
  if (!updated) throw new AppError('Membership changed; reload and try again', 409);
  await shiftLaterMemberships(gymId, memberId, membership, days);
  await refreshMemberMemberships(gymId, memberId);
  return updated;
}

async function shiftLaterMemberships(gymId, memberId, membership, days) {
  const later = await Membership.find({
    gym: gymId,
    member: memberId,
    _id: { $ne: membership._id },
    status: { $in: ['scheduled', 'pending_payment'] },
    startDate: { $gt: membership.startDate },
  });
  for (const m of later) {
    await Membership.updateOne(
      { _id: m._id, gym: gymId },
      { $set: { startDate: addGymDays(m.startDate, days), endDate: addGymDays(m.endDate, days) } }
    );
  }
}

/** End a freeze early (from today) or cancel one that has not started; access days are given back. */
export async function endFreeze({ gymId, memberId, membershipId, freezeId }) {
  const membership = await Membership.findOne({ _id: membershipId, gym: gymId, member: memberId });
  const freeze = membership?.freezes?.id(freezeId);
  if (!freeze || freeze.cancelledAt || freeze.endedEarlyAt) throw new AppError('Freeze not found', 404);
  const today = startOfGymDay();
  if (freeze.endDate < today) throw new AppError('This freeze has already finished', 409);
  let returnedDays;
  if (freeze.startDate > today) {
    freeze.cancelledAt = new Date();
    returnedDays = freeze.days;
  } else {
    // Frozen until yesterday; the member can train again from today.
    const newEnd = addGymDays(today, -1);
    const usedDays = Math.max(0, Math.round((newEnd - freeze.startDate) / 86400000) + 1);
    returnedDays = freeze.days - usedDays;
    if (usedDays === 0) freeze.cancelledAt = new Date();
    else {
      freeze.endDate = newEnd;
      freeze.days = usedDays;
      freeze.endedEarlyAt = new Date();
    }
  }
  membership.endDate = addGymDays(membership.endDate, -returnedDays);
  await membership.save();
  if (returnedDays > 0) await shiftLaterMemberships(gymId, memberId, membership, -returnedDays);
  await refreshMemberMemberships(gymId, memberId);
  return membership;
}

/**
 * Whether the member may check in today, and why not. Partial balances are allowed (with a
 * warning) when the membership is active under the gym's policy.
 */
export async function checkInEligibility(gymId, member) {
  await refreshMemberMemberships(gymId, member._id);
  const today = startOfGymDay();
  const memberships = await Membership.find({ gym: gymId, member: member._id, status: { $ne: 'cancelled' } });
  const active = memberships.find((m) => m.status === 'active');
  if (member.membershipStatus === 'archived') return { allowed: false, status: 'archived', message: 'This member is archived.' };
  if (active) {
    const freeze = activeFreeze(active, today);
    if (freeze) {
      return { allowed: false, status: 'frozen', message: 'This membership is frozen today.', membership: active };
    }
    const warnings = [];
    if (membershipPaymentStatus(active) !== 'paid') warnings.push('This member has an outstanding balance.');
    return { allowed: true, status: 'active', warnings, membership: active };
  }
  if (memberships.some((m) => m.status === 'pending_payment')) {
    return { allowed: false, status: 'pending_payment', message: 'The membership is awaiting payment.' };
  }
  if (memberships.some((m) => m.status === 'scheduled')) {
    return { allowed: false, status: 'scheduled', message: 'The membership has not started yet.' };
  }
  if (memberships.length) return { allowed: false, status: 'expired', message: 'The membership has expired.' };
  return { allowed: false, status: 'none', message: 'This member has no membership.' };
}

export function expiryBuckets(gymId, now = new Date()) {
  const today = startOfGymDay(now);
  const tomorrow = addGymDays(today, 1);
  const in4 = addGymDays(today, 4);
  const in8 = addGymDays(today, 8);

  return {
    today,
    expiringToday: {
      gym: gymId,
      membershipStatus: { $ne: 'archived' },
      membershipExpiryDate: { $gte: today, $lt: tomorrow },
    },
    expiring3: {
      gym: gymId,
      membershipStatus: { $ne: 'archived' },
      membershipExpiryDate: { $gte: tomorrow, $lt: in4 },
    },
    expiring7: {
      gym: gymId,
      membershipStatus: { $ne: 'archived' },
      membershipExpiryDate: { $gte: in4, $lt: in8 },
    },
    expired: {
      gym: gymId,
      membershipStatus: 'expired',
      membershipExpiryDate: { $lt: today },
    },
  };
}
