import { AIConversation } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { generateText, generateJson, isGeminiConfigured, geminiUnavailableMessage } from '../services/gemini.js';
import { pickTool, runTool, TOOL_DEFS } from '../services/aiTools.js';
import { Member, Payment, Attendance, FollowUp } from '../models/index.js';
import {
  addDays,
  addGymDays,
  dateKey,
  endOfMonth,
  startOfGymDay,
  startOfDay,
  startOfMonth,
} from '../utils/dates.js';
import { syncExpiredMemberships } from '../services/membershipService.js';
import { outstandingSummary } from '../services/paymentLedger.js';
import { retentionFacts } from '../services/retention.js';

const FINANCE_TOOLS = new Set(['get_month_revenue', 'compare_month_revenue', 'get_pending_payments', 'get_finance_summary']);
const MEMBER_TOOLS = new Set(['search_members']);
const MAX_CHAT_MESSAGE_LENGTH = 1000;

export function canViewFinance(user) {
  return user?.role === 'owner' || Boolean(user?.permissions?.payments || user?.permissions?.reports);
}

export const chat = asyncHandler(async (req, res) => {
  const { conversationId } = req.body || {};
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!message) throw new AppError('Message is required', 400);
  if (message.length > MAX_CHAT_MESSAGE_LENGTH) {
    throw new AppError(`Message must be ${MAX_CHAT_MESSAGE_LENGTH} characters or fewer`, 400);
  }

  const tool = pickTool(message);
  // The dashboard hides revenue and balances from staff without payments/reports access;
  // the assistant must not reveal the same figures through a different route.
  if (FINANCE_TOOLS.has(tool) && !canViewFinance(req.user)) {
    throw new AppError('Revenue and payment questions require payments or reports permission', 403);
  }
  if (MEMBER_TOOLS.has(tool) && req.user.role !== 'owner' && !req.user.permissions?.members) {
    throw new AppError('Member lookups require members permission', 403);
  }
  if (!isGeminiConfigured()) throw new AppError(geminiUnavailableMessage(), 503);

  let conversation = conversationId
    ? await AIConversation.findOne({ _id: conversationId, gym: req.gymId, user: req.user._id })
    : null;
  if (!conversation) {
    conversation = await AIConversation.create({
      gym: req.gymId,
      user: req.user._id,
      messages: [],
    });
  }

  const facts = await runTool(tool, req.gymId, { question: message, canFinance: canViewFinance(req.user) });

  const prompt = `You are GymSmart AI, an assistant for a gym owner in Pakistan.
Answer using ONLY the verified database facts below. Amounts are PKR.
Never invent members, money, or attendance. If facts are empty or no member matched, say so plainly.
Dates in the facts are ISO timestamps; present them as readable dates (Pakistan time).
Do not offer to change records. Keep the answer concise.

User question: ${message}
Tool used: ${tool}
Verified facts JSON: ${JSON.stringify(facts)}`;

  const answer = await generateText(prompt);
  conversation.messages.push({ role: 'user', content: message });
  conversation.messages.push({ role: 'assistant', content: answer });
  if (conversation.messages.length === 2) {
    conversation.title = message.slice(0, 60);
  }
  await conversation.save();
  res.json({ conversation, facts, tool });
});

export const listConversations = asyncHandler(async (req, res) => {
  const items = await AIConversation.find({ gym: req.gymId, user: req.user._id })
    .sort({ updatedAt: -1 })
    .limit(20);
  res.json(items);
});

export const getConversation = asyncHandler(async (req, res) => {
  const item = await AIConversation.findOne({
    _id: req.params.id,
    gym: req.gymId,
    user: req.user._id,
  });
  if (!item) throw new AppError('Conversation not found', 404);
  res.json(item);
});

// Users can delete their own assistant chats; another user's chats are never visible or deletable.
export const deleteConversation = asyncHandler(async (req, res) => {
  const result = await AIConversation.deleteOne({
    _id: req.params.id,
    gym: req.gymId,
    user: req.user._id,
  });
  if (!result.deletedCount) throw new AppError('Conversation not found', 404);
  res.json({ ok: true, deleted: 1 });
});

export const clearConversations = asyncHandler(async (req, res) => {
  const result = await AIConversation.deleteMany({ gym: req.gymId, user: req.user._id });
  res.json({ ok: true, deleted: result.deletedCount });
});

