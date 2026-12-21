import mongoose from 'mongoose';
import {
  Attendance,
  Expense,
  EXPENSE_CATEGORIES,
  Member,
  Notification,
  Payment,
  PosSale,
} from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logActivity } from '../services/activity.js';
import { outstandingSummary, PAYMENT_METHODS, normalizePaymentMethod } from '../services/paymentLedger.js';
import { visibleNotificationFilter } from '../services/notifications.js';
import { addGymDays, endOfGymDay, gymDateKey, startOfGymDay } from '../utils/dates.js';

const METHOD_GROUP = { cash: 'cash', bank_transfer: 'bank', jazzcash: 'digital', easypaisa: 'digital' };

/** Report period from ?from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive, Pakistan days); default this month. */
function parseRange(query) {
  const today = startOfGymDay();
  let from;
  let to;
  try {
    from = query.from ? startOfGymDay(String(query.from)) : startOfGymDay(`${gymDateKey(today).slice(0, 8)}01`);
    to = query.to ? startOfGymDay(String(query.to)) : today;
  } catch {
    throw new AppError('Report dates must be YYYY-MM-DD', 400);
  }
  if (to < from) throw new AppError('The report end date must be on or after its start date', 400);
  if ((to - from) / 86400000 > 400) throw new AppError('Reports can cover at most 400 days', 400);
  return { from, to, end: endOfGymDay(to) };
}

const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

export async function financeSummary(gymId, { from, to, end }) {
  const [payments, refunds, sales, expenses, outstanding] = await Promise.all([
    Payment.find({ gym: gymId, voidedAt: null, paidAt: { $gte: from, $lte: end } }).select('amountPaid method paidAt').lean(),
    Payment.find({ gym: gymId, voidType: 'refund', voidedAt: { $gte: from, $lte: end } }).select('amountPaid refundMethod voidedAt').lean(),
    PosSale.find({ gym: gymId, soldAt: { $gte: from, $lte: end } }).select('totalPkr paymentMethod soldAt').lean(),
    Expense.find({ gym: gymId, voidedAt: null, spentAt: { $gte: from, $lte: end } }).select('amountPkr category spentAt').lean(),
    outstandingSummary(gymId),
  ]);

  const days = new Map();
  for (let d = from; d <= to; d = addGymDays(d, 1)) {
    days.set(gymDateKey(d), { date: gymDateKey(d), membership: 0, pos: 0, expenses: 0 });
  }
  const byMethod = Object.fromEntries(PAYMENT_METHODS.map((m) => [m, { membership: 0, pos: 0 }]));
  const byGroup = { cash: 0, bank: 0, digital: 0, other: 0 };
  const add = (method, kind, amount) => {
    const key = normalizePaymentMethod(method);
    byMethod[key] = byMethod[key] || { membership: 0, pos: 0 };
    byMethod[key][kind] += amount;
    byGroup[METHOD_GROUP[key] || 'other'] += amount;
  };

  let membership = 0;
  for (const p of payments) {
    membership += p.amountPaid;
    add(p.method, 'membership', p.amountPaid);
    const day = days.get(gymDateKey(p.paidAt));
    if (day) day.membership += p.amountPaid;
  }
  let pos = 0;
  for (const s of sales) {
    pos += s.totalPkr;
    add(s.paymentMethod, 'pos', s.totalPkr);
    const day = days.get(gymDateKey(s.soldAt));
    if (day) day.pos += s.totalPkr;
  }
  const byCategory = Object.fromEntries(EXPENSE_CATEGORIES.map((c) => [c, 0]));
  let expenseTotal = 0;
  for (const e of expenses) {
    expenseTotal += e.amountPkr;
    byCategory[e.category] += e.amountPkr;
    const day = days.get(gymDateKey(e.spentAt));
    if (day) day.expenses += e.amountPkr;
  }
  const refundTotal = refunds.reduce((sum, r) => sum + r.amountPaid, 0);
  const revenue = membership + pos;
  return {
    from: gymDateKey(from),
    to: gymDateKey(to),
    membership: { collected: round(membership), count: payments.length },
    pos: { revenue: round(pos), count: sales.length },
    revenue: round(revenue),
    refunds: { total: round(refundTotal), count: refunds.length },
    expenses: { total: round(expenseTotal), count: expenses.length, byCategory },
    net: round(revenue - expenseTotal),
    byMethod,
    byGroup: Object.fromEntries(Object.entries(byGroup).map(([k, v]) => [k, round(v)])),
    daily: [...days.values()].map((d) => ({ ...d, membership: round(d.membership), pos: round(d.pos), expenses: round(d.expenses) })),
    outstanding: { total: round(outstanding.total), count: outstanding.count },
    notes: [
      'Membership collections exclude voided and refunded payments (by payment date).',
      'Refunds are listed by the date they were refunded.',
    ],
  };
}

