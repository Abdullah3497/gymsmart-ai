import { Member, Attendance, Payment, ActivityLog, FollowUp } from '../models/index.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { syncExpiredMemberships } from '../services/membershipService.js';
import { outstandingSummary } from '../services/paymentLedger.js';
import { trainerDashboardStats } from '../services/trainers.js';
import {
  addGymDays,
  addDays,
  dateKey,
  endOfMonth,
  startOfGymDay,
  startOfDay,
  startOfMonth,
} from '../utils/dates.js';

export const overview = asyncHandler(async (req, res) => {
  const gymId = req.gymId;
  await syncExpiredMemberships(gymId);

  const today = startOfDay();
  const expiryToday = startOfGymDay();
  const expirySoon = addGymDays(expiryToday, 8);
  const monthStart = startOfMonth();
  const monthEnd = endOfMonth();
  const todayKey = dateKey();

  const [
    totalMembers,
    activeMemberships,
    expiredMemberships,
    expiringSoon,
    todaysAttendance,
    monthlyRevenueAgg,
    pending,
    recentMembers,
    upcomingRenewals,
    recentActivity,
    statusGroups,
  ] = await Promise.all([
    Member.countDocuments({ gym: gymId, membershipStatus: { $ne: 'archived' } }),
    Member.countDocuments({ gym: gymId, membershipStatus: 'active' }),
    Member.countDocuments({ gym: gymId, membershipStatus: 'expired' }),
    Member.countDocuments({
      gym: gymId,
      membershipStatus: { $ne: 'archived' },
      membershipExpiryDate: { $gte: expiryToday, $lt: expirySoon },
    }),
    Attendance.countDocuments({ gym: gymId, dateKey: todayKey }),
    Payment.aggregate([
      {
        $match: {
          gym: gymId,
          voidedAt: null,
          paidAt: { $gte: monthStart, $lte: monthEnd },
        },
      },
      { $group: { _id: null, total: { $sum: '$amountPaid' } } },
    ]),
    outstandingSummary(gymId),
    Member.find({ gym: gymId, membershipStatus: { $ne: 'archived' } })
      .sort({ createdAt: -1 })
      .limit(6)
      .select('fullName memberCode membershipStatus createdAt joiningDate'),
    Member.find({
      gym: gymId,
      membershipStatus: { $ne: 'archived' },
      membershipExpiryDate: { $gte: expiryToday, $lt: expirySoon },
    })
      .populate('currentPlan', 'name pricePkr')
      .sort({ membershipExpiryDate: 1 })
      .limit(8),
    ActivityLog.find({ gym: gymId }).sort({ createdAt: -1 }).limit(8).populate('user', 'name'),
    Member.aggregate([
      { $match: { gym: gymId, membershipStatus: { $ne: 'archived' } } },
      { $group: { _id: '$membershipStatus', count: { $sum: 1 } } },
    ]),
  ]);

  const monthlyCollected = monthlyRevenueAgg[0]?.total || 0;
  const revenueChart = [];
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date();
    d.setMonth(d.getMonth() - i, 15); // mid-month anchor: immune to timezone offsets
    const start = startOfMonth(d);
    const end = endOfMonth(d);
    const [agg] = await Payment.aggregate([
      { $match: { gym: gymId, voidedAt: null, paidAt: { $gte: start, $lte: end } } },
      { $group: { _id: null, total: { $sum: '$amountPaid' } } },
    ]);
    revenueChart.push({
      month: start.toLocaleString('en-PK', { month: 'short', timeZone: 'Asia/Karachi' }),
      revenue: agg?.total || 0,
    });
  }

  const attendanceChart = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = addDays(today, -i);
    const key = dateKey(d);
    const count = await Attendance.countDocuments({ gym: gymId, dateKey: key });
    attendanceChart.push({
      day: d.toLocaleString('en-PK', { weekday: 'short', timeZone: 'Asia/Karachi' }),
      count,
    });
  }

  const followUpsNeeded = await FollowUp.countDocuments({
    gym: gymId,
    status: { $in: ['draft', 'approved'] },
    outcome: 'pending',
  });

  const canFinance =
    req.user.role === 'owner' || req.user.permissions?.payments || req.user.permissions?.reports;
  const canTrainers = req.user.role === 'owner' || Boolean(req.user.permissions?.trainers);
  const trainerStats = canTrainers ? await trainerDashboardStats(gymId) : null;

  res.json({
    stats: {
      totalMembers,
      activeMemberships,
      expiredMemberships,
      expiringSoon,
      todaysAttendance,
      monthlyCollected: canFinance ? monthlyCollected : null,
      pendingOutstanding: canFinance ? pending.total || 0 : null,
      pendingCount: canFinance ? pending.count || 0 : null,
      followUpsNeeded,
    },
    canFinance,
    trainerStats,
    revenueChart: canFinance ? revenueChart : [],
    attendanceChart,
    membershipDistribution: statusGroups.map((g) => ({
      name: g._id,
      value: g.count,
    })),
    upcomingRenewals,
    recentMembers,
    recentActivity,
  });
});
