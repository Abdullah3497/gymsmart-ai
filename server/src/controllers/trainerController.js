import {
  Member,
  Trainer,
  TrainerAssignment,
  TrainerAttendance,
  TrainingSession,
} from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { escapeRegex } from '../middleware/validate.js';
import { logActivity } from '../services/activity.js';
import { endOfGymDay, gymDateKey, startOfGymDay } from '../utils/dates.js';
import {
  assertBookableTrainer,
  assertObjectId,
  assertWithinAvailability,
  cleanTrainerInput,
  conflictError,
  endActiveAssignment,
  findMemberForTraining,
  findSessionConflict,
  findTrainer,
  parseDayRange,
  parseMonth,
  sessionStatusCounts,
  sessionWindow,
  summarizeAttendance,
  trainerActivityReport,
} from '../services/trainers.js';

const MEMBER_FIELDS = 'fullName memberCode membershipStatus phone photoUrl';
const SESSION_POPULATE = [
  { path: 'trainer', select: 'name photoUrl status archivedAt' },
  { path: 'member', select: 'fullName memberCode membershipStatus' },
  { path: 'scheduledBy', select: 'name' },
  { path: 'completedBy', select: 'name' },
  { path: 'cancelledBy', select: 'name' },
  { path: 'missedBy', select: 'name' },
];

function cleanReason(value, { required = false, label = 'A reason' } = {}) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length > 300) throw new AppError('Reason must be 300 characters or fewer', 400);
  if (required && text.length < 3) throw new AppError(`${label} is required`, 400);
  return text;
}

function cleanNotes(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new AppError('Notes must be text', 400);
  const text = value.trim();
  if (text.length > 1000) throw new AppError('Notes must be 1000 characters or fewer', 400);
  return text;
}

// ---------------------------------------------------------------- Trainers

export const listTrainers = asyncHandler(async (req, res) => {
  const { q, status = 'current', specialization } = req.query;
  const filter = { gym: req.gymId };
  if (status === 'archived') filter.archivedAt = { $ne: null };
  else if (status === 'all') {
    // no archive filter
  } else {
    filter.archivedAt = null;
    if (status === 'active' || status === 'inactive') filter.status = status;
    else if (status !== 'current') throw new AppError('Status filter must be current, active, inactive, archived or all', 400);
  }
  if (q && String(q).trim()) {
    const safe = escapeRegex(String(q).trim().slice(0, 60));
    filter.$or = [
      { name: { $regex: safe, $options: 'i' } },
      { phone: { $regex: safe, $options: 'i' } },
      { email: { $regex: safe, $options: 'i' } },
      { specialization: { $regex: safe, $options: 'i' } },
    ];
  }
  if (specialization && String(specialization).trim()) {
    filter.specialization = { $regex: escapeRegex(String(specialization).trim().slice(0, 60)), $options: 'i' };
  }
  const trainers = await Trainer.find(filter).sort({ status: 1, name: 1 }).limit(500).lean();
  const ids = trainers.map((t) => t._id);
  const today = startOfGymDay();
  const [assigned, todaySessions, attendance] = await Promise.all([
    TrainerAssignment.aggregate([
      { $match: { gym: req.gymId, trainer: { $in: ids }, active: true } },
      { $group: { _id: '$trainer', n: { $sum: 1 } } },
    ]),
    TrainingSession.aggregate([
      { $match: { gym: req.gymId, trainer: { $in: ids }, status: { $ne: 'cancelled' }, startAt: { $gte: today, $lte: endOfGymDay(today) } } },
      { $group: { _id: '$trainer', n: { $sum: 1 } } },
    ]),
    TrainerAttendance.find({ gym: req.gymId, trainer: { $in: ids }, dateKey: gymDateKey(today) }).select('trainer checkInAt checkOutAt').lean(),
  ]);
  const count = (rows) => new Map(rows.map((r) => [r._id.toString(), r.n]));
  const assignedBy = count(assigned);
  const sessionsBy = count(todaySessions);
  const attendanceBy = new Map(attendance.map((a) => [a.trainer.toString(), a]));
  const specializations = await Trainer.distinct('specialization', { gym: req.gymId, archivedAt: null, specialization: { $ne: '' } });
  res.json({
    trainers: trainers.map((t) => ({
      ...t,
      assignedMembers: assignedBy.get(t._id.toString()) || 0,
      todaySessions: sessionsBy.get(t._id.toString()) || 0,
      todayAttendance: attendanceBy.get(t._id.toString()) || null,
    })),
    specializations: specializations.sort((a, b) => a.localeCompare(b)),
  });
});

