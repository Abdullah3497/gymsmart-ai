import {
  ActivityLog,
  Attendance,
  Gym,
  GymInquiry,
  Member,
  Membership,
  Payment,
  PosSale,
  Product,
  User,
} from '../models/index.js';
import { backgroundWorkersEnabled } from '../config/env.js';
import { addGymDays, gymDateKey, startOfGymDay } from '../utils/dates.js';
import { formatGymDate, formatPkr, notifyCustomer } from './customerMessages.js';
import { notify } from './notifications.js';
import { outstandingSummary } from './paymentLedger.js';
import { wahaOwnNumber } from './waha.js';

/**
 * Automatic messages run by the gym computer:
 * - "We miss you": a member who has not checked in for N days in a row (default 5) gets one
 *   message per absence streak, by WhatsApp and email. Only members added since automations
 *   existed (their Chatwoot onboarding is set); older records have placeholder phone numbers.
 * - Daily report: an end-of-day summary to the owner by email and WhatsApp (default 9 PM).
 */

const WORKER_INTERVAL_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MISS_YOU_MIN_GAP_MS = 7 * DAY_MS;
let workerTimer = null;
let running = false;

function logEvent(level, event, details = {}) {
  if (process.env.NODE_ENV === 'test') return;
  console[level === 'error' ? 'error' : 'log'](JSON.stringify({ level, event, ...details, at: new Date().toISOString() }));
}

function gymHour(now) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', hour12: false }).format(now)) % 24;
}

/** Whole Pakistan days from `from` to `to` (0 = same day). */
function gymDaysBetween(from, to) {
  return Math.round((startOfGymDay(to).getTime() - startOfGymDay(from).getTime()) / DAY_MS);
}

function activeFreeze(membership, now) {
  return (membership?.freezes || []).some(
    (f) => !f.cancelledAt && !f.endedEarlyAt && f.startDate <= now && now <= addGymDays(startOfGymDay(f.endDate), 1)
  );
}

function lastFreezeEnd(membership, now) {
  const ends = (membership?.freezes || [])
    .filter((f) => !f.cancelledAt)
    .map((f) => f.endedEarlyAt || f.endDate)
    .filter((d) => d && d <= now);
  return ends.length ? new Date(Math.max(...ends.map((d) => new Date(d).getTime()))) : null;
}

export function missYouMessage({ gymName, member, days, expiry }) {
  const first = String(member.fullName || '').trim().split(/\s+/)[0] || 'there';
  return {
    subject: `We miss you at ${gymName}`,
    text: [
      `Hi ${first},`,
      '',
      `We haven't seen you at ${gymName} for ${days} days. We miss you!`,
      expiry ? `Your membership is active until ${formatGymDate(expiry)}, so make the most of it.` : 'Your membership is active, so make the most of it.',
      'Come in today, even a short workout keeps you on track. Reply here if anything is stopping you; we are happy to help.',
    ].join('\n'),
  };
}

/** Send "we miss you" to members absent for the gym's threshold. Returns how many were messaged. */
export async function runMissYou({ now = new Date() } = {}) {
  let sent = 0;
  const gyms = await Gym.find({ 'automations.missYou': { $ne: false } }).select('name automations').lean();
  for (const gym of gyms) {
    const threshold = gym.automations?.missYouAfterDays || 5;
    const members = await Member.find({
      gym: gym._id,
      membershipStatus: 'active',
      'chatwootOnboarding.status': { $in: ['pending', 'done', 'failed'] },
    })
      .select('fullName phone email joiningDate currentMembership membershipExpiryDate lastMissYouAt')
      .limit(2000)
      .lean();
    for (const member of members) {
      if (member.lastMissYouAt && now - member.lastMissYouAt < MISS_YOU_MIN_GAP_MS) continue;
      const [last, membership] = await Promise.all([
        Attendance.findOne({ gym: gym._id, member: member._id }).sort({ checkInAt: -1 }).select('checkInAt').lean(),
        member.currentMembership ? Membership.findById(member.currentMembership).select('startDate freezes').lean() : null,
      ]);
      if (activeFreeze(membership, now)) continue;
      // The streak starts after the last visit (or the membership start, or a freeze ending).
      const reference = new Date(
        Math.max(
          ...[last?.checkInAt, membership?.startDate, member.joiningDate, lastFreezeEnd(membership, now)]
            .filter(Boolean)
            .map((d) => new Date(d).getTime())
        )
      );
      if (reference > now) continue;
      const missed = gymDaysBetween(reference, now) - 1; // completed days without a visit
      if (missed < threshold) continue;
      if (member.lastMissYouAt && member.lastMissYouAt >= reference) continue; // this streak already got one
      const { subject, text } = missYouMessage({ gymName: gym.name, member, days: missed, expiry: member.membershipExpiryDate });
      const result = await notifyCustomer({
        gymId: gym._id,
        kind: 'miss_you',
        memberId: member._id,
        email: member.email,
        phone: member.phone,
        subject,
        text,
        dedupeKey: `miss_you:${member._id}:${gymDateKey(reference)}`,
      });
      await Member.updateOne({ _id: member._id }, { $set: { lastMissYouAt: now } });
      if ([result.email, result.whatsapp].some((s) => ['sent', 'queued'].includes(s))) sent += 1;
    }
  }
  return sent;
}

