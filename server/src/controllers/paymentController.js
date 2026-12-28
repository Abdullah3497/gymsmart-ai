import { Gym, Member, Membership, Payment } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { escapeRegex, parsePagination } from '../middleware/validate.js';
import { logActivity } from '../services/activity.js';
import {
  buildMembershipBalances,
  getOutstandingMembershipBalances,
  recordMembershipPayment,
  outstandingSummary,
  voidPayment,
} from '../services/paymentLedger.js';
import { notify } from '../services/notifications.js';
import { notifyCustomer, paymentReceiptMessage } from '../services/customerMessages.js';
import { endOfMonth, startOfMonth } from '../utils/dates.js';

const CURRENT_STATUSES = ['paid', 'partial'];

// Current balance status (paid / partial / pending) of each given membership, from its non-voided
// payments: the same rule the member pages use. A payment's stored `status` is a snapshot taken when
// it was recorded, so an early part payment would otherwise read "partial" forever.
async function currentStatusByMembership(gymId, membershipFilter = {}) {
  const memberships = await Membership.find({ gym: gymId, ...membershipFilter }).select('pricePkr complimentary');
  if (!memberships.length) return new Map();
  const payments = await Payment.find({
    gym: gymId,
    voidedAt: null,
    membership: { $in: memberships.map((m) => m._id) },
  }).select('membership amountPaid voidedAt');
  return new Map(
    buildMembershipBalances(memberships, payments).map((b) => [b.membershipId.toString(), b.status])
  );
}

export const listPayments = asyncHandler(async (req, res) => {
  const { status, q } = req.query;
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 12 });
  if (status === 'pending') {
    // Nothing has been paid yet, so there is no payment record: list the memberships awaiting their
    // first payment instead (rows have kind 'unpaid' and the membershipId to record a payment against).
    const search = q ? new RegExp(escapeRegex(q), 'i') : null;
    const unpaid = (await getOutstandingMembershipBalances(req.gymId)).filter(
      (b) =>
        b.status === 'pending' &&
        b.member &&
        (!search || search.test(b.member.fullName || '') || search.test(b.member.memberCode || ''))
    );
    const items = unpaid.slice(skip, skip + limit).map((b) => ({
      _id: b.membershipId,
      kind: 'unpaid',
      membershipId: b.membershipId,
      membershipStatus: b.membershipStatus,
      member: b.member,
      plan: b.plan,
      amountDue: b.amountDue,
      amountPaid: 0,
      remainingBalance: b.remainingBalance,
      status: 'pending',
      currentStatus: 'pending',
      paidAt: null,
    }));
    return res.json({ items, total: unpaid.length, page, pages: Math.ceil(unpaid.length / limit) || 1 });
  }
  const filter = { gym: req.gymId };
  if (status === 'voided') filter.voidedAt = { $ne: null };
  else if (CURRENT_STATUSES.includes(status)) {
    // Filter by the membership's status today: once a member pays the rest, their earlier part
    // payment leaves the "partial" tab automatically.
    const current = await currentStatusByMembership(req.gymId);
    const ids = [...current].filter(([, s]) => s === status).map(([id]) => id);
    filter.voidedAt = null;
    filter.$or = [{ membership: { $in: ids } }, { membership: null, status }];
  } else if (status && status !== 'all') {
    filter.status = status;
    filter.voidedAt = null;
  }
  if (q) {
    const safeQ = escapeRegex(q);
    const members = await Member.find({
      gym: req.gymId,
      $or: [
        { fullName: { $regex: safeQ, $options: 'i' } },
        { memberCode: { $regex: safeQ, $options: 'i' } },
      ],
    }).select('_id');
    filter.member = { $in: members.map((m) => m._id) };
  }
  const [items, total] = await Promise.all([
    Payment.find(filter)
      .populate('member', 'fullName memberCode')
      .populate('plan', 'name')
      .populate('membership', 'pricePkr startDate endDate paidTotalMinor complimentary discountPkr')
      .populate('recordedBy', 'name')
      .sort({ paidAt: -1 })
      .skip(skip)
      .limit(limit),
    Payment.countDocuments(filter),
  ]);
  const membershipIds = [...new Set(items.map((p) => p.membership?._id?.toString()).filter(Boolean))];
  const current = membershipIds.length
    ? await currentStatusByMembership(req.gymId, { _id: { $in: membershipIds } })
    : new Map();
  const rows = items.map((p) => ({
    ...p.toObject(),
    // What the membership's balance is now; `status` keeps what it was when this payment was taken.
    currentStatus: current.get(p.membership?._id?.toString()) || p.status,
  }));
  res.json({ items: rows, total, page, pages: Math.ceil(total / limit) || 1 });
});