export const createTrainer = asyncHandler(async (req, res) => {
  const input = cleanTrainerInput(req.body);
  const trainer = await Trainer.create({ ...input, gym: req.gymId, createdBy: req.user._id });
  await logActivity(req.gymId, req.user._id, 'Added trainer', 'Trainer', trainer._id, { name: trainer.name });
  res.status(201).json(trainer);
});

export const getTrainer = asyncHandler(async (req, res) => {
  const trainer = await findTrainer(req.gymId, req.params.id, { includeArchived: true });
  const now = new Date();
  const [assignedMembers, assignmentHistory, sessionCounts, upcomingSessions, recentSessions, todayAttendance] = await Promise.all([
    TrainerAssignment.find({ gym: req.gymId, trainer: trainer._id, active: true })
      .populate('member', MEMBER_FIELDS)
      .sort({ startedAt: -1 })
      .lean(),
    TrainerAssignment.find({ gym: req.gymId, trainer: trainer._id, active: false })
      .populate('member', 'fullName memberCode')
      .populate('endedBy', 'name')
      .sort({ endedAt: -1 })
      .limit(50)
      .lean(),
    sessionStatusCounts({ gym: req.gymId, trainer: trainer._id }),
    TrainingSession.find({ gym: req.gymId, trainer: trainer._id, status: 'scheduled', startAt: { $gte: startOfGymDay(now) } })
      .populate(SESSION_POPULATE)
      .sort({ startAt: 1 })
      .limit(30)
      .lean(),
    TrainingSession.find({
      gym: req.gymId,
      trainer: trainer._id,
      $or: [{ status: { $ne: 'scheduled' } }, { startAt: { $lt: startOfGymDay(now) } }],
    })
      .populate(SESSION_POPULATE)
      .sort({ startAt: -1 })
      .limit(50)
      .lean(),
    TrainerAttendance.findOne({ gym: req.gymId, trainer: trainer._id, dateKey: gymDateKey(now) }).lean(),
  ]);
  res.json({ trainer, assignedMembers, assignmentHistory, sessionCounts, upcomingSessions, recentSessions, todayAttendance });
});

export const updateTrainer = asyncHandler(async (req, res) => {
  const trainer = await findTrainer(req.gymId, req.params.id);
  const input = cleanTrainerInput(req.body, { partial: true });
  if (!Object.keys(input).length) throw new AppError('Nothing to update', 400);
  Object.assign(trainer, input);
  await trainer.save();
  await logActivity(req.gymId, req.user._id, 'Updated trainer', 'Trainer', trainer._id, { fields: Object.keys(input) });
  res.json(trainer);
});

export const archiveTrainer = asyncHandler(async (req, res) => {
  const trainer = await findTrainer(req.gymId, req.params.id);
  const upcoming = await TrainingSession.countDocuments({
    gym: req.gymId,
    trainer: trainer._id,
    status: 'scheduled',
    startAt: { $gte: new Date() },
  });
  if (upcoming) {
    throw new AppError(
      `${trainer.name} has ${upcoming} upcoming session${upcoming === 1 ? '' : 's'}. Reschedule or cancel ${upcoming === 1 ? 'it' : 'them'} before archiving.`,
      409
    );
  }
  const now = new Date();
  const ended = await TrainerAssignment.updateMany(
    { gym: req.gymId, trainer: trainer._id, active: true },
    { $set: { active: false, endedAt: now, endedBy: req.user._id, endReason: 'trainer_archived' } }
  );
  trainer.archivedAt = now;
  trainer.archivedBy = req.user._id;
  trainer.showOnPublicPage = false;
  await trainer.save();
  await logActivity(req.gymId, req.user._id, 'Archived trainer', 'Trainer', trainer._id, { membersReleased: ended.modifiedCount });
  res.json({ trainer, membersReleased: ended.modifiedCount });
});