/** Facts for one gym's day (Pakistan time). */
export async function buildDailyReport(gymId, { now = new Date(), absentDays = 5 } = {}) {
  const dayStart = startOfGymDay(now);
  const todayKey = gymDateKey(now);
  const [checkIns, inside, newMembers, payments, sales, renewals, newInquiries, openInquiries, outstanding, expiring, lowStock, activeMembers] =
    await Promise.all([
      Attendance.countDocuments({ gym: gymId, dateKey: todayKey }),
      Attendance.countDocuments({ gym: gymId, dateKey: todayKey, checkOutAt: null }),
      Member.find({ gym: gymId, createdAt: { $gte: dayStart } }).select('fullName').limit(50).lean(),
      Payment.find({ gym: gymId, paidAt: { $gte: dayStart }, voidedAt: null }).select('amountPaid').lean(),
      PosSale.find({ gym: gymId, soldAt: { $gte: dayStart } }).select('totalPkr').lean(),
      ActivityLog.countDocuments({ gym: gymId, action: 'Renewed membership', createdAt: { $gte: dayStart } }),
      GymInquiry.countDocuments({ gym: gymId, createdAt: { $gte: dayStart } }),
      GymInquiry.countDocuments({ gym: gymId, status: { $in: ['new', 'contacted'] } }),
      outstandingSummary(gymId),
      Member.countDocuments({
        gym: gymId,
        membershipStatus: 'active',
        membershipExpiryDate: { $gte: dayStart, $lte: addGymDays(dayStart, 7) },
      }),
      Product.find({ gym: gymId, isActive: true, $expr: { $lte: ['$stockQty', '$lowStockThreshold'] } })
        .select('name stockQty')
        .limit(10)
        .lean(),
      Member.find({ gym: gymId, membershipStatus: 'active' }).select('_id').limit(5000).lean(),
    ]);
  const cutoff = addGymDays(dayStart, -absentDays);
  const seen = await Attendance.distinct('member', {
    gym: gymId,
    member: { $in: activeMembers.map((m) => m._id) },
    checkInAt: { $gte: cutoff },
  });
  return {
    date: now,
    checkIns,
    inside,
    newMembers: newMembers.map((m) => m.fullName),
    collected: payments.reduce((sum, p) => sum + (p.amountPaid || 0), 0),
    paymentCount: payments.length,
    shopTotal: sales.reduce((sum, s) => sum + (s.totalPkr || 0), 0),
    shopCount: sales.length,
    renewals,
    newInquiries,
    openInquiries,
    outstandingTotal: outstanding.total,
    outstandingCount: outstanding.count,
    expiring,
    absent: activeMembers.length - seen.length,
    absentDays,
    lowStock: lowStock.map((p) => `${p.name} (${p.stockQty} left)`),
  };
}

