import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { Member, Membership, Payment } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { startOfGymDay } from '../utils/dates.js';
import { nextReceiptNo, refreshMemberMemberships } from './membershipService.js';

export const PAYMENT_METHODS = ['cash', 'bank_transfer', 'jazzcash', 'easypaisa'];

export function normalizePaymentMethod(method) {
  return String(method || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

export function isAllowedPaymentMethod(method, allowedMethods = PAYMENT_METHODS) {
  const normalized = normalizePaymentMethod(method);
  const pool = Array.isArray(allowedMethods) && allowedMethods.length ? allowedMethods : PAYMENT_METHODS;
  return pool.includes(normalized);
}

export function toMinorUnits(value, { allowZero = false } = {}) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || (!allowZero && amount === 0)) {
    throw new AppError('Payment amount must be a positive finite number', 400);
  }
  const minorUnits = Math.round((amount + Number.EPSILON) * 100);
  if (!allowZero && minorUnits === 0) {
    throw new AppError('Payment amount must be at least PKR 0.01', 400);
  }
  return minorUnits;
}

export function derivePaymentStatus(amountDue, amountPaid) {
  if (amountPaid <= 0) return 'pending';
  return amountPaid < amountDue ? 'partial' : 'paid';
}

export function validateInitialPayment(amountPaid, pricePkr, method, allowedMethods = PAYMENT_METHODS) {
  const paidMinor = toMinorUnits(amountPaid, { allowZero: true });
  const dueMinor = toMinorUnits(pricePkr, { allowZero: true });
  if (paidMinor > dueMinor) {
    throw new AppError('Initial payment cannot exceed the membership fee', 400);
  }
  if (paidMinor > 0 && !isAllowedPaymentMethod(method, allowedMethods)) {
    throw new AppError('Payment method is invalid', 400);
  }
  return paidMinor;
}

function balanceFor(membership, paidMinor) {
  const dueMinor = toMinorUnits(membership.pricePkr, { allowZero: true });
  const remainingMinor = Math.max(0, dueMinor - paidMinor);
  return {
    amountDue: dueMinor / 100,
    amountPaid: paidMinor / 100,
    remainingBalance: remainingMinor / 100,
    status: derivePaymentStatus(dueMinor, paidMinor),
  };
}

function parsePaidAt(value) {
  if (value === undefined || value === null || value === '') return new Date();
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    try {
      return startOfGymDay(value);
    } catch {
      throw new AppError('Payment date is invalid', 400);
    }
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new AppError('Payment date is invalid', 400);
  return date;
}

function requestMatches(payment, { membershipId, amountMinor, method, notes }) {
  return (
    payment.membership?.toString() === membershipId.toString() &&
    toMinorUnits(payment.amountPaid, { allowZero: true }) === amountMinor &&
    payment.method === method &&
    payment.notes === notes
  );
}

function validateIdempotencyKey(value) {
  if (value === undefined || value === null || value === '') return randomUUID();
  if (
    typeof value !== 'string' ||
    value.length > 128 ||
    !/^[A-Za-z0-9._:-]{8,128}$/.test(value)
  ) {
    throw new AppError('Payment idempotency key is invalid', 400);
  }
  return value;
}

function findExistingPayment(gymId, idempotencyKey) {
  return Payment.findOne({ gym: gymId, idempotencyKey });
}

async function getMembership({ gymId, membershipId, memberId, session }) {
  if (!mongoose.isValidObjectId(membershipId)) {
    throw new AppError('A valid membership is required', 400);
  }
  const query = Membership.findOne({ _id: membershipId, gym: gymId });
  if (session) query.session(session);
  const membership = await query;
  if (!membership || (memberId && membership.member.toString() !== memberId.toString())) {
    throw new AppError('Membership not found', 404);
  }
  const memberQuery = Member.findOne({ _id: membership.member, gym: gymId });
  if (session) memberQuery.session(session);
  const member = await memberQuery;
  if (!member) throw new AppError('Member not found', 404);
  return { membership, member };
}