export const restoreTrainer = asyncHandler(async (req, res) => {
  const trainer = await findTrainer(req.gymId, req.params.id, { includeArchived: true });
  if (!trainer.archivedAt) throw new AppError('This trainer is not archived', 409);
  trainer.archivedAt = null;
  trainer.archivedBy = null;
  trainer.status = 'inactive';
  await trainer.save();
  await logActivity(req.gymId, req.user._id, 'Restored trainer', 'Trainer', trainer._id);
  res.json(trainer);
});

/**
 * Member picker for assigning and booking. Returns only what the picker needs (name, code, status),
 * so staff with the trainers permission but not the members permission see no other member data.
 */
export const memberOptions = asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  const filter = { gym: req.gymId, membershipStatus: { $ne: 'archived' } };
  if (q) {
    const safe = escapeRegex(q);
    filter.$or = [{ fullName: { $regex: safe, $options: 'i' } }, { memberCode: { $regex: `^${safe}`, $options: 'i' } }];
  }
  const members = await Member.find(filter).select('fullName memberCode membershipStatus').sort({ fullName: 1 }).limit(20).lean();
  res.json(members);
});

// ---------------------------------------------------------------- Assignments

export const getMemberTrainer = asyncHandler(async (req, res) => {
  const member = await findMemberForTraining(req.gymId, req.params.id);
  const now = new Date();
  const [current, history, upcomingSessions, recentSessions, sessionCounts] = await Promise.all([
    TrainerAssignment.findOne({ gym: req.gymId, member: member._id, active: true })
      .populate('trainer', 'name photoUrl phone specialization status archivedAt')
      .populate('assignedBy', 'name')
      .lean(),
    TrainerAssignment.find({ gym: req.gymId, member: member._id, active: false })
      .populate('trainer', 'name')
      .populate('assignedBy', 'name')
      .populate('endedBy', 'name')
      .sort({ endedAt: -1 })
      .limit(50)
      .lean(),
    TrainingSession.find({ gym: req.gymId, member: member._id, status: 'scheduled', startAt: { $gte: startOfGymDay(now) } })
      .populate(SESSION_POPULATE)
      .sort({ startAt: 1 })
      .limit(20)
      .lean(),
    TrainingSession.find({
      gym: req.gymId,
      member: member._id,
      $or: [{ status: { $ne: 'scheduled' } }, { startAt: { $lt: startOfGymDay(now) } }],
    })
      .populate(SESSION_POPULATE)
      .sort({ startAt: -1 })
      .limit(30)
      .lean(),
    sessionStatusCounts({ gym: req.gymId, member: member._id }),
  ]);
  res.json({ current, history, upcomingSessions, recentSessions, sessionCounts });
});

export const assignMemberTrainer = asyncHandler(async (req, res) => {
  const member = await findMemberForTraining(req.gymId, req.params.id);
  if (member.membershipStatus === 'archived') throw new AppError('Archived members cannot be assigned a trainer', 409);
  const trainer = await findTrainer(req.gymId, req.body?.trainerId);
  assertBookableTrainer(trainer);
  const notes = cleanReason(req.body?.notes);
  const existing = await TrainerAssignment.findOne({ gym: req.gymId, member: member._id, active: true });
  if (existing?.trainer.toString() === trainer._id.toString()) {
    throw new AppError(`${member.fullName} is already assigned to ${trainer.name}`, 409);
  }
  const now = new Date();
  if (existing) await endActiveAssignment(req.gymId, member._id, { reason: 'reassigned', userId: req.user._id, now });
  let assignment;
  try {
    assignment = await TrainerAssignment.create({
      gym: req.gymId,
      member: member._id,
      trainer: trainer._id,
      startedAt: now,
      assignedBy: req.user._id,
      notes,
    });
  } catch (error) {
    if (error?.code === 11000) throw new AppError('This member was just assigned a trainer by someone else. Refresh and try again.', 409);
    throw error;
  }
  await logActivity(req.gymId, req.user._id, existing ? 'Reassigned trainer' : 'Assigned trainer', 'Member', member._id, {
    trainer: trainer.name,
  });
  res.status(201).json(await assignment.populate('trainer', 'name photoUrl phone specialization status archivedAt'));
});

