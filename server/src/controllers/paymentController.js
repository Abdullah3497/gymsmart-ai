import { Gym, Member, Payment } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { escapeRegex, parsePagination } from '../middleware/validate.js';
import { logActivity } from '../services/activity.js';
import {
  recordMembershipPayment,
  outstandingSummary,
  voidPayment,
} from '../services/paymentLedger.js';
import { notify } from '../services/notifications.js';
import { endOfMonth, startOfMonth } from '../utils/dates.js';

export const listPayments = asyncHandler(async (req, res) => {
  const { status, q } = req.query;
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 12 });
  const filter = { gym: req.gymId };
  if (status === 'voided') filter.voidedAt = { $ne: null };
  else if (status && status !== 'all') {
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
  res.json({ items, total, page, pages: Math.ceil(total / limit) || 1 });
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
  if (!result.duplicate) {
    await logActivity(req.gymId, req.user._id, 'Recorded payment', 'Payment', payment._id, {
      member: payment.member?.fullName,
      paid: payment.amountPaid,
    });
  }
  res.status(result.duplicate ? 200 : 201).json({
    ...payment.toObject(),
    balance: result.balance,
    duplicate: result.duplicate,
    membershipStatus: result.membershipStatus,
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