export const insights = asyncHandler(async (req, res) => {
  await syncExpiredMemberships(req.gymId);
  const gymId = req.gymId;
  const today = startOfDay();
  const expiryToday = startOfGymDay();
  const expiryWeek = addGymDays(expiryToday, 8);

  const revenueTrend = [];
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date();
    d.setMonth(d.getMonth() - i, 15); // mid-month anchor: immune to timezone offsets
    // Use Pakistan gym-calendar month boundaries (same as the dashboard), not server-local time.
    const start = startOfMonth(d);
    const end = endOfMonth(d);
    const [agg] = await Payment.aggregate([
      { $match: { gym: gymId, voidedAt: null, paidAt: { $gte: start, $lte: end } } },
      { $group: { _id: null, total: { $sum: '$amountPaid' } } },
    ]);
    revenueTrend.push({
      month: start.toLocaleString('en-PK', { month: 'short', timeZone: 'Asia/Karachi' }),
      revenue: agg?.total || 0,
    });
  }

  const attendanceTrend = [];
  for (let i = 13; i >= 0; i -= 1) {
    const d = addDays(today, -i);
    const count = await Attendance.countDocuments({ gym: gymId, dateKey: dateKey(d) });
    attendanceTrend.push({ date: dateKey(d), count });
  }

  const totalMembers = await Member.countDocuments({ gym: gymId, membershipStatus: { $ne: 'archived' } });
  const expired = await Member.countDocuments({ gym: gymId, membershipStatus: 'expired' });
  const active = await Member.countDocuments({ gym: gymId, membershipStatus: 'active' });
  const expiringSoon = await Member.countDocuments({
    gym: gymId,
    membershipStatus: { $ne: 'archived' },
    membershipExpiryDate: { $gte: expiryToday, $lt: expiryWeek },
  });

  const pending = await outstandingSummary(gymId);

  const renewedThisMonth = await Member.countDocuments({
    gym: gymId,
    membershipStatus: 'active',
    membershipStartDate: { $gte: startOfMonth(), $lte: endOfMonth() },
  });
  const renewalRate =
    renewedThisMonth + expired === 0
      ? 0
      : Math.round((renewedThisMonth / (renewedThisMonth + expired)) * 100);

  const followUps = await FollowUp.countDocuments({
    gym: gymId,
    outcome: 'pending',
    status: { $in: ['draft', 'approved', 'sent'] },
  });

  const facts = {
    totalMembers,
    active,
    expired,
    expiringSoon,
    outstandingPkr: pending.total,
    pendingPaymentCount: pending.count,
    renewedThisMonth,
    renewalRatePercent: renewalRate,
    openFollowUps: followUps,
    thisMonthRevenuePkr: revenueTrend[revenueTrend.length - 1]?.revenue || 0,
  };
  // Calculated retention lists and rule-based next actions (not AI).
  const retention = await retentionFacts(gymId);
  const awaitingPayment = await Member.countDocuments({ gym: gymId, membershipStatus: 'pending_payment' });
  Object.assign(facts, {
    awaitingPayment,
    inactive7To13Days: retention.counts.inactive7,
    inactive14PlusDays: retention.counts.inactive14,
    lapsedLast30Days: retention.counts.lapsedLast30Days,
    reminderDrafts: retention.counts.reminderDrafts,
  });

  let recommendations = null;
  let geminiError = null;
  if (isGeminiConfigured()) {
    try {
      recommendations = await generateJson(`You advise small gyms in Pakistan.
Using ONLY these verified facts, write:
- summary: 2 sentences on current business health
- recommendations: array of 4 short, practical retention or revenue actions that follow from these numbers
  (refer to the numbers given; never invent members, numbers, offers or prices)
Facts: ${JSON.stringify(facts)}
Already-calculated follow-ups: ${JSON.stringify(retention.actions)}`);
    } catch (e) {
      geminiError = e.message;
    }
  } else {
    geminiError = geminiUnavailableMessage();
  }

  res.json({
    facts,
    revenueTrend,
    attendanceTrend,
    retention,
    recommendations,
    recommendationsSource: recommendations ? 'gemini' : null,
    geminiConfigured: isGeminiConfigured(),
    geminiError,
  });
});

export const toolCatalog = asyncHandler(async (_req, res) => {
  res.json({ tools: TOOL_DEFS, geminiConfigured: isGeminiConfigured() });
});