export const removeMemberTrainer = asyncHandler(async (req, res) => {
  const member = await findMemberForTraining(req.gymId, req.params.id);
  const ended = await endActiveAssignment(req.gymId, member._id, { reason: 'removed', userId: req.user._id });
  if (!ended) throw new AppError(`${member.fullName} has no assigned trainer`, 404);
  await logActivity(req.gymId, req.user._id, 'Removed trainer', 'Member', member._id);
  res.json({ message: 'Trainer removed', assignment: ended });
});

// ---------------------------------------------------------------- Sessions

export const listSessions = asyncHandler(async (req, res) => {
  const filter = { gym: req.gymId };
  if (req.query.trainerId) filter.trainer = assertObjectId(req.query.trainerId, 'Trainer');
  if (req.query.memberId) filter.member = assertObjectId(req.query.memberId, 'Member');
  if (req.query.status) {
    if (!['scheduled', 'completed', 'cancelled', 'missed'].includes(req.query.status)) throw new AppError('Unknown session status', 400);
    filter.status = req.query.status;
  }
  if (!req.query.from && !req.query.to && !filter.trainer && !filter.member) {
    throw new AppError('Choose a date range (from, to) or a trainer or member', 400);
  }
  let range = null;
  if (req.query.from || req.query.to) {
    range = parseDayRange({ from: req.query.from, to: req.query.to || req.query.from }, { maxDays: 62 });
    filter.startAt = { $gte: range.from, $lte: range.end };
  }
  const sessions = await TrainingSession.find(filter)
    .populate(SESSION_POPULATE)
    .sort({ startAt: range ? 1 : -1 })
    .limit(range ? 1000 : 100)
    .lean();
  res.json({ sessions, from: range && gymDateKey(range.from), to: range && gymDateKey(range.to) });
});

export const createSession = asyncHandler(async (req, res) => {
  const trainer = await findTrainer(req.gymId, req.body?.trainerId);
  assertBookableTrainer(trainer);
  const member = await findMemberForTraining(req.gymId, req.body?.memberId);
  if (member.membershipStatus === 'archived') throw new AppError('Archived members cannot be booked', 409);
  const { startAt, endAt, durationMinutes } = sessionWindow(req.body || {});
  if (startAt <= new Date()) throw new AppError('Sessions must be scheduled for a future time', 400);
  assertWithinAvailability(trainer, startAt, durationMinutes);
  const notes = cleanNotes(req.body?.notes) || '';

  const slot = { trainerId: trainer._id, memberId: member._id, startAt, endAt };
  const conflict = await findSessionConflict(req.gymId, slot);
  if (conflict) throw conflictError(conflict, trainer._id);

  const session = await TrainingSession.create({
    gym: req.gymId,
    trainer: trainer._id,
    member: member._id,
    startAt,
    endAt,
    durationMinutes,
    notes,
    scheduledBy: req.user._id,
  });
  // Two bookings for the same slot can pass the check above at the same moment. Re-check now that
  // ours is saved: if anything overlaps, withdraw ours, so double bookings can never both stand.
  const raced = await findSessionConflict(req.gymId, { ...slot, excludeId: session._id });
  if (raced) {
    await TrainingSession.deleteOne({ _id: session._id, gym: req.gymId });
    throw conflictError(raced, trainer._id);
  }
  await logActivity(req.gymId, req.user._id, 'Scheduled training session', 'TrainingSession', session._id, {
    trainer: trainer.name,
    member: member.fullName,
  });
  res.status(201).json(await TrainingSession.findById(session._id).populate(SESSION_POPULATE));
});

async function loadSession(req) {
  const id = assertObjectId(req.params.id, 'Session');
  const session = await TrainingSession.findOne({ _id: id, gym: req.gymId });
  if (!session) throw new AppError('Session not found', 404);
  return session;
}