export const createPayment = asyncHandler(async (req, res) => {
  const { memberId, membershipId, amountPaid, method, paidAt, notes, idempotencyKey } = req.body;
  if ((!memberId && !membershipId) || amountPaid === undefined || !method) {
    throw new AppError('Membership, payment amount, and payment method are required', 400);
  }
  const gym = await Gym.findById(req.gymId).select('paymentMethods');
  const result = await recordMembershipPayment({
    gymId: req.gymId,
    memberId,
    membershipId,
    amountPaid,
    method,
    paidAt,
    notes,
    idempotencyKey,
    allowedMethods: gym?.paymentMethods?.length ? gym.paymentMethods : undefined,
    recordedBy: req.user._id,
  });
  const payment = await result.payment.populate([
    { path: 'member', select: 'fullName memberCode' },
    { path: 'plan', select: 'name' },
    { path: 'membership', select: 'pricePkr startDate endDate' },
  ]);
  let receipt = null;
  if (!result.duplicate) {
    await logActivity(req.gymId, req.user._id, 'Recorded payment', 'Payment', payment._id, {
      member: payment.member?.fullName,
      paid: payment.amountPaid,
    });
    // Send the member their receipt (staff can untick "notify the member").
    if (req.body.notifyMember !== false) {
      const [gymInfo, member] = await Promise.all([
        Gym.findById(req.gymId).select('name').lean(),
        Member.findOne({ _id: payment.member?._id || payment.member, gym: req.gymId }).select('fullName phone email').lean(),
      ]);
      if (member) {
        const { subject, text } = paymentReceiptMessage({ gym: gymInfo, member, payment, plan: payment.plan, balance: result.balance });
        receipt = await notifyCustomer({
          gymId: req.gymId,
          kind: 'payment_receipt',
          memberId: member._id,
          email: member.email,
          phone: member.phone,
          subject,
          text,
          userId: req.user._id,
          dedupeKey: `payment_receipt:${payment._id}`,
        });
      }
    }
  }
  res.status(result.duplicate ? 200 : 201).json({
    ...payment.toObject(),
    balance: result.balance,
    duplicate: result.duplicate,
    membershipStatus: result.membershipStatus,
    receipt,
  });
});

function voidHandler(type) {
  return asyncHandler(async (req, res) => {
    const payment = await voidPayment({
      gymId: req.gymId,
      paymentId: req.params.id,
      type,
      reason: req.body?.reason,
      refundMethod: req.body?.refundMethod,
      actor: req.user,
    });
    const populated = await payment.populate([
      { path: 'member', select: 'fullName memberCode' },
      { path: 'plan', select: 'name' },
    ]);
    const label = type === 'refund' ? 'Refunded payment' : 'Voided payment';
    await logActivity(req.gymId, req.user._id, label, 'Payment', payment._id, {
      member: populated.member?.fullName,
      amount: payment.amountPaid,
      receiptNo: payment.receiptNo || undefined,
      reason: payment.voidReason,
    });
    notify({
      gymId: req.gymId,
      type: 'payment',
      permission: 'payments',
      title: `${label}: PKR ${payment.amountPaid.toLocaleString('en-PK')}`,
      body: `${populated.member?.fullName || 'Member'}${payment.receiptNo ? ` · ${payment.receiptNo}` : ''} · ${payment.voidReason}`,
      link: '/app/payments',
    });
    res.json(populated);
  });
}

export const voidPaymentRecord = voidHandler('void');
export const refundPaymentRecord = voidHandler('refund');

export const outstanding = asyncHandler(async (req, res) => {
  res.json(await outstandingSummary(req.gymId));
});

export const monthlyReport = asyncHandler(async (req, res) => {
  const start = startOfMonth();
  const end = endOfMonth();
  const items = await Payment.find({
    gym: req.gymId,
    voidedAt: null,
    paidAt: { $gte: start, $lte: end },
  }).populate('member', 'fullName');
  const collected = items.reduce((s, p) => s + p.amountPaid, 0);
  const byMethod = items.reduce((acc, p) => {
    acc[p.method] = (acc[p.method] || 0) + p.amountPaid;
    return acc;
  }, {});
  res.json({ collected, byMethod, count: items.length, items });
});