async function initializePaymentLedger(membership, gymId, session) {
  if (membership.paymentLedgerInitialized) return membership;

  const aggregate = Payment.aggregate([
    { $match: { gym: gymId, membership: membership._id, voidedAt: null } },
    { $group: { _id: null, totalPaid: { $sum: '$amountPaid' } } },
  ]);
  if (session) aggregate.session(session);
  const [total] = await aggregate;
  const paidMinor = toMinorUnits(total?.totalPaid || 0, { allowZero: true });
  const updateQuery = Membership.updateOne(
    { _id: membership._id, gym: gymId, paymentLedgerInitialized: { $ne: true } },
    { $set: { paidTotalMinor: paidMinor, paymentLedgerInitialized: true } }
  );
  if (session) updateQuery.session(session);
  await updateQuery;

  const refreshedQuery = Membership.findOne({ _id: membership._id, gym: gymId });
  if (session) refreshedQuery.session(session);
  const refreshed = await refreshedQuery;
  if (!refreshed) throw new AppError('Membership not found', 404);
  return refreshed;
}

function paymentDocument({
  gymId,
  member,
  membership,
  amountMinor,
  method,
  paidAt,
  notes,
  idempotencyKey,
  paidTotalMinor,
  receiptNo,
  recordedBy,
}) {
  const balance = balanceFor(membership, paidTotalMinor);
  return {
    gym: gymId,
    member: member._id,
    membership: membership._id,
    plan: membership.plan,
    amountDue: balance.amountDue,
    amountPaid: amountMinor / 100,
    method,
    status: balance.status,
    paidAt,
    notes,
    idempotencyKey,
    receiptNo: receiptNo || '',
    recordedBy: recordedBy || null,
  };
}

async function updateMemberPaymentStatus(member, membership, gymId, status, session) {
  if (
    member.currentMembership &&
    membership?._id &&
    member.currentMembership.toString() !== membership._id.toString()
  ) {
    return;
  }
  const query = Member.updateOne(
    { _id: member._id, gym: gymId },
    { $set: { paymentStatus: status } }
  );
  if (session) query.session(session);
  const result = await query;
  if (!result.matchedCount) throw new AppError('Member not found', 404);
}

async function recordWithTransaction(input) {
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      const existing = await findExistingPayment(input.gymId, input.idempotencyKey).session(session);
      if (existing) {
        if (!requestMatches(existing, input)) {
          throw new AppError('Payment idempotency key was already used for a different payment', 409);
        }
        const { membership, member } = await getMembership({
          gymId: input.gymId,
          membershipId: input.membershipId,
          session,
        });
        const refreshed = await initializePaymentLedger(membership, input.gymId, session);
        const balance = balanceFor(refreshed, refreshed.paidTotalMinor);
        await updateMemberPaymentStatus(member, refreshed, input.gymId, balance.status, session);
        result = { payment: existing, balance, duplicate: true };
        return;
      }

      const { membership, member } = await getMembership({
        gymId: input.gymId,
        membershipId: input.membershipId,
        memberId: input.memberId,
        session,
      });
      const readyMembership = await initializePaymentLedger(membership, input.gymId, session);
      const dueMinor = toMinorUnits(readyMembership.pricePkr, { allowZero: true });
      const currentPaidMinor = readyMembership.paidTotalMinor || 0;
      if (input.amountMinor > dueMinor - currentPaidMinor) {
        throw new AppError('Payment exceeds the outstanding membership balance', 400);
      }

      const updatedMembership = await Membership.findOneAndUpdate(
        {
          _id: readyMembership._id,
          gym: input.gymId,
          member: member._id,
          paymentLedgerInitialized: true,
          paidTotalMinor: currentPaidMinor,
          $expr: {
            $lte: [
              { $add: [{ $ifNull: ['$paidTotalMinor', 0] }, input.amountMinor] },
              { $multiply: ['$pricePkr', 100] },
            ],
          },
        },
        { $inc: { paidTotalMinor: input.amountMinor } },
        { returnDocument: 'after', session, runValidators: true }
      );
      if (!updatedMembership) {
        throw new AppError('Membership balance changed; reload before recording another payment', 409);
      }

      const [payment] = await Payment.create(
        [
          paymentDocument({
            ...input,
            member,
            membership: updatedMembership,
            paidTotalMinor: updatedMembership.paidTotalMinor,
            receiptNo: await nextReceiptNo(input.gymId, session),
          }),
        ],
        { session }
      );
      const balance = balanceFor(updatedMembership, updatedMembership.paidTotalMinor);
      await updateMemberPaymentStatus(member, updatedMembership, input.gymId, balance.status, session);
      result = { payment, balance, duplicate: false };
    });
  } finally {
    await session.endSession();
  }
  return result;
}

