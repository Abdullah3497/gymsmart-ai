import { Attendance, FollowUp, Member } from '../models/index.js';
import { addGymDays, startOfGymDay } from '../utils/dates.js';
import { getOutstandingMembershipBalances } from './paymentLedger.js';

const DAY = 86400000;

/**
 * Calculated (not AI) retention facts for one gym: inactive active-members, upcoming expiries,
 * recently lapsed members, and unpaid balances. Lists are capped for display.
 */
export async function retentionFacts(gymId, { now = new Date(), limit = 10, includeFinance = true } = {}) {
  const today = startOfGymDay(now);
  const in7 = addGymDays(today, 8);
  const lapsedSince = addGymDays(today, -30);

  const [activeMembers, expiring, lapsed, drafts] = await Promise.all([
    Member.find({ gym: gymId, membershipStatus: 'active' }).select('fullName memberCode phone membershipStartDate joiningDate membershipExpiryDate').lean(),
    Member.find({ gym: gymId, membershipStatus: 'active', membershipExpiryDate: { $gte: today, $lt: in7 } })
      .select('fullName memberCode membershipExpiryDate')
      .sort({ membershipExpiryDate: 1 })
      .lean(),
    Member.find({ gym: gymId, membershipStatus: 'expired', membershipExpiryDate: { $gte: lapsedSince, $lt: today } })
      .select('fullName memberCode membershipExpiryDate')
      .sort({ membershipExpiryDate: -1 })
      .lean(),
    FollowUp.countDocuments({ gym: gymId, status: 'draft' }),
  ]);

  const lastVisits = await Attendance.aggregate([
    { $match: { gym: gymId, member: { $in: activeMembers.map((m) => m._id) } } },
    { $group: { _id: '$member', lastCheckIn: { $max: '$checkInAt' } } },
  ]);
  const lastById = new Map(lastVisits.map((v) => [v._id.toString(), v.lastCheckIn]));
  const inactive7 = [];
  const inactive14 = [];
  for (const m of activeMembers) {
    const last = lastById.get(m._id.toString()) || null;
    // Members who never visited count from the start of their membership.
    const since = last || m.membershipStartDate || m.joiningDate;
    const days = since ? Math.floor((today - startOfGymDay(since)) / DAY) : null;
    if (days === null || days < 7) continue;
    const row = { name: m.fullName, code: m.memberCode, daysSinceVisit: days, lastCheckIn: last };
    (days >= 14 ? inactive14 : inactive7).push(row);
  }
  inactive14.sort((a, b) => b.daysSinceVisit - a.daysSinceVisit);
  inactive7.sort((a, b) => b.daysSinceVisit - a.daysSinceVisit);

  const balances = includeFinance ? await getOutstandingMembershipBalances(gymId) : [];
  const unpaid = balances
    .sort((a, b) => b.remainingBalance - a.remainingBalance)
    .map((b) => ({ name: b.member?.fullName, code: b.member?.memberCode, plan: b.plan?.name, outstanding: b.remainingBalance, status: b.membershipStatus }));

  const actions = [];
  if (inactive14.length) actions.push(`Call or message ${inactive14.length} active member${inactive14.length === 1 ? '' : 's'} who have not visited for 14+ days.`);
  if (inactive7.length) actions.push(`Send a friendly check-in to ${inactive7.length} member${inactive7.length === 1 ? '' : 's'} absent for 7–13 days.`);
  if (expiring.length) actions.push(`${expiring.length} membership${expiring.length === 1 ? ' expires' : 's expire'} within 7 days: confirm renewals before they lapse.`);
  if (drafts) actions.push(`Review and approve ${drafts} renewal reminder draft${drafts === 1 ? '' : 's'} in Renewals.`);
  if (lapsed.length) actions.push(`Win back ${lapsed.length} member${lapsed.length === 1 ? '' : 's'} whose membership lapsed in the last 30 days.`);
  if (includeFinance && unpaid.length) {
    const total = unpaid.reduce((s, u) => s + u.outstanding, 0);
    actions.push(`Collect PKR ${Math.round(total).toLocaleString('en-PK')} outstanding from ${unpaid.length} membership${unpaid.length === 1 ? '' : 's'}.`);
  }

  const date = (d) => d;
  return {
    counts: {
      active: activeMembers.length,
      inactive7: inactive7.length,
      inactive14: inactive14.length,
      expiringWithin7Days: expiring.length,
      lapsedLast30Days: lapsed.length,
      unpaidMemberships: unpaid.length,
      reminderDrafts: drafts,
    },
    inactive14: inactive14.slice(0, limit),
    inactive7: inactive7.slice(0, limit),
    expiring: expiring.slice(0, limit).map((m) => ({ name: m.fullName, code: m.memberCode, expiry: date(m.membershipExpiryDate) })),
    lapsed: lapsed.slice(0, limit).map((m) => ({ name: m.fullName, code: m.memberCode, expired: date(m.membershipExpiryDate) })),
    unpaid: unpaid.slice(0, limit),
    actions,
  };
}
