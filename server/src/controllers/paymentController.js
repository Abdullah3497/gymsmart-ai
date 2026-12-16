import { Gym, Member, Payment } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { escapeRegex } from '../middleware/validate.js';
import { logActivity } from '../services/activity.js';
import {
  recordMembershipPayment,
  outstandingSummary,
} from '../services/paymentLedger.js';
import { endOfMonth, startOfMonth } from '../utils/dates.js';

export const listPayments = asyncHandler(async (req, res) => {
  const { status, q, page = 1, limit = 12 } = req.query;
  const filter = { gym: req.gymId };
  if (status && status !== 'all') filter.status = status;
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
  const skip = (Number(page) - 1) * Number(limit);
  const [items, total] = await Promise.all([
    Payment.find(filter)
      .populate('member', 'fullName memberCode')
      .populate('plan', 'name')
      .populate('membership', 'pricePkr startDate endDate')
      .sort({ paidAt: -1 })
      .skip(skip)
      .limit(Number(limit)),
    Payment.countDocuments(filter),
  ]);
  res.json({ items, total, page: Number(page), pages: Math.ceil(total / Number(limit)) || 1 });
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
  });
});

export const outstanding = asyncHandler(async (req, res) => {
  res.json(await outstandingSummary(req.gymId));
});

export const monthlyReport = asyncHandler(async (req, res) => {
  const start = startOfMonth();
  const end = endOfMonth();
  const items = await Payment.find({
    gym: req.gymId,
    paidAt: { $gte: start, $lte: end },
  }).populate('member', 'fullName');
  const collected = items.reduce((s, p) => s + p.amountPaid, 0);
  const byMethod = items.reduce((acc, p) => {
    acc[p.method] = (acc[p.method] || 0) + p.amountPaid;
    return acc;
  }, {});
  res.json({ collected, byMethod, count: items.length, items });
});