async function recordWithoutTransaction(input) {
  const existing = await findExistingPayment(input.gymId, input.idempotencyKey);
  if (existing) {
    if (!requestMatches(existing, input)) {
      throw new AppError('Payment idempotency key was already used for a different payment', 409);
    }
    const { membership, member } = await getMembership({
      gymId: input.gymId,
      membershipId: input.membershipId,
    });
    const readyMembership = await initializePaymentLedger(membership, input.gymId);
    const balance = balanceFor(readyMembership, readyMembership.paidTotalMinor);
    await updateMemberPaymentStatus(member, readyMembership, input.gymId, balance.status);
    return { payment: existing, balance, duplicate: true };
  }

  const { membership, member } = await getMembership({
    gymId: input.gymId,
    membershipId: input.membershipId,
    memberId: input.memberId,
  });
  const readyMembership = await initializePaymentLedger(membership, input.gymId);
  const dueMinor = toMinorUnits(readyMembership.pricePkr, { allowZero: true });
  const currentPaidMinor = readyMembership.paidTotalMinor || 0;
  if (input.amountMinor > dueMinor - currentPaidMinor) {
    throw new AppError('Payment exceeds the outstanding membership balance', 400);
  }

  const claimed = await Membership.findOneAndUpdate(
    {
      _id: readyMembership._id,
      gym: input.gymId,
      member: member._id,
      paymentLedgerInitialized: true,
      paidTotalMinor: currentPaidMinor,
      $expr: {
        $lte: [
          { $add: [{ $ifNull: ['$paidTotalMinor', 0] }, input.amountMinor] },
          { $multiply: ['$pricePkr', 100] },
        ],
      },
    },
    { $inc: { paidTotalMinor: input.amountMinor } },
    { returnDocument: 'after', runValidators: true }
  );
  if (!claimed) {
    const duplicate = await findExistingPayment(input.gymId, input.idempotencyKey);
    if (duplicate) {
      if (!requestMatches(duplicate, input)) {
        throw new AppError('Payment idempotency key was already used for a different payment', 409);
      }
      const latest = await Membership.findOne({ _id: membership._id, gym: input.gymId });
      const balance = balanceFor(latest, latest.paidTotalMinor);
      await updateMemberPaymentStatus(member, latest, input.gymId, balance.status);
      return { payment: duplicate, balance, duplicate: true };
    }
    const latest = await Membership.findOne({ _id: membership._id, gym: input.gymId });
    if (
      latest &&
      input.amountMinor >
        toMinorUnits(latest.pricePkr, { allowZero: true }) - latest.paidTotalMinor
    ) {
      throw new AppError('Payment exceeds the outstanding membership balance', 400);
    }
    throw new AppError('Membership balance changed; reload before recording another payment', 409);
  }

  let payment;
  try {
    payment = await Payment.create(
      paymentDocument({
        ...input,
        member,
        membership: claimed,
        paidTotalMinor: claimed.paidTotalMinor,
        receiptNo: await nextReceiptNo(input.gymId),
      })
    );
  } catch (error) {
    const duplicate = await findExistingPayment(input.gymId, input.idempotencyKey);
    if (duplicate && requestMatches(duplicate, input)) {
      const latest = await Membership.findOne({ _id: membership._id, gym: input.gymId });
      if (!latest) throw new AppError('Membership not found', 404);
      const balance = balanceFor(latest, latest.paidTotalMinor);
      await updateMemberPaymentStatus(member, latest, input.gymId, balance.status);
      return { payment: duplicate, balance, duplicate: true };
    }
    await Membership.updateOne(
      { _id: claimed._id, gym: input.gymId, paidTotalMinor: { $gte: input.amountMinor } },
      { $inc: { paidTotalMinor: -input.amountMinor } }
    );
    throw error;
  }

  const balance = balanceFor(claimed, claimed.paidTotalMinor);
  await updateMemberPaymentStatus(member, claimed, input.gymId, balance.status);
  return { payment, balance, duplicate: false };
}

