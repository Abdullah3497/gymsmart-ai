import mongoose from 'mongoose';
import {
  BLOCKING_SESSION_STATUSES,
  Member,
  Trainer,
  TrainerAssignment,
  TrainerAttendance,
  TrainingSession,
} from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import {
  addGymDays,
  endOfGymDay,
  gymDateKey,
  gymMinutesOfDay,
  gymWeekday,
  parseTimeOfDay,
  startOfGymDay,
} from '../utils/dates.js';

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MIN_SESSION_MINUTES = 15;
export const MAX_SESSION_MINUTES = 240;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function assertObjectId(value, label) {
  if (!mongoose.isValidObjectId(value)) throw new AppError(`${label} not found`, 404);
  return new mongoose.Types.ObjectId(String(value));
}

function cleanText(value, label, max) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new AppError(`${label} must be text`, 400);
  const text = value.trim();
  if (text.length > max) throw new AppError(`${label} must be ${max} characters or fewer`, 400);
  return text;
}

function cleanPhone(value) {
  const text = cleanText(value, 'Phone', 20);
  const digits = text.replace(/\D/g, '');
  if (!/^\+?[\d\s-]+$/.test(text) || digits.length < 10 || digits.length > 13) {
    throw new AppError('Enter a valid phone number (10 to 13 digits)', 400);
  }
  return text;
}

function cleanPhotoUrl(value) {
  const text = cleanText(value, 'Photo URL', 500);
  if (!text) return '';
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new AppError('Photo URL must be a full http(s) link', 400);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new AppError('Photo URL must be a full http(s) link', 400);
  }
  return url.toString();
}

/** Validated, sorted weekly working windows. Throws on overlaps or bad times. */
export function cleanAvailability(value) {
  if (!Array.isArray(value)) throw new AppError('Availability must be a list of working hours', 400);
  if (value.length > 21) throw new AppError('Too many availability windows (21 at most)', 400);
  const windows = value.map((slot) => {
    const day = Number(slot?.day);
    if (!Number.isInteger(day) || day < 0 || day > 6) throw new AppError('Availability day must be 0 (Sunday) to 6 (Saturday)', 400);
    let start;
    let end;
    try {
      start = parseTimeOfDay(slot.start);
      end = parseTimeOfDay(slot.end);
    } catch {
      throw new AppError('Availability times must be HH:MM (24-hour)', 400);
    }
    if (end <= start) throw new AppError(`${WEEKDAYS[day]}: end time must be after start time`, 400);
    if (end - start < MIN_SESSION_MINUTES) throw new AppError(`${WEEKDAYS[day]}: a window must be at least ${MIN_SESSION_MINUTES} minutes`, 400);
    return { day, start: slot.start, end: slot.end, startMin: start, endMin: end };
  });
  windows.sort((a, b) => a.day - b.day || a.startMin - b.startMin);
  for (let i = 1; i < windows.length; i += 1) {
    if (windows[i].day === windows[i - 1].day && windows[i].startMin < windows[i - 1].endMin) {
      throw new AppError(`${WEEKDAYS[windows[i].day]}: working hours overlap`, 400);
    }
  }
  return windows.map(({ day, start, end }) => ({ day, start, end }));
}

/** Trainer fields from a request body. `partial` = only the fields present (for updates). */
export function cleanTrainerInput(body, { partial = false } = {}) {
  if (!body || typeof body !== 'object') throw new AppError('Trainer details are required', 400);
  const out = {};
  const has = (key) => body[key] !== undefined;
  if (!partial || has('name')) {
    const name = cleanText(body.name, 'Name', 80);
    if (name.length < 2) throw new AppError('Trainer name is required (at least 2 characters)', 400);
    out.name = name;
  }
  if (!partial || has('phone')) out.phone = cleanPhone(body.phone);
  if (has('email')) {
    const email = cleanText(body.email, 'Email', 120).toLowerCase();
    if (email && !EMAIL_RE.test(email)) throw new AppError('Enter a valid email address', 400);
    out.email = email;
  }
  if (has('photoUrl')) out.photoUrl = cleanPhotoUrl(body.photoUrl);
  if (has('specialization')) out.specialization = cleanText(body.specialization, 'Specialization', 120);
  if (has('qualifications')) out.qualifications = cleanText(body.qualifications, 'Qualifications', 500);
  if (has('bio')) out.bio = cleanText(body.bio, 'Public bio', 600);
  if (has('experienceYears')) {
    const years = Number(body.experienceYears);
    if (!Number.isInteger(years) || years < 0 || years > 60) throw new AppError('Experience must be a whole number of years (0 to 60)', 400);
    out.experienceYears = years;
  }
  if (!partial || has('joiningDate')) {
    try {
      out.joiningDate = startOfGymDay(body.joiningDate || new Date());
    } catch {
      throw new AppError('Joining date must be YYYY-MM-DD', 400);
    }
  }
  if (has('status')) {
    if (!['active', 'inactive'].includes(body.status)) throw new AppError('Status must be active or inactive', 400);
    out.status = body.status;
  }
  if (has('showOnPublicPage')) out.showOnPublicPage = Boolean(body.showOnPublicPage);
  if (has('availability')) out.availability = cleanAvailability(body.availability);
  return out;
}

