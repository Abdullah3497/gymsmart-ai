import { Member, Attendance, Payment, FollowUp, Membership } from '../models/index.js';
import { escapeRegex } from '../middleware/validate.js';
import { retentionFacts } from './retention.js';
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
  {
    name: 'search_members',
    description: 'Find members by name, phone or member code and show their membership status',
  },
  {
    name: 'get_inactive_members',
    description: 'Active members who have not checked in for 7 or 14+ days',
  },
  {
    name: 'get_expired_members',
    description: 'Members whose membership has expired (recently lapsed first)',
  },
  {
    name: 'get_finance_summary',
    description: "This month's membership collections, POS sales, expenses and payment methods",
  },
];

/** The search text in a question like "find Ali" / "details of GS-0005" / "member named Sara Khan". */
export function memberSearchTerm(question) {
  const code = question.match(/\bGS-?\d{1,6}\b/i);
  if (code) return code[0].toUpperCase().replace(/^GS(\d)/, 'GS-$1');
  const phone = question.match(/\b0?3\d{2}[-\s]?\d{7}\b|\b92\d{10}\b/);
  if (phone) return phone[0].replace(/[-\s]/g, '');
  const named = question.match(/(?:named|called|find|search(?: for)?|look up|lookup|details (?:of|for|about)|info(?:rmation)? (?:on|about)|about|member)\s+["']?([A-Za-z][A-Za-z .'-]{1,40})/i);
  if (!named) return '';
  return named[1].replace(/\b(member|please|status|details|membership|the|a|an)\b/gi, '').replace(/[?.!]+$/, '').trim();
}

export async function runTool(name, gymId, { question = '', canFinance = false } = {}) {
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
    case 'search_members': {
      const term = memberSearchTerm(question);
      if (!term) return { query: '', count: 0, members: [], note: 'No name, phone or member code found in the question.' };
      const safe = escapeRegex(term);
      const digits = term.replace(/\D/g, '');
      const members = await Member.find({
        gym: gymId,
        $or: [
          { fullName: { $regex: safe, $options: 'i' } },
          { memberCode: { $regex: `^${safe}$`, $options: 'i' } },
          ...(digits.length >= 7 ? [{ phone: { $regex: digits.slice(-7) } }] : []),
        ],
      })
        .populate('currentPlan', 'name')
        .select('fullName memberCode membershipStatus paymentStatus membershipExpiryDate currentPlan joiningDate')
        .limit(10)
        .lean();
      const lastVisits = await Attendance.aggregate([
        { $match: { gym: gymId, member: { $in: members.map((m) => m._id) } } },
        { $group: { _id: '$member', last: { $max: '$checkInAt' } } },
      ]);
      const lastById = new Map(lastVisits.map((v) => [v._id.toString(), v.last]));
      return {
        query: term,
        count: members.length,
        members: members.map((m) => ({
          name: m.fullName,
          code: m.memberCode,
          status: m.membershipStatus,
          plan: m.currentPlan?.name || null,
          expiry: m.membershipExpiryDate,
          lastCheckIn: lastById.get(m._id.toString()) || null,
          ...(canFinance ? { paymentStatus: m.paymentStatus } : {}),
        })),
      };
    }
    case 'get_inactive_members': {
      const facts = await retentionFacts(gymId, { includeFinance: false });
      return {
        inactive14PlusDays: facts.counts.inactive14,
        inactive7To13Days: facts.counts.inactive7,
        longestAbsent: facts.inactive14,
        recentlyAbsent: facts.inactive7,
      };
    }
    case 'get_expired_members': {
      const members = await Member.find({ gym: gymId, membershipStatus: 'expired' })
        .select('fullName memberCode membershipExpiryDate')
        .sort({ membershipExpiryDate: -1 })
        .limit(25)
        .lean();
      const total = await Member.countDocuments({ gym: gymId, membershipStatus: 'expired' });
      const awaitingPayment = await Member.countDocuments({ gym: gymId, membershipStatus: 'pending_payment' });
      return {
        expiredCount: total,
        awaitingPaymentCount: awaitingPayment,
        members: members.map((m) => ({ name: m.fullName, code: m.memberCode, expired: m.membershipExpiryDate })),
      };
    }
    case 'get_finance_summary': {
      const { financeSummary } = await import('../controllers/reportController.js');
      const from = startOfMonth();
      const summary = await financeSummary(gymId, { from: startOfGymDay(from), to: startOfGymDay(), end: endOfMonth() });
      return {
        period: `${summary.from} to ${summary.to}`,
        membershipCollectedPkr: summary.membership.collected,
        posRevenuePkr: summary.pos.revenue,
        totalRevenuePkr: summary.revenue,
        expensesPkr: summary.expenses.total,
        netPkr: summary.net,
        refundsPkr: summary.refunds.total,
        byPaymentType: summary.byGroup,
        outstandingPkr: summary.outstanding.total,
      };
    }
    default:
      return { error: 'Unknown tool' };
  }
}

export function pickTool(question) {
  const q = question.toLowerCase();
  if (/\bgs-?\d/.test(q) || /\b(find|search|look ?up|who is|named|called|details (of|for|about)|info(rmation)? (on|about))\b/.test(q)) {
    return 'search_members';
  }
  if (/inactive|not (been )?(visit|com)|haven'?t (visit|come|been)|absent|missing|stopped coming/.test(q)) return 'get_inactive_members';
  if (/\bexpired\b|lapsed/.test(q)) return 'get_expired_members';
  if (/expense|profit|\bnet\b|pos\b|shop|cash (vs|versus)|payment method|by method|breakdown/.test(q)) return 'get_finance_summary';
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