function transactionsUnsupported(error) {
  return (
    error?.code === 20 ||
    /Transaction numbers are only allowed on a replica set member or mongos/i.test(error?.message || '')
  );
}

export async function recordMembershipPayment({
  gymId,
  membershipId,
  memberId,
  amountPaid,
  method,
  paidAt,
  notes = '',
  idempotencyKey,
  allowedMethods = PAYMENT_METHODS,
  recordedBy = null,
}) {
  if (!membershipId && memberId) {
    if (!mongoose.isValidObjectId(memberId)) throw new AppError('Member not found', 404);
    const member = await Member.findOne({ _id: memberId, gym: gymId }).select('currentMembership');
    if (!member) throw new AppError('Member not found', 404);
    // Default to the oldest membership that still has a balance (an unpaid renewal first).
    const owing = await Membership.find({
      gym: gymId,
      member: member._id,
      status: { $ne: 'cancelled' },
      $expr: { $lt: [{ $ifNull: ['$paidTotalMinor', 0] }, { $multiply: ['$pricePkr', 100] }] },
    }).sort({ status: -1, startDate: 1 });
    const pending = owing.find((m) => m.status === 'pending_payment');
    membershipId = (pending || owing[0])?._id || member.currentMembership;
  }
  if (!membershipId) throw new AppError('A membership is required to record a payment', 409);
  const normalizedMethod = normalizePaymentMethod(method);
  if (!isAllowedPaymentMethod(normalizedMethod, allowedMethods)) {
    throw new AppError('Payment method is invalid', 400);
  }
  if (typeof notes !== 'string' || notes.length > 500) {
    throw new AppError('Payment notes must be 500 characters or fewer', 400);
  }

  const input = {
    gymId,
    membershipId,
    memberId,
    amountMinor: toMinorUnits(amountPaid),
    method: normalizedMethod,
    paidAt: parsePaidAt(paidAt),
    notes: notes.trim(),
    idempotencyKey: validateIdempotencyKey(idempotencyKey),
    recordedBy,
  };

  const result = await recordPaymentInput(input);
  // Payment may satisfy the activation policy (e.g. an unpaid renewal becomes active/scheduled).
  const refreshed = await refreshMemberMemberships(gymId, result.payment.member);
  const membership = refreshed?.memberships.find(
    (m) => m._id.toString() === result.payment.membership?.toString()
  );
  return { ...result, membershipStatus: membership?.status || null };
}

async function recordPaymentInput(input) {
  const { gymId } = input;
  try {
    return await recordWithTransaction(input);
  } catch (error) {
    if (!transactionsUnsupported(error)) {
      if (error.code === 11000) {
        const existing = await findExistingPayment(gymId, input.idempotencyKey);
        if (existing && requestMatches(existing, input)) {
          const { membership, member } = await getMembership({
            gymId,
            membershipId: input.membershipId,
          });
          const readyMembership = await initializePaymentLedger(membership, gymId);
          const balance = balanceFor(readyMembership, readyMembership.paidTotalMinor);
          await updateMemberPaymentStatus(member, readyMembership, gymId, balance.status);
          return {
            payment: existing,
            balance,
            duplicate: true,
          };
        }
      }
      throw error;
    }
  }
  return recordWithoutTransaction(input);
}

export function buildMembershipBalances(memberships, payments) {
  const paidByMembership = new Map();
  for (const payment of payments) {
    if (!payment.membership || payment.voidedAt) continue;
    const key = payment.membership._id?.toString() || payment.membership.toString();
    paidByMembership.set(
      key,
      (paidByMembership.get(key) || 0) + toMinorUnits(payment.amountPaid, { allowZero: true })
    );
  }
  return memberships.map((membership) => ({
    membership,
    membershipId: membership._id,
    ...balanceFor(membership, paidByMembership.get(membership._id.toString()) || 0),
    ...(membership.complimentary ? { status: 'paid' } : {}),
  }));
}