export async function findTrainer(gymId, trainerId, { includeArchived = false } = {}) {
  const id = assertObjectId(trainerId, 'Trainer');
  const trainer = await Trainer.findOne({ _id: id, gym: gymId, ...(includeArchived ? {} : { archivedAt: null }) });
  if (!trainer) throw new AppError('Trainer not found', 404);
  return trainer;
}

export async function findMemberForTraining(gymId, memberId) {
  const id = assertObjectId(memberId, 'Member');
  const member = await Member.findOne({ _id: id, gym: gymId }).select('fullName memberCode membershipStatus phone');
  if (!member) throw new AppError('Member not found', 404);
  return member;
}

export function assertBookableTrainer(trainer) {
  if (trainer.archivedAt) throw new AppError('This trainer is archived', 409);
  if (trainer.status !== 'active') throw new AppError(`${trainer.name} is inactive and cannot take new members or sessions`, 409);
}

function assertTrainableMember(member) {
  if (member.membershipStatus === 'archived') throw new AppError('Archived members cannot be assigned trainers or sessions', 409);
}

const timeLabel = (date) =>
  new Date(date).toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Karachi' });
const dayLabel = (date) =>
  new Date(date).toLocaleDateString('en-PK', { day: 'numeric', month: 'short', timeZone: 'Asia/Karachi' });

/** Session start/end from { date, time, durationMinutes } in Pakistan time. */
export function sessionWindow({ date, time, durationMinutes }) {
  const duration = Number(durationMinutes);
  if (!Number.isInteger(duration) || duration < MIN_SESSION_MINUTES || duration > MAX_SESSION_MINUTES || duration % 5 !== 0) {
    throw new AppError(`Duration must be ${MIN_SESSION_MINUTES} to ${MAX_SESSION_MINUTES} minutes, in steps of 5`, 400);
  }
  let startAt;
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date ?? ''))) throw new RangeError('bad date');
    startAt = new Date(startOfGymDay(String(date)).getTime() + parseTimeOfDay(time) * 60000);
  } catch {
    throw new AppError('Choose a valid date (YYYY-MM-DD) and time (HH:MM)', 400);
  }
  if (gymMinutesOfDay(startAt) + duration > 24 * 60) throw new AppError('A session must end on the same day', 400);
  return { startAt, endAt: new Date(startAt.getTime() + duration * 60000), durationMinutes: duration };
}

/** Refuses a session outside the trainer's working hours (when the trainer has any set). */
export function assertWithinAvailability(trainer, startAt, durationMinutes) {
  if (!trainer.availability?.length) return;
  const day = gymWeekday(startAt);
  const start = gymMinutesOfDay(startAt);
  const end = start + durationMinutes;
  const fits = trainer.availability.some(
    (w) => w.day === day && parseTimeOfDay(w.start) <= start && parseTimeOfDay(w.end) >= end
  );
  if (!fits) {
    const today = trainer.availability.filter((w) => w.day === day).map((w) => `${w.start}–${w.end}`);
    throw new AppError(
      today.length
        ? `${trainer.name} works ${today.join(', ')} on ${WEEKDAYS[day]}s. Choose a time inside those hours.`
        : `${trainer.name} does not work on ${WEEKDAYS[day]}s.`,
      409
    );
  }
}

/** First session that overlaps [startAt, endAt) for this trainer or member, or null. */
export async function findSessionConflict(gymId, { trainerId, memberId, startAt, endAt, excludeId = null }) {
  return TrainingSession.findOne({
    gym: gymId,
    status: { $in: BLOCKING_SESSION_STATUSES },
    startAt: { $lt: endAt },
    endAt: { $gt: startAt },
    $or: [{ trainer: trainerId }, { member: memberId }],
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  })
    .populate('trainer', 'name')
    .populate('member', 'fullName')
    .sort({ startAt: 1 });
}

export function conflictError(conflict, trainerId) {
  const who =
    conflict.trainer?._id?.toString() === trainerId.toString()
      ? `${conflict.trainer?.name || 'This trainer'} already has a session`
      : `${conflict.member?.fullName || 'This member'} already has a session`;
  return new AppError(
    `${who} on ${dayLabel(conflict.startAt)} from ${timeLabel(conflict.startAt)} to ${timeLabel(conflict.endAt)}. Choose another time.`,
    409
  );
}