export const rescheduleSession = asyncHandler(async (req, res) => {
  const session = await loadSession(req);
  if (session.status !== 'scheduled') throw new AppError('Only scheduled sessions can be rescheduled', 409);
  const trainer = await findTrainer(req.gymId, session.trainer);
  assertBookableTrainer(trainer);
  const { startAt, endAt, durationMinutes } = sessionWindow({
    date: req.body?.date,
    time: req.body?.time,
    durationMinutes: req.body?.durationMinutes ?? session.durationMinutes,
  });
  if (startAt <= new Date()) throw new AppError('Sessions must be rescheduled to a future time', 400);
  if (startAt.getTime() === session.startAt.getTime() && durationMinutes === session.durationMinutes) {
    throw new AppError('Choose a different time or duration', 400);
  }
  assertWithinAvailability(trainer, startAt, durationMinutes);
  const slot = { trainerId: session.trainer, memberId: session.member, startAt, endAt, excludeId: session._id };
  const conflict = await findSessionConflict(req.gymId, slot);
  if (conflict) throw conflictError(conflict, session.trainer);

  const previous = { startAt: session.startAt, endAt: session.endAt, durationMinutes: session.durationMinutes };
  const updated = await TrainingSession.findOneAndUpdate(
    { _id: session._id, gym: req.gymId, status: 'scheduled', startAt: previous.startAt, endAt: previous.endAt },
    {
      $set: { startAt, endAt, durationMinutes },
      $push: { rescheduledFrom: { startAt: previous.startAt, endAt: previous.endAt, changedBy: req.user._id, changedAt: new Date() } },
    },
    { returnDocument: 'after' }
  );
  if (!updated) throw new AppError('This session was changed by someone else. Refresh and try again.', 409);
  const raced = await findSessionConflict(req.gymId, slot);
  if (raced) {
    await TrainingSession.updateOne(
      { _id: session._id, gym: req.gymId, startAt, endAt },
      { $set: previous, $pop: { rescheduledFrom: 1 } }
    );
    throw conflictError(raced, session.trainer);
  }
  await logActivity(req.gymId, req.user._id, 'Rescheduled training session', 'TrainingSession', session._id);
  res.json(await TrainingSession.findById(session._id).populate(SESSION_POPULATE));
});

function statusChange(kind) {
  return asyncHandler(async (req, res) => {
    const session = await loadSession(req);
    const now = new Date();
    const set = {};
    if (kind === 'cancel') {
      set.status = 'cancelled';
      set.cancelledAt = now;
      set.cancelledBy = req.user._id;
      set.cancelReason = cleanReason(req.body?.reason, { required: true, label: 'A cancellation reason' });
    } else {
      if (session.startAt > now) {
        throw new AppError(`A session can be marked ${kind === 'complete' ? 'completed' : 'missed'} only after it starts`, 409);
      }
      if (kind === 'complete') Object.assign(set, { status: 'completed', completedAt: now, completedBy: req.user._id });
      else Object.assign(set, { status: 'missed', missedAt: now, missedBy: req.user._id });
    }
    const notes = cleanNotes(req.body?.notes);
    if (notes !== undefined) set.notes = notes;
    const updated = await TrainingSession.findOneAndUpdate(
      { _id: session._id, gym: req.gymId, status: 'scheduled' },
      { $set: set },
      { returnDocument: 'after' }
    );
    if (!updated) throw new AppError(`This session is already ${session.status}. Only scheduled sessions can change status.`, 409);
    const verb = { cancel: 'Cancelled', complete: 'Completed', missed: 'Marked missed' }[kind];
    await logActivity(req.gymId, req.user._id, `${verb} training session`, 'TrainingSession', session._id);
    res.json(await TrainingSession.findById(session._id).populate(SESSION_POPULATE));
  });
}

export const completeSession = statusChange('complete');
export const markSessionMissed = statusChange('missed');
export const cancelSession = statusChange('cancel');

export const updateSessionNotes = asyncHandler(async (req, res) => {
  const session = await loadSession(req);
  const notes = cleanNotes(req.body?.notes);
  if (notes === undefined) throw new AppError('Notes are required', 400);
  session.notes = notes;
  await session.save();
  res.json(await TrainingSession.findById(session._id).populate(SESSION_POPULATE));
});

// ---------------------------------------------------------------- Trainer attendance