export const finance = asyncHandler(async (req, res) => {
  res.json(await financeSummary(req.gymId, parseRange(req.query)));
});

// ---- CSV exports -----------------------------------------------------------------------------

function csvCell(value) {
  if (value === null || value === undefined) return '';
  let text = value instanceof Date ? gymDateKey(value) : String(value);
  // Neutralise spreadsheet formulas (CSV injection).
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function sendCsv(res, filename, header, rows) {
  const body = [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(`\uFEFF${body}\r\n`);
}

export const exportMembers = asyncHandler(async (req, res) => {
  const members = await Member.find({ gym: req.gymId }).populate('currentPlan', 'name').sort({ memberCode: 1 }).lean();
  sendCsv(
    res,
    `members-${gymDateKey()}.csv`,
    ['Member code', 'Name', 'Phone', 'Email', 'Status', 'Payment status', 'Plan', 'Start', 'Expiry', 'Joined'],
    members.map((m) => [
      m.memberCode, m.fullName, m.phone, m.email, m.membershipStatus, m.paymentStatus,
      m.currentPlan?.name || '', m.membershipStartDate, m.membershipExpiryDate, m.joiningDate,
    ])
  );
});

export const exportPayments = asyncHandler(async (req, res) => {
  const { from, end } = parseRange(req.query);
  const payments = await Payment.find({ gym: req.gymId, paidAt: { $gte: from, $lte: end } })
    .populate('member', 'fullName memberCode')
    .populate('plan', 'name')
    .sort({ paidAt: 1 })
    .lean();
  sendCsv(
    res,
    `payments-${gymDateKey(from)}-to-${gymDateKey(end)}.csv`,
    ['Receipt', 'Date', 'Member code', 'Member', 'Plan', 'Amount PKR', 'Method', 'Fee PKR', 'State', 'Void/refund reason', 'Notes'],
    payments.map((p) => [
      p.receiptNo || String(p._id).slice(-8).toUpperCase(), p.paidAt, p.member?.memberCode, p.member?.fullName,
      p.plan?.name || '', p.amountPaid, p.method, p.amountDue, p.voidType || 'valid', p.voidReason, p.notes,
    ])
  );
});

export const exportAttendance = asyncHandler(async (req, res) => {
  const { from, to } = parseRange(req.query);
  const keys = [];
  for (let d = from; d <= to; d = addGymDays(d, 1)) keys.push(gymDateKey(d));
  const rows = await Attendance.find({ gym: req.gymId, dateKey: { $in: keys } })
    .populate('member', 'fullName memberCode')
    .sort({ checkInAt: 1 })
    .lean();
  const time = (d) => (d ? new Date(d).toLocaleTimeString('en-PK', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit' }) : '');
  sendCsv(
    res,
    `attendance-${keys[0]}-to-${keys.at(-1)}.csv`,
    ['Date', 'Member code', 'Member', 'Check-in', 'Check-out', 'Override', 'Override reason'],
    rows.map((a) => [a.dateKey, a.member?.memberCode, a.member?.fullName, time(a.checkInAt), time(a.checkOutAt), a.override ? 'yes' : '', a.overrideReason])
  );
});

export const exportFinance = asyncHandler(async (req, res) => {
  const summary = await financeSummary(req.gymId, parseRange(req.query));
  sendCsv(
    res,
    `finance-${summary.from}-to-${summary.to}.csv`,
    ['Date', 'Membership PKR', 'POS PKR', 'Revenue PKR', 'Expenses PKR', 'Net PKR'],
    [
      ...summary.daily.map((d) => [d.date, d.membership, d.pos, round(d.membership + d.pos), d.expenses, round(d.membership + d.pos - d.expenses)]),
      ['TOTAL', summary.membership.collected, summary.pos.revenue, summary.revenue, summary.expenses.total, summary.net],
    ]
  );
});

// ---- Expenses --------------------------------------------------------------------------------

export const listExpenses = asyncHandler(async (req, res) => {
  const { from, end } = parseRange(req.query);
  const items = await Expense.find({ gym: req.gymId, spentAt: { $gte: from, $lte: end } })
    .populate('recordedBy', 'name')
    .sort({ spentAt: -1, createdAt: -1 })
    .limit(500);
  const valid = items.filter((e) => !e.voidedAt);
  res.json({
    items,
    total: round(valid.reduce((sum, e) => sum + e.amountPkr, 0)),
    categories: EXPENSE_CATEGORIES,
  });
});

export const createExpense = asyncHandler(async (req, res) => {
  const { category, amountPkr, spentAt, description = '', method = 'cash' } = req.body || {};
  if (!EXPENSE_CATEGORIES.includes(category)) throw new AppError('Choose a valid expense category', 400);
  const amount = Number(amountPkr);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) throw new AppError('Expense amount must be a positive number', 400);
  if (typeof description !== 'string' || description.length > 300) throw new AppError('Description must be up to 300 characters', 400);
  let date;
  try {
    date = startOfGymDay(spentAt || new Date());
  } catch {
    throw new AppError('Expense date is invalid', 400);
  }
  if (date > startOfGymDay()) throw new AppError('Expense date cannot be in the future', 400);
  const expense = await Expense.create({
    gym: req.gymId,
    category,
    amountPkr: round(amount),
    spentAt: date,
    description: description.trim(),
    method: normalizePaymentMethod(method) || 'cash',
    recordedBy: req.user._id,
  });
  await logActivity(req.gymId, req.user._id, 'Recorded expense', 'Expense', expense._id, { category, amount: expense.amountPkr });
  res.status(201).json(expense);
});

export const voidExpense = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Expense not found', 404);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
  if (reason.length < 3) throw new AppError('A reason is required to void an expense', 400);
  const expense = await Expense.findOneAndUpdate(
    { _id: req.params.id, gym: req.gymId, voidedAt: null },
    { $set: { voidedAt: new Date(), voidReason: reason, voidedBy: req.user._id } },
    { returnDocument: 'after' }
  );
  if (!expense) throw new AppError('Expense not found or already voided', 404);
  await logActivity(req.gymId, req.user._id, 'Voided expense', 'Expense', expense._id, { amount: expense.amountPkr, reason });
  res.json(expense);
});

// ---- Notifications ---------------------------------------------------------------------------

export const listNotifications = asyncHandler(async (req, res) => {
  const filter = visibleNotificationFilter(req.user, req.gymId);
  const [items, unread] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).limit(30).lean(),
    Notification.countDocuments({ ...filter, readBy: { $ne: req.user._id } }),
  ]);
  res.json({
    unread,
    items: items.map(({ readBy, ...n }) => ({ ...n, read: readBy.some((id) => id.toString() === req.user._id.toString()) })),
  });
});

export const readNotification = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Notification not found', 404);
  const result = await Notification.updateOne(
    { _id: req.params.id, ...visibleNotificationFilter(req.user, req.gymId) },
    { $addToSet: { readBy: req.user._id } }
  );
  if (!result.matchedCount) throw new AppError('Notification not found', 404);
  res.json({ ok: true });
});

export const readAllNotifications = asyncHandler(async (req, res) => {
  await Notification.updateMany(visibleNotificationFilter(req.user, req.gymId), { $addToSet: { readBy: req.user._id } });
  res.json({ ok: true });
});