export async function getOutstandingMembershipBalances(gymId) {
  const memberships = await Membership.find({
    gym: gymId,
    status: { $ne: 'cancelled' },
    complimentary: { $ne: true },
  })
    .populate('member', 'fullName memberCode')
    .populate('plan', 'name')
    .sort({ endDate: -1 });
  if (!memberships.length) return [];

  const ids = memberships.map((membership) => membership._id);
  const groups = await Payment.aggregate([
    { $match: { gym: gymId, membership: { $in: ids }, voidedAt: null } },
    { $group: { _id: '$membership', totalPaid: { $sum: '$amountPaid' } } },
  ]);
  const paidByMembership = new Map(
    groups.map((group) => [
      group._id.toString(),
      toMinorUnits(group.totalPaid, { allowZero: true }),
    ])
  );
  return memberships
    .map((membership) => ({
      membershipId: membership._id,
      membershipStatus: membership.status,
      member: membership.member,
      plan: membership.plan,
      amountDue: toMinorUnits(membership.pricePkr, { allowZero: true }) / 100,
      amountPaid: (paidByMembership.get(membership._id.toString()) || 0) / 100,
      remainingBalance:
        Math.max(
          0,
          toMinorUnits(membership.pricePkr, { allowZero: true }) -
            (paidByMembership.get(membership._id.toString()) || 0)
        ) / 100,
      status: derivePaymentStatus(
        toMinorUnits(membership.pricePkr, { allowZero: true }),
        paidByMembership.get(membership._id.toString()) || 0
      ),
    }))
    .filter((balance) => balance.remainingBalance > 0);
}

export async function outstandingSummary(gymId) {
  const items = await getOutstandingMembershipBalances(gymId);
  return {
    items,
    total: items.reduce((sum, item) => sum + item.remainingBalance, 0),
    count: items.length,
  };
}

/**
 * Void (entry error) or refund (money returned) a payment. The original record is kept, marked,
 * and excluded from balances and collections; the membership balance and status are recomputed.
 */
export async function voidPayment({ gymId, paymentId, type, reason, refundMethod, actor }) {
  if (!['void', 'refund'].includes(type)) throw new AppError('Invalid payment action', 400);
  if (!mongoose.isValidObjectId(paymentId)) throw new AppError('Payment not found', 404);
  const why = typeof reason === 'string' ? reason.trim().slice(0, 300) : '';
  if (why.length < 3) throw new AppError(`A reason is required to ${type} a payment`, 400);
  const method = type === 'refund' ? normalizePaymentMethod(refundMethod || 'cash') : '';
  if (type === 'refund' && !isAllowedPaymentMethod(method)) throw new AppError('Refund method is invalid', 400);

  const payment = await Payment.findOneAndUpdate(
    { _id: paymentId, gym: gymId, voidedAt: null },
    {
      $set: {
        voidedAt: new Date(),
        voidType: type,
        voidReason: why,
        voidedBy: actor?._id || null,
        refundMethod: method,
      },
    },
    { returnDocument: 'after' }
  );
  if (!payment) {
    const exists = await Payment.exists({ _id: paymentId, gym: gymId });
    throw new AppError(exists ? 'This payment was already voided or refunded' : 'Payment not found', exists ? 409 : 404);
  }
  if (payment.membership) {
    const amountMinor = toMinorUnits(payment.amountPaid, { allowZero: true });
    const membership = await Membership.findOne({ _id: payment.membership, gym: gymId });
    if (membership?.paymentLedgerInitialized) {
      const updated = await Membership.updateOne(
        { _id: membership._id, gym: gymId, paidTotalMinor: { $gte: amountMinor } },
        { $inc: { paidTotalMinor: -amountMinor } }
      );
      if (!updated.modifiedCount) {
        // Ledger out of step: rebuild it from the valid payments.
        await Membership.updateOne({ _id: membership._id, gym: gymId }, { $set: { paymentLedgerInitialized: false } });
        await initializePaymentLedger(await Membership.findById(membership._id), gymId);
      }
    }
    await refreshMemberMemberships(gymId, payment.member);
  }
  return payment;
}