export const trainerCheckIn = asyncHandler(async (req, res) => {
  const trainer = await findTrainer(req.gymId, req.params.id);
  if (trainer.status !== 'active') throw new AppError(`${trainer.name} is inactive. Mark them active to record attendance.`, 409);
  const now = new Date();
  try {
    const record = await TrainerAttendance.create({
      gym: req.gymId,
      trainer: trainer._id,
      dateKey: gymDateKey(now),
      checkInAt: now,
      checkedInBy: req.user._id,
    });
    await logActivity(req.gymId, req.user._id, 'Trainer checked in', 'Trainer', trainer._id);
    res.status(201).json(record);
  } catch (error) {
    if (error?.code === 11000) throw new AppError(`${trainer.name} has already checked in today`, 409);
    throw error;
  }
});

export const trainerCheckOut = asyncHandler(async (req, res) => {
  const trainer = await findTrainer(req.gymId, req.params.id);
  const now = new Date();
  const record = await TrainerAttendance.findOneAndUpdate(
    { gym: req.gymId, trainer: trainer._id, dateKey: gymDateKey(now), checkOutAt: null },
    { $set: { checkOutAt: now, checkedOutBy: req.user._id } },
    { returnDocument: 'after' }
  );
  if (!record) {
    const today = await TrainerAttendance.exists({ gym: req.gymId, trainer: trainer._id, dateKey: gymDateKey(now) });
    throw new AppError(today ? `${trainer.name} has already checked out today` : `${trainer.name} has not checked in today`, 409);
  }
  await logActivity(req.gymId, req.user._id, 'Trainer checked out', 'Trainer', trainer._id);
  res.json(record);
});

export const dailyTrainerAttendance = asyncHandler(async (req, res) => {
  let key;
  try {
    key = gymDateKey(req.query.date ? String(req.query.date) : new Date());
  } catch {
    throw new AppError('Date must be YYYY-MM-DD', 400);
  }
  const [trainers, records] = await Promise.all([
    Trainer.find({ gym: req.gymId, archivedAt: null }).select('name photoUrl status specialization').sort({ name: 1 }).lean(),
    TrainerAttendance.find({ gym: req.gymId, dateKey: key })
      .populate('checkedInBy', 'name')
      .populate('checkedOutBy', 'name')
      .lean(),
  ]);
  const byTrainer = new Map(records.map((r) => [r.trainer.toString(), r]));
  res.json({
    date: key,
    isToday: key === gymDateKey(),
    trainers: trainers.map((t) => ({ trainer: t, record: byTrainer.get(t._id.toString()) || null })),
  });
});

export const trainerAttendanceHistory = asyncHandler(async (req, res) => {
  const trainer = await findTrainer(req.gymId, req.params.id, { includeArchived: true });
  const { month, fromKey, toKey } = parseMonth(req.query.month);
  const records = await TrainerAttendance.find({ gym: req.gymId, trainer: trainer._id, dateKey: { $gte: fromKey, $lte: toKey } })
    .populate('checkedInBy', 'name')
    .populate('checkedOutBy', 'name')
    .sort({ dateKey: -1 })
    .lean();
  res.json({ month, records, summary: summarizeAttendance(records) });
});

export const monthlyTrainerAttendance = asyncHandler(async (req, res) => {
  const { month, fromKey, toKey } = parseMonth(req.query.month);
  const [trainers, records] = await Promise.all([
    Trainer.find({ gym: req.gymId, archivedAt: null }).select('name status').sort({ name: 1 }).lean(),
    TrainerAttendance.find({ gym: req.gymId, dateKey: { $gte: fromKey, $lte: toKey } }).select('trainer checkInAt checkOutAt').lean(),
  ]);
  const byTrainer = new Map(trainers.map((t) => [t._id.toString(), []]));
  for (const r of records) byTrainer.get(r.trainer.toString())?.push(r);
  res.json({
    month,
    trainers: trainers.map((t) => ({ trainer: t, summary: summarizeAttendance(byTrainer.get(t._id.toString())) })),
  });
});

// ---------------------------------------------------------------- Reports

export const trainerReport = asyncHandler(async (req, res) => {
  res.json(await trainerActivityReport(req.gymId, parseDayRange(req.query)));
});