/** Ends a member's current trainer assignment. Returns the ended record or null. */
export async function endActiveAssignment(gymId, memberId, { reason, userId = null, now = new Date() }) {
  return TrainerAssignment.findOneAndUpdate(
    { gym: gymId, member: memberId, active: true },
    { $set: { active: false, endedAt: now, endedBy: userId, endReason: reason } },
    { returnDocument: 'after' }
  );
}

/** Member archived: end the trainer assignment and cancel future sessions. */
export async function releaseArchivedMember(gymId, memberId, userId) {
  const now = new Date();
  await Promise.all([
    endActiveAssignment(gymId, memberId, { reason: 'member_archived', userId, now }),
    TrainingSession.updateMany(
      { gym: gymId, member: memberId, status: 'scheduled', startAt: { $gte: now } },
      { $set: { status: 'cancelled', cancelledAt: now, cancelledBy: userId, cancelReason: 'Member archived' } }
    ),
  ]);
}

export async function deleteMemberTrainingRecords(gymId, memberId) {
  await Promise.all([
    TrainerAssignment.deleteMany({ gym: gymId, member: memberId }),
    TrainingSession.deleteMany({ gym: gymId, member: memberId }),
  ]);
}

/** Inclusive Pakistan-day range from ?from&to (default: this month), at most 366 days. */
export function parseDayRange(query = {}, { maxDays = 366 } = {}) {
  let from;
  let to;
  try {
    const today = startOfGymDay();
    from = query.from ? startOfGymDay(String(query.from)) : startOfGymDay(`${gymDateKey(today).slice(0, 8)}01`);
    to = query.to ? startOfGymDay(String(query.to)) : today;
  } catch {
    throw new AppError('Dates must be YYYY-MM-DD', 400);
  }
  if (to < from) throw new AppError('The end date must be on or after the start date', 400);
  const days = Math.round((to - from) / 86400000) + 1;
  if (days > maxDays) throw new AppError(`Choose a range of ${maxDays} days or fewer`, 400);
  return { from, to, end: endOfGymDay(to), days };
}

/** Pakistan month from ?month=YYYY-MM (default: this month). */
export function parseMonth(value) {
  const key = value ? String(value) : gymDateKey().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) throw new AppError('Month must be YYYY-MM', 400);
  const from = startOfGymDay(`${key}-01`);
  const [year, month] = key.split('-').map(Number);
  const nextKey = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  const end = new Date(startOfGymDay(nextKey).getTime() - 1);
  return { month: key, from, end, fromKey: `${key}-01`, toKey: gymDateKey(end) };
}

/** Days present, hours and per-day records for one trainer's attendance list. */
export function summarizeAttendance(records) {
  let totalMinutes = 0;
  let openDays = 0;
  for (const r of records) {
    if (r.checkOutAt) totalMinutes += Math.max(0, Math.round((new Date(r.checkOutAt) - new Date(r.checkInAt)) / 60000));
    else openDays += 1;
  }
  const closedDays = records.length - openDays;
  return {
    daysPresent: records.length,
    totalMinutes,
    totalHours: Math.round((totalMinutes / 60) * 10) / 10,
    averageMinutesPerDay: closedDays ? Math.round(totalMinutes / closedDays) : 0,
    daysWithoutCheckOut: openDays,
  };
}