export function dailyReportText(gymName, r) {
  const names = r.newMembers.length ? ` (${r.newMembers.slice(0, 5).join(', ')}${r.newMembers.length > 5 ? ', …' : ''})` : '';
  return [
    `${gymName}: daily report for ${formatGymDate(r.date)}`,
    '',
    `Check-ins: ${r.checkIns}${r.inside ? ` (${r.inside} not checked out)` : ''}`,
    `New members: ${r.newMembers.length}${names}`,
    `Renewals: ${r.renewals}`,
    `Money collected: ${formatPkr(r.collected)} from ${r.paymentCount} payment${r.paymentCount === 1 ? '' : 's'}`,
    `Shop sales: ${formatPkr(r.shopTotal)} (${r.shopCount} sale${r.shopCount === 1 ? '' : 's'})`,
    `New inquiries: ${r.newInquiries} (${r.openInquiries} open in total)`,
    `Outstanding balances: ${formatPkr(r.outstandingTotal)} across ${r.outstandingCount} membership${r.outstandingCount === 1 ? '' : 's'}`,
    `Memberships expiring in 7 days: ${r.expiring}`,
    `Active members not seen for ${r.absentDays}+ days: ${r.absent}`,
    `Low stock: ${r.lowStock.length ? r.lowStock.join(', ') : 'none'}`,
    '',
    'Sent automatically by GymSmart.',
  ].join('\n');
}

/** Where the owner's report goes: the alert email/number from Settings, else the owner's login
 * email and the gym's own connected WhatsApp. */
async function reportTargets(gym, fetchImpl) {
  let email = gym.inquiryAlertEmail;
  if (!email) email = (await User.findOne({ gym: gym._id, role: 'owner' }).select('email').lean())?.email || '';
  let phone = gym.inquiryAlertWhatsapp;
  if (!phone) phone = await wahaOwnNumber({ gymId: gym._id, fetchImpl }).catch(() => '');
  return { email, phone };
}

/** Send each gym's daily report once, at or after its report hour. Returns how many were sent. */
export async function runDailyReports({ now = new Date(), fetchImpl = fetch } = {}) {
  let sent = 0;
  const todayKey = gymDateKey(now);
  const hour = gymHour(now);
  const gyms = await Gym.find({ 'automations.dailyReport': { $ne: false }, lastDailyReportKey: { $ne: todayKey } })
    .select('name automations inquiryAlertEmail inquiryAlertWhatsapp')
    .lean();
  for (const gym of gyms) {
    if (hour < (gym.automations?.dailyReportHour ?? 21)) continue;
    const claimed = await Gym.findOneAndUpdate(
      { _id: gym._id, lastDailyReportKey: { $ne: todayKey } },
      { $set: { lastDailyReportKey: todayKey } }
    );
    if (!claimed) continue;
    try {
      const report = await buildDailyReport(gym._id, { now, absentDays: gym.automations?.missYouAfterDays || 5 });
      const text = dailyReportText(gym.name, report);
      const { email, phone } = await reportTargets(gym, fetchImpl);
      await notifyCustomer({
        gymId: gym._id,
        kind: 'owner_daily_report',
        email,
        phone,
        subject: `${gym.name}: daily report for ${formatGymDate(now)}`,
        text,
        dedupeKey: `owner_daily_report:${gym._id}:${todayKey}`,
      });
      await notify({
        gymId: gym._id,
        type: 'system',
        permission: 'owner',
        title: `Daily report: ${report.checkIns} check-ins, ${formatPkr(report.collected)} collected`,
        body: text.slice(0, 1000),
        link: '/app',
        dedupeKey: `daily_report:${todayKey}`,
      });
      sent += 1;
    } catch (error) {
      await Gym.updateOne({ _id: gym._id, lastDailyReportKey: todayKey }, { $set: { lastDailyReportKey: '' } });
      logEvent('error', 'daily_report_failed', { gymId: String(gym._id), errorCode: error?.message || 'error' });
    }
  }
  return sent;
}

export async function runAutomations(options = {}) {
  if (running) return { missYou: 0, reports: 0 };
  running = true;
  try {
    const missYou = await runMissYou(options).catch((error) => {
      logEvent('error', 'miss_you_failed', { errorCode: error?.message || 'error' });
      return 0;
    });
    const reports = await runDailyReports(options).catch((error) => {
      logEvent('error', 'daily_reports_failed', { errorCode: error?.message || 'error' });
      return 0;
    });
    return { missYou, reports };
  } finally {
    running = false;
  }
}

export function startAutomationWorker() {
  if (workerTimer || !backgroundWorkersEnabled()) return;
  setTimeout(() => runAutomations(), 20_000).unref();
  workerTimer = setInterval(() => runAutomations(), WORKER_INTERVAL_MS);
  workerTimer.unref();
}
