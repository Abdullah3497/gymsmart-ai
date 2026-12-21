import { Attendance, FollowUp, Gym, Member } from '../models/index.js';
import { addGymDays, gymDateKey, startOfGymDay } from '../utils/dates.js';
import { syncExpiredMemberships } from './membershipService.js';
import { outstandingSummary } from './paymentLedger.js';
import { notify } from './notifications.js';

const OPEN_FOLLOW_UP = ['draft', 'approved', 'queued', 'processing', 'sending'];
const WORKER_INTERVAL_MS = 30 * 60 * 1000;
let workerTimer = null;

function logEvent(level, event, details = {}) {
  if (process.env.NODE_ENV === 'test') return;
  const line = JSON.stringify({ level, event, ...details });
  if (level === 'error') console.error(line);
  else console.info(line);
}

function prettyDate(date) {
  return new Date(date).toLocaleDateString('en-PK', {
    timeZone: 'Asia/Karachi',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function reminderTemplate({ firstName, planName, gymName, expiry }) {
  return `Assalam-o-Alaikum ${firstName}, your ${planName} membership at ${gymName} expires on ${prettyDate(
    expiry
  )}. Please renew at reception or reply to this message to keep training without a break. – ${gymName} team`;
}

/**
 * Create renewal reminder DRAFTS for members whose access ends within 3 or 7 days. Drafts go
 * through the existing owner approval; nothing is sent from here. Deduplicated per membership
 * expiry and window, and skipped while the member already has an open reminder.
 */
export async function generateExpiryDrafts(gymId, { now = new Date() } = {}) {
  const today = startOfGymDay(now);
  const in3 = addGymDays(today, 4);
  const in7 = addGymDays(today, 8);
  const gym = await Gym.findById(gymId).select('name');
  const members = await Member.find({
    gym: gymId,
    membershipStatus: 'active',
    membershipExpiryDate: { $gte: today, $lt: in7 },
  }).populate('currentPlan', 'name');

  let created = 0;
  for (const member of members) {
    const window = member.membershipExpiryDate < in3 ? '3d' : '7d';
    const open = await FollowUp.exists({
      gym: gymId,
      member: member._id,
      type: 'renewal',
      status: { $in: OPEN_FOLLOW_UP },
    });
    if (open) continue;
    const message = reminderTemplate({
      firstName: member.fullName.split(' ')[0],
      planName: member.currentPlan?.name || 'gym',
      gymName: gym?.name || 'the gym',
      expiry: member.membershipExpiryDate,
    });
    try {
      await FollowUp.create({
        gym: gymId,
        member: member._id,
        membership: member.currentMembership,
        type: 'renewal',
        language: 'en',
        generatedMessage: message,
        editedMessage: message,
        status: 'draft',
        autoKey: `${member._id}:${gymDateKey(member.membershipExpiryDate)}:${window}`,
      });
      created += 1;
    } catch (error) {
      if (error.code !== 11000) throw error; // 11000: already drafted for this window
    }
  }
  return { expiring: members.length, created };
}

/** The daily routine for one gym: expiry sync, reminder drafts and the day's notifications. */
export async function runDailyJobsForGym(gymId, { now = new Date() } = {}) {
  const dayKey = gymDateKey(now);
  const newlyExpired = await syncExpiredMemberships(gymId);
  const drafts = await generateExpiryDrafts(gymId, { now });

  if (drafts.expiring > 0) {
    await notify({
      gymId,
      type: 'expiry',
      permission: 'renewals',
      title: `${drafts.expiring} membership${drafts.expiring === 1 ? '' : 's'} expire within 7 days`,
      body: drafts.created
        ? `${drafts.created} new renewal reminder draft${drafts.created === 1 ? '' : 's'} await approval in Renewals.`
        : 'Open Renewals to follow up.',
      link: '/app/renewals',
      dedupeKey: `expiry:${dayKey}`,
    });
  }
  if (newlyExpired > 0) {
    await notify({
      gymId,
      type: 'expiry',
      permission: 'renewals',
      title: `${newlyExpired} membership${newlyExpired === 1 ? '' : 's'} expired`,
      body: 'These members can no longer check in until they renew.',
      link: '/app/renewals',
      dedupeKey: `expired:${dayKey}`,
    });
  }
  const outstanding = await outstandingSummary(gymId);
  if (outstanding.count > 0) {
    await notify({
      gymId,
      type: 'payment',
      permission: 'payments',
      title: `PKR ${Math.round(outstanding.total).toLocaleString('en-PK')} outstanding`,
      body: `${outstanding.count} membership${outstanding.count === 1 ? ' has' : 's have'} an unpaid balance.`,
      link: '/app/payments',
      dedupeKey: `payments:${dayKey}`,
    });
  }
  const yesterday = gymDateKey(addGymDays(startOfGymDay(now), -1));
  const [checkIns, overrides] = await Promise.all([
    Attendance.countDocuments({ gym: gymId, dateKey: yesterday }),
    Attendance.countDocuments({ gym: gymId, dateKey: yesterday, override: true }),
  ]);
  await notify({
    gymId,
    type: 'attendance',
    permission: 'attendance',
    title: `Yesterday: ${checkIns} check-in${checkIns === 1 ? '' : 's'}`,
    body: overrides ? `${overrides} were allowed by override.` : 'No check-in overrides.',
    link: '/app/attendance',
    dedupeKey: `attendance:${dayKey}`,
  });
  return { newlyExpired, ...drafts, outstanding: outstanding.count };
}

/** Run the daily routine once per Pakistan day per gym (claimed atomically across processes). */
export async function runDailyJobs({ now = new Date() } = {}) {
  const dayKey = gymDateKey(now);
  const gyms = await Gym.find({ lastDailyRunKey: { $ne: dayKey } }).select('_id');
  let ran = 0;
  for (const { _id } of gyms) {
    const claimed = await Gym.findOneAndUpdate(
      { _id, lastDailyRunKey: { $ne: dayKey } },
      { $set: { lastDailyRunKey: dayKey } }
    );
    if (!claimed) continue;
    try {
      await runDailyJobsForGym(_id, { now });
      ran += 1;
    } catch (error) {
      // Let the next run retry this gym today.
      await Gym.updateOne({ _id, lastDailyRunKey: dayKey }, { $set: { lastDailyRunKey: '' } });
      logEvent('error', 'daily_jobs_failed', { gymId: _id.toString(), error: error.message });
    }
  }
  return { gyms: ran };
}

export function startDailyJobsWorker() {
  if (workerTimer || process.env.NODE_ENV === 'test') return;
  const run = () =>
    runDailyJobs().catch((error) => logEvent('error', 'daily_jobs_cycle_failed', { error: error.message }));
  setTimeout(run, 15_000).unref();
  workerTimer = setInterval(run, WORKER_INTERVAL_MS);
  workerTimer.unref();
}