/** Counts by status for sessions matching a filter. */
export async function sessionStatusCounts(match) {
  const rows = await TrainingSession.aggregate([{ $match: match }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
  const counts = { scheduled: 0, completed: 0, cancelled: 0, missed: 0 };
  for (const r of rows) counts[r._id] = r.n;
  counts.total = counts.scheduled + counts.completed + counts.cancelled + counts.missed;
  return counts;
}

/** Trainer figures for the main dashboard. */
export async function trainerDashboardStats(gymId) {
  const today = startOfGymDay();
  const [totalTrainers, activeTrainers, membersWithTrainer, todaySessions, checkedInToday] = await Promise.all([
    Trainer.countDocuments({ gym: gymId, archivedAt: null }),
    Trainer.countDocuments({ gym: gymId, archivedAt: null, status: 'active' }),
    TrainerAssignment.countDocuments({ gym: gymId, active: true }),
    sessionStatusCounts({ gym: gymId, startAt: { $gte: today, $lte: endOfGymDay(today) } }),
    TrainerAttendance.countDocuments({ gym: gymId, dateKey: gymDateKey(today) }),
  ]);
  return { totalTrainers, activeTrainers, membersWithTrainer, todaySessions, checkedInToday };
}

/** Per-trainer activity for a date range: members, sessions by status, attendance. */
export async function trainerActivityReport(gymId, { from, to, end }) {
  const trainers = await Trainer.find({ gym: gymId, $or: [{ archivedAt: null }, { archivedAt: { $gte: from } }] })
    .select('name status archivedAt specialization')
    .sort({ name: 1 })
    .lean();
  const ids = trainers.map((t) => t._id);
  const [sessionRows, attendance, assignments] = await Promise.all([
    TrainingSession.aggregate([
      { $match: { gym: gymId, trainer: { $in: ids }, startAt: { $gte: from, $lte: end } } },
      { $group: { _id: { trainer: '$trainer', status: '$status' }, n: { $sum: 1 }, minutes: { $sum: '$durationMinutes' } } },
    ]),
    TrainerAttendance.find({ gym: gymId, trainer: { $in: ids }, dateKey: { $gte: gymDateKey(from), $lte: gymDateKey(to) } })
      .select('trainer checkInAt checkOutAt')
      .lean(),
    TrainerAssignment.aggregate([
      { $match: { gym: gymId, trainer: { $in: ids }, active: true } },
      { $group: { _id: '$trainer', n: { $sum: 1 } } },
    ]),
  ]);
  const byTrainer = new Map(trainers.map((t) => [t._id.toString(), {
    trainerId: t._id,
    name: t.name,
    specialization: t.specialization || '',
    status: t.archivedAt ? 'archived' : t.status,
    assignedMembers: 0,
    sessions: { scheduled: 0, completed: 0, cancelled: 0, missed: 0, total: 0 },
    completedMinutes: 0,
    attendanceRecords: [],
  }]));
  for (const r of sessionRows) {
    const row = byTrainer.get(r._id.trainer.toString());
    row.sessions[r._id.status] = r.n;
    row.sessions.total += r.n;
    if (r._id.status === 'completed') row.completedMinutes = r.minutes;
  }
  for (const a of attendance) byTrainer.get(a.trainer.toString()).attendanceRecords.push(a);
  for (const a of assignments) byTrainer.get(a._id.toString()).assignedMembers = a.n;
  const rows = [...byTrainer.values()].map(({ attendanceRecords, ...row }) => {
    const done = row.sessions.completed + row.sessions.missed;
    return {
      ...row,
      attendance: summarizeAttendance(attendanceRecords),
      completionRatePercent: done ? Math.round((row.sessions.completed / done) * 100) : null,
    };
  });
  const totals = rows.reduce(
    (t, r) => {
      for (const k of ['scheduled', 'completed', 'cancelled', 'missed', 'total']) t.sessions[k] += r.sessions[k];
      t.assignedMembers += r.assignedMembers;
      t.attendanceDays += r.attendance.daysPresent;
      t.attendanceHours = Math.round((t.attendanceHours + r.attendance.totalHours) * 10) / 10;
      return t;
    },
    { sessions: { scheduled: 0, completed: 0, cancelled: 0, missed: 0, total: 0 }, assignedMembers: 0, attendanceDays: 0, attendanceHours: 0 }
  );
  return { from: gymDateKey(from), to: gymDateKey(to), trainers: rows, totals };
}

export { addGymDays };

/**
 * What a member sees about their training in the portal: their trainer (public profile fields only)
 * and their sessions. Staff notes and cancellation reasons are internal and are not included.
 */
export async function memberTrainingForPortal(gymId, memberId, now = new Date()) {
  const sessionFields = 'startAt endAt durationMinutes status trainer';
  const [assignment, upcomingSessions, recentSessions] = await Promise.all([
    TrainerAssignment.findOne({ gym: gymId, member: memberId, active: true })
      .select('trainer startedAt')
      .populate('trainer', 'name photoUrl specialization qualifications experienceYears bio')
      .lean(),
    TrainingSession.find({ gym: gymId, member: memberId, status: 'scheduled', endAt: { $gte: now } })
      .select(sessionFields)
      .populate('trainer', 'name')
      .sort({ startAt: 1 })
      .limit(10)
      .lean(),
    TrainingSession.find({ gym: gymId, member: memberId, $or: [{ status: { $ne: 'scheduled' } }, { endAt: { $lt: now } }] })
      .select(sessionFields)
      .populate('trainer', 'name')
      .sort({ startAt: -1 })
      .limit(10)
      .lean(),
  ]);
  const shape = (s) => ({
    _id: s._id,
    startAt: s.startAt,
    endAt: s.endAt,
    durationMinutes: s.durationMinutes,
    status: s.status,
    trainerName: s.trainer?.name || '',
  });
  return {
    trainer: assignment?.trainer ? { ...assignment.trainer, since: assignment.startedAt } : null,
    upcomingSessions: upcomingSessions.map(shape),
    recentSessions: recentSessions.map(shape),
  };
}
