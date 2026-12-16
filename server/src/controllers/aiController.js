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

export const chat = asyncHandler(async (req, res) => {
  if (!isGeminiConfigured()) throw new AppError(geminiUnavailableMessage(), 503);
  const { message, conversationId } = req.body;
  if (!message) throw new AppError('Message is required', 400);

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

  const tool = pickTool(message);
  const facts = await runTool(tool, req.gymId);

  const prompt = `You are GymSmart AI, an assistant for a gym owner in Pakistan.
Answer using ONLY the verified database facts below. Amounts are PKR.
Never invent members, money, or attendance. If facts are empty, say so.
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

export const insights = asyncHandler(async (req, res) => {
  await syncExpiredMemberships(req.gymId);
  const gymId = req.gymId;
  const today = startOfDay();
  const expiryToday = startOfGymDay();
  const expiryWeek = addGymDays(expiryToday, 8);

  const revenueTrend = [];
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date();
    d.setMonth(d.getMonth() - i, 1);
    const start = new Date(d.getFullYear(), d.getMonth(), 1);
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
    const [agg] = await Payment.aggregate([
      { $match: { gym: gymId, paidAt: { $gte: start, $lte: end } } },
      { $group: { _id: null, total: { $sum: '$amountPaid' } } },
    ]);
    revenueTrend.push({
      month: start.toLocaleString('en-PK', { month: 'short' }),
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

  let recommendations = null;
  let geminiError = null;
  if (isGeminiConfigured()) {
    try {
      recommendations = await generateJson(`You advise small gyms in Pakistan.
Using ONLY these verified facts, write:
- summary: 2 sentences on current business health
- recommendations: array of 4 short, practical actions (no invented numbers)
Facts: ${JSON.stringify(facts)}`);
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
    recommendations,
    geminiConfigured: isGeminiConfigured(),
    geminiError,
  });
});

export const toolCatalog = asyncHandler(async (_req, res) => {
  res.json({ tools: TOOL_DEFS, geminiConfigured: isGeminiConfigured() });
});
