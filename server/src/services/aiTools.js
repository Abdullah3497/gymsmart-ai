import { Member, Attendance, Payment, FollowUp } from '../models/index.js';
import {
  addGymDays,
  dateKey,
  endOfMonth,
  endOfPrevMonth,
  startOfGymDay,
  startOfMonth,
  startOfPrevMonth,
} from '../utils/dates.js';
import { syncExpiredMemberships } from './membershipService.js';
import { getOutstandingMembershipBalances } from './paymentLedger.js';

export const TOOL_DEFS = [
  {
    name: 'get_active_member_count',
    description: 'Count currently active memberships for this gym',
  },
  {
    name: 'get_memberships_expiring_this_week',
    description: 'List members whose membership expires within the next 7 days',
  },
  {
    name: 'get_month_revenue',
    description: 'Total PKR collected this calendar month',
  },
  {
    name: 'compare_month_revenue',
    description: 'Compare this month collected revenue with last month',
  },
  {
    name: 'get_pending_payments',
    description: 'Members with pending or partial payments and outstanding PKR',
  },
  {
    name: 'get_today_attendance',
    description: 'How many members checked in today and who they are',
  },
  {
    name: 'get_renewal_followups',
    description: 'Members needing renewal follow-ups (expiring, expired, or unsent drafts)',
  },
];

export async function runTool(name, gymId) {
  await syncExpiredMemberships(gymId);
  const expiryToday = startOfGymDay();
  const expiryWeek = addGymDays(expiryToday, 8);

  switch (name) {
    case 'get_active_member_count': {
      const count = await Member.countDocuments({ gym: gymId, membershipStatus: 'active' });
      return { activeMembers: count };
    }
    case 'get_memberships_expiring_this_week': {
      const members = await Member.find({
        gym: gymId,
        membershipStatus: { $ne: 'archived' },
        membershipExpiryDate: { $gte: expiryToday, $lt: expiryWeek },
      })
        .select('fullName memberCode membershipExpiryDate')
        .sort({ membershipExpiryDate: 1 })
        .limit(25);
      return {
        count: members.length,
        members: members.map((m) => ({
          name: m.fullName,
          code: m.memberCode,
          expiry: m.membershipExpiryDate,
        })),
      };
    }
    case 'get_month_revenue': {
      const [agg] = await Payment.aggregate([
        { $match: { gym: gymId, voidedAt: null, paidAt: { $gte: startOfMonth(), $lte: endOfMonth() } } },
        { $group: { _id: null, total: { $sum: '$amountPaid' } } },
      ]);
      return { monthRevenuePkr: agg?.total || 0 };
    }
    case 'compare_month_revenue': {
      const [thisM] = await Payment.aggregate([
        { $match: { gym: gymId, voidedAt: null, paidAt: { $gte: startOfMonth(), $lte: endOfMonth() } } },
        { $group: { _id: null, total: { $sum: '$amountPaid' } } },
      ]);
      const [lastM] = await Payment.aggregate([
        {
          $match: {
            gym: gymId,
            voidedAt: null,
            paidAt: { $gte: startOfPrevMonth(), $lte: endOfPrevMonth() },
          },
        },
        { $group: { _id: null, total: { $sum: '$amountPaid' } } },
      ]);
      const current = thisM?.total || 0;
      const previous = lastM?.total || 0;
      const delta = current - previous;
      const pct = previous === 0 ? null : Math.round((delta / previous) * 100);
      return { thisMonthPkr: current, lastMonthPkr: previous, changePkr: delta, changePercent: pct };
    }
    case 'get_pending_payments': {
      const items = (await getOutstandingMembershipBalances(gymId)).slice(0, 25);
      return {
        count: items.length,
        outstandingPkr: items.reduce((sum, item) => sum + item.remainingBalance, 0),
        members: items.map((p) => ({
          name: p.member?.fullName,
          code: p.member?.memberCode,
          plan: p.plan?.name,
          status: p.status,
          outstanding: p.remainingBalance,
        })),
      };
    }
    case 'get_today_attendance': {
      const items = await Attendance.find({ gym: gymId, dateKey: dateKey() })
        .populate('member', 'fullName memberCode')
        .sort({ checkInAt: -1 });
      return {
        count: items.length,
        members: items.map((a) => ({ name: a.member?.fullName, code: a.member?.memberCode })),
      };
    }
    case 'get_renewal_followups': {
      const expiring = await Member.countDocuments({
        gym: gymId,
        membershipStatus: { $ne: 'archived' },
        membershipExpiryDate: { $gte: expiryToday, $lt: expiryWeek },
      });
      const expired = await Member.countDocuments({ gym: gymId, membershipStatus: 'expired' });
      const drafts = await FollowUp.countDocuments({
        gym: gymId,
        status: { $in: ['draft', 'approved'] },
        outcome: 'pending',
      });
      return { expiringWithin7Days: expiring, expiredMembers: expired, openFollowUps: drafts };
    }
    default:
      return { error: 'Unknown tool' };
  }
}

export function pickTool(question) {
  const q = question.toLowerCase();
  if (q.includes('compare') && q.includes('revenue')) return 'compare_month_revenue';
  if (q.includes('last month') && q.includes('revenue')) return 'compare_month_revenue';
  if (q.includes('pending') || q.includes('outstanding')) return 'get_pending_payments';
  if (q.includes('attend')) return 'get_today_attendance';
  if (q.includes('follow') || q.includes('renewal follow')) return 'get_renewal_followups';
  if (q.includes('expire') || q.includes('expir')) return 'get_memberships_expiring_this_week';
  if (q.includes('revenue') || q.includes('collected') || q.includes('earning')) return 'get_month_revenue';
  if (q.includes('active')) return 'get_active_member_count';
  return 'get_active_member_count';
}
