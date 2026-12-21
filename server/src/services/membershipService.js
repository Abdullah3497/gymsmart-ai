import { randomUUID } from 'node:crypto';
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

export async function syncExpiredMemberships(gymId) {
  const today = startOfGymDay();
  const expired = await Membership.find({
    gym: gymId,
    status: { $in: ['active', 'expired'] },
    endDate: { $lt: today },
  });

  let newlyExpired = 0;
  for (const membership of expired) {
    if (membership.status === 'active') {
      const result = await Membership.updateOne(
        { _id: membership._id, gym: gymId, status: 'active' },
        { $set: { status: 'expired' } }
      );
      newlyExpired += result.modifiedCount;
    }
    await Member.updateOne(
      {
        _id: membership.member,
        gym: gymId,
        currentMembership: membership._id,
        membershipStatus: { $ne: 'archived' },
      },
      {
        $set: {
          membershipStatus: 'expired',
          membershipStartDate: membership.startDate,
          membershipExpiryDate: membership.endDate,
          currentPlan: membership.plan,
        },
      }
    );
  }

  const staleMembers = await Member.find({
    gym: gymId,
    membershipStatus: 'active',
    membershipExpiryDate: { $lt: today },
  }).select('_id currentMembership membershipExpiryDate membershipStartDate currentPlan');

  if (staleMembers.length) {
    const membershipIds = staleMembers
      .map((member) => member.currentMembership)
      .filter(Boolean);
    const currentMemberships = await Membership.find({
      gym: gymId,
      _id: { $in: membershipIds },
    }).select('member startDate endDate plan status');
    const membershipsById = new Map(
      currentMemberships.map((membership) => [membership._id.toString(), membership])
    );

    for (const member of staleMembers) {
      const currentMembership = member.currentMembership
        ? membershipsById.get(member.currentMembership.toString())
        : null;
      const isCurrentMembership =
        currentMembership && currentMembership.member.toString() === member._id.toString();
      const hasActiveMembership =
        isCurrentMembership &&
        currentMembership.status === 'active' &&
        currentMembership.endDate >= today;

      await Member.updateOne(
        {
          _id: member._id,
          gym: gymId,
          currentMembership: member.currentMembership,
          membershipStatus: 'active',
        },
        {
          $set: hasActiveMembership
            ? {
                membershipStatus: 'active',
                membershipStartDate: currentMembership.startDate,
                membershipExpiryDate: currentMembership.endDate,
                currentPlan: currentMembership.plan,
              }
            : { membershipStatus: 'expired' },
        }
      );
    }
  }

  return newlyExpired;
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
}) {
  const plan = await MembershipPlan.findOne({ _id: planId, gym: gymId, isActive: true });
  if (!plan) throw new AppError('Active membership plan not found', 404);

  const paidMinor = validateInitialPayment(amountPaid, plan.pricePkr, method, allowedMethods);
  const dueMinor = toMinorUnits(plan.pricePkr, { allowZero: true });
  const initialPaid = paidMinor / 100;
  const start = startOfGymDay(startDate || new Date());
  const end = addGymDays(start, plan.durationDays);

  await Membership.updateMany(
    { gym: gymId, member: member._id, status: 'active' },
    { status: 'expired' }
  );

  const membership = await Membership.create({
    gym: gymId,
    member: member._id,
    plan: plan._id,
    startDate: start,
    endDate: end,
    pricePkr: plan.pricePkr,
    paidTotalMinor: 0,
    paymentLedgerInitialized: false,
    status: end < startOfGymDay() ? 'expired' : 'active',
  });

  const paymentStatus = derivePaymentStatus(dueMinor, paidMinor);
  const payment =
    initialPaid > 0
      ? await Payment.create({
          gym: gymId,
          member: member._id,
          membership: membership._id,
          plan: plan._id,
          amountDue: plan.pricePkr,
          amountPaid: initialPaid,
          method,
          status: paymentStatus,
          paidAt,
          idempotencyKey: randomUUID(),
        })
      : null;
  await Membership.updateOne(
    { _id: membership._id, gym: gymId },
    { $set: { paidTotalMinor: paidMinor, paymentLedgerInitialized: true } }
  );

  member.currentPlan = plan._id;
  member.currentMembership = membership._id;
  member.membershipStartDate = start;
  member.membershipExpiryDate = end;
  member.membershipStatus = membership.status === 'active' ? 'active' : 'expired';
  member.paymentStatus = paymentStatus;
  await member.save();

  // A current membership answers any open renewal reminders: record their outcome as renewed.
  // Rejected drafts and reminders that already have an outcome are left as they are.
  if (membership.status === 'active') {
    await FollowUp.updateMany(
      { gym: gymId, member: member._id, outcome: 'pending', status: { $ne: 'rejected' } },
      { $set: { outcome: 'renewed' } }
    );
  }

  return { membership, payment, plan };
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
