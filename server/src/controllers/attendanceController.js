import { Attendance, Gym, Member } from '../models/index.js';
import { checkInEligibility } from '../services/membershipService.js';

async function canOverride(req) {
  if (req.user.role === 'owner') return true;
  const gym = await Gym.findById(req.gymId).select('staffCanOverrideCheckIn');
  return Boolean(gym?.staffCanOverrideCheckIn);
}
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { escapeRegex, parsePagination } from '../middleware/validate.js';
import { logActivity } from '../services/activity.js';
import { addDays, dateKey, startOfDay, startOfMonth, endOfMonth } from '../utils/dates.js';

export const checkIn = asyncHandler(async (req, res) => {
  const { memberId, qrCode } = req.body || {};
  let member;
  if (memberId) {
    member = await Member.findOne({ _id: memberId, gym: req.gymId });
  } else if (qrCode) {
    const match = String(qrCode).trim().match(/^GYMSMART:([A-Z0-9-]{1,40})$/i);
    if (!match) throw new AppError('Invalid member QR code', 400);
    member = await Member.findOne({ gym: req.gymId, memberCode: match[1] });
  } else {
    throw new AppError('Member or member QR code is required', 400);
  }
  if (!member || member.membershipStatus === 'archived') {
    throw new AppError('Member not found', 404);
  }

  // Scanning the same QR again the same day checks the member out.
  const today = await Attendance.findOne({ gym: req.gymId, member: member._id, dateKey: dateKey() });
  if (today && qrCode && !memberId) {
    if (today.checkOutAt) throw new AppError(`${member.fullName} has already checked in and out today`, 409);
    const minutes = (Date.now() - today.checkInAt.getTime()) / 60000;
    if (minutes < 1) throw new AppError(`${member.fullName} just checked in. Scan again when leaving to check out.`, 409);
    const out = await Attendance.findOneAndUpdate(
      { _id: today._id, checkOutAt: null },
      { $set: { checkOutAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!out) throw new AppError(`${member.fullName} has already checked out today`, 409);
    await logActivity(req.gymId, req.user._id, 'Check-out', 'Attendance', out._id, { member: member.fullName });
    const populated = await out.populate('member', 'fullName memberCode');
    return res.json({ ...populated.toObject(), action: 'check_out', minutesInside: Math.round(minutes) });
  }

  // Only members with an active (and not frozen) membership may check in. An owner, or staff if
  // the gym allows it, can override with a recorded reason.
  const eligibility = await checkInEligibility(req.gymId, member);
  const { override, overrideReason } = req.body || {};
  let overrideRecord = null;
  if (!eligibility.allowed) {
    if (override !== true) {
      return res.status(403).json({
        message: `${member.fullName}: ${eligibility.message}`,
        code: 'membership_inactive',
        status: eligibility.status,
        canOverride: await canOverride(req),
        member: { _id: member._id, fullName: member.fullName, memberCode: member.memberCode },
      });
    }
    if (!(await canOverride(req))) {
      throw new AppError('Only the gym owner can allow a check-in for an inactive membership', 403);
    }
    const reason = typeof overrideReason === 'string' ? overrideReason.trim().slice(0, 300) : '';
    if (reason.length < 3) throw new AppError('A reason is required to override the check-in restriction', 400);
    overrideRecord = { override: true, overrideReason: reason, overrideStatus: eligibility.status };
  }

  const key = dateKey();
  const existing = await Attendance.findOne({ gym: req.gymId, member: member._id, dateKey: key });
  if (existing) {
    throw new AppError('This member is already checked in today', 409);
  }

  let record;
  try {
    record = await Attendance.create({
      gym: req.gymId,
      member: member._id,
      checkInAt: new Date(),
      dateKey: key,
      checkedInBy: req.user._id,
      ...(overrideRecord || {}),
    });
  } catch (error) {
    if (error.code === 11000) throw new AppError('This member is already checked in today', 409);
    throw error;
  }
  await logActivity(
    req.gymId,
    req.user._id,
    overrideRecord ? 'Check-in (override)' : 'Check-in',
    'Attendance',
    record._id,
    { member: member.fullName, ...(overrideRecord ? { reason: overrideRecord.overrideReason, status: overrideRecord.overrideStatus } : {}) }
  );
  const populated = await record.populate('member', 'fullName memberCode');
  res.status(201).json({ ...populated.toObject(), action: 'check_in', warnings: eligibility.warnings || [] });
});

export const checkOut = asyncHandler(async (req, res) => {
  const record = await Attendance.findOne({ _id: req.params.id, gym: req.gymId });
  if (!record) throw new AppError('Attendance record not found', 404);
  if (record.checkOutAt) throw new AppError('Already checked out', 400);
  record.checkOutAt = new Date();
  await record.save();
  res.json(await record.populate('member', 'fullName memberCode'));
});

export const listAttendance = asyncHandler(async (req, res) => {
  const { date, q } = req.query;
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
  const filter = { gym: req.gymId };
  if (date) filter.dateKey = date;
  else filter.dateKey = dateKey();

  if (q) {
    const safeQ = escapeRegex(q);
    const members = await Member.find({
      gym: req.gymId,
      $or: [
        { fullName: { $regex: safeQ, $options: 'i' } },
        { memberCode: { $regex: safeQ, $options: 'i' } },
        { phone: { $regex: safeQ, $options: 'i' } },
      ],
    }).select('_id');
    filter.member = { $in: members.map((m) => m._id) };
  }

  const [items, total] = await Promise.all([
    Attendance.find(filter)
      .populate('member', 'fullName memberCode phone')
      .sort({ checkInAt: -1 })
      .skip(skip)
      .limit(limit),
    Attendance.countDocuments(filter),
  ]);

  res.json({ items, total, page, pages: Math.ceil(total / limit) || 1 });
});

export const attendanceStats = asyncHandler(async (req, res) => {
  const today = startOfDay();
  const week = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = addDays(today, -i);
    const key = dateKey(d);
    const count = await Attendance.countDocuments({ gym: req.gymId, dateKey: key });
    week.push({ day: d.toLocaleString('en-PK', { weekday: 'short', timeZone: 'Asia/Karachi' }), count, dateKey: key });
  }
  const monthCount = await Attendance.countDocuments({
    gym: req.gymId,
    checkInAt: { $gte: startOfMonth(), $lte: endOfMonth() },
  });
  res.json({ week, monthCount, today: week[week.length - 1]?.count || 0 });
});
