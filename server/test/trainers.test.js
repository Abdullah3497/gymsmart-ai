import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'gymsmart-test-only-secret-not-for-production';
process.env.GEMINI_API_KEY = '';
process.env.CHATWOOT_CREDENTIAL_ENCRYPTION_KEY = randomUUID().replace(/-/g, '').repeat(2);

const { app } = await import('../src/index.js');
const { setGeminiModelFactory } = await import('../src/services/gemini.js');
const { Attendance, TrainerAssignment, TrainingSession, User } = await import('../src/models/index.js');
const { addGymDays, gymDateKey, gymWeekday, startOfGymDay } = await import('../src/utils/dates.js');
const TEST_DB_NAME = 'gymsmart_trainers_test';
let mongo;
let server;
let baseUrl;

before(async () => {
  mongo = await MongoMemoryServer.create({ instance: { dbName: TEST_DB_NAME } });
  await mongoose.connect(mongo.getUri(TEST_DB_NAME), { dbName: TEST_DB_NAME });
  assert.equal(mongoose.connection.name, TEST_DB_NAME);
  await Promise.all(Object.values(mongoose.connection.models).map((m) => m.init()));
  server = app.listen(0);
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
});

afterEach(() => {
  setGeminiModelFactory(null);
  process.env.GEMINI_API_KEY = '';
});

after(async () => {
  if (server) {
    server.close();
    await once(server, 'close');
  }
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

async function request(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}

async function registerOwner() {
  const suffix = randomUUID().slice(0, 8);
  const { status, data } = await request('/auth/register', {
    method: 'POST',
    body: { gymName: `Trainer Gym ${suffix}`, ownerName: 'Owner', email: `owner-${suffix}@gym.test`, password: 'Password123!' },
  });
  assert.equal(status, 201);
  return data;
}

async function createStaff(ownerToken, permissions) {
  const email = `staff-${randomUUID().slice(0, 8)}@gym.test`;
  const created = await request('/staff', {
    method: 'POST',
    token: ownerToken,
    body: { name: 'Front Desk', email, password: 'Password123!', ...(permissions ? { permissions } : {}) },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const login = await request('/auth/login', { method: 'POST', body: { email, password: 'Password123!' } });
  assert.equal(login.status, 200);
  return login.data.token;
}

let phoneSeq = 0;
const phone = () => `0301${String(2000000 + (phoneSeq += 1) + Math.floor(Math.random() * 700000)).slice(-7)}`;

async function addMember(token, fullName = 'Member') {
  const res = await request('/members', { method: 'POST', token, body: { fullName, phone: phone() } });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data;
}

async function addTrainer(token, body = {}) {
  const res = await request('/trainers', {
    method: 'POST',
    token,
    body: { name: 'Hamza Trainer', phone: phone(), specialization: 'Strength', ...body },
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data;
}

const tomorrow = () => gymDateKey(addGymDays(startOfGymDay(), 1));
const book = (token, trainer, member, extra = {}) =>
  request('/training-sessions', {
    method: 'POST',
    token,
    body: { trainerId: trainer._id, memberId: member._id, date: tomorrow(), time: '10:00', durationMinutes: 60, ...extra },
  });

/** A session that already started (the API only books future times). */
async function pastSession(gymId, trainer, member, minutesAgo = 90) {
  const startAt = new Date(Date.now() - minutesAgo * 60000);
  return TrainingSession.create({
    gym: gymId,
    trainer: trainer._id,
    member: member._id,
    startAt,
    endAt: new Date(startAt.getTime() + 60 * 60000),
    durationMinutes: 60,
  });
}

test('trainer CRUD: validation, search and filters, archive and restore', async () => {
  const { token } = await registerOwner();

  const missing = await request('/trainers', { method: 'POST', token, body: { phone: phone() } });
  assert.equal(missing.status, 400);
  const badPhone = await request('/trainers', { method: 'POST', token, body: { name: 'Sana', phone: '123' } });
  assert.equal(badPhone.status, 400);
  const badPhoto = await request('/trainers', { method: 'POST', token, body: { name: 'Sana', phone: phone(), photoUrl: 'javascript:alert(1)' } });
  assert.equal(badPhoto.status, 400);
  const badYears = await request('/trainers', { method: 'POST', token, body: { name: 'Sana', phone: phone(), experienceYears: 99 } });
  assert.equal(badYears.status, 400);
  const overlap = await request('/trainers', {
    method: 'POST',
    token,
    body: { name: 'Sana', phone: phone(), availability: [{ day: 1, start: '09:00', end: '13:00' }, { day: 1, start: '12:00', end: '15:00' }] },
  });
  assert.equal(overlap.status, 400);
  assert.match(overlap.data.message, /overlap/);

  const sana = await addTrainer(token, {
    name: 'Sana Khan',
    email: 'Sana@Example.com',
    specialization: 'Yoga',
    qualifications: 'RYT-200',
    experienceYears: 6,
    joiningDate: '2026-01-15',
    photoUrl: 'https://images.example.com/sana.jpg',
    availability: [{ day: 3, start: '14:00', end: '18:00' }, { day: 1, start: '09:00', end: '12:00' }],
  });
  assert.equal(sana.email, 'sana@example.com');
  assert.equal(sana.status, 'active');
  assert.equal(sana.showOnPublicPage, false);
  assert.deepEqual(sana.availability.map((w) => w.day), [1, 3], 'availability sorted by day');
  const bilal = await addTrainer(token, { name: 'Bilal Ahmed', specialization: 'Strength' });

  const updated = await request(`/trainers/${bilal._id}`, { method: 'PATCH', token, body: { status: 'inactive', experienceYears: 3 } });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.status, 'inactive');
  assert.equal(updated.data.name, 'Bilal Ahmed', 'partial update keeps other fields');
  assert.equal((await request(`/trainers/${bilal._id}`, { method: 'PATCH', token, body: {} })).status, 400);

  assert.equal((await request('/trainers?q=yoga', { token })).data.trainers.length, 1);
  assert.equal((await request('/trainers?q=bilal', { token })).data.trainers[0].name, 'Bilal Ahmed');
  assert.equal((await request('/trainers?status=active', { token })).data.trainers.length, 1);
  assert.equal((await request('/trainers?status=inactive', { token })).data.trainers[0].name, 'Bilal Ahmed');
  assert.deepEqual((await request('/trainers', { token })).data.specializations, ['Strength', 'Yoga']);
  assert.equal((await request('/trainers?specialization=yog', { token })).data.trainers[0].name, 'Sana Khan');
  assert.equal((await request('/trainers?status=bogus', { token })).status, 400);

  const profile = await request(`/trainers/${sana._id}`, { token });
  assert.equal(profile.status, 200);
  assert.equal(profile.data.trainer.qualifications, 'RYT-200');
  assert.deepEqual(profile.data.assignedMembers, []);
  assert.equal(profile.data.sessionCounts.total, 0);

  const archived = await request(`/trainers/${sana._id}/archive`, { method: 'POST', token });
  assert.equal(archived.status, 200);
  assert.ok(archived.data.trainer.archivedAt);
  assert.equal((await request('/trainers', { token })).data.trainers.length, 1, 'archived trainers hidden by default');
  assert.equal((await request('/trainers?status=archived', { token })).data.trainers[0].name, 'Sana Khan');
  assert.equal((await request(`/trainers/${sana._id}`, { method: 'PATCH', token, body: { name: 'X' } })).status, 404, 'archived trainers cannot be edited');
  assert.equal((await request(`/trainers/${sana._id}/archive`, { method: 'POST', token })).status, 404);

  const restored = await request(`/trainers/${sana._id}/restore`, { method: 'POST', token });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.archivedAt, null);
  assert.equal(restored.data.status, 'inactive', 'restored trainers start inactive');
  assert.equal((await request(`/trainers/${sana._id}/restore`, { method: 'POST', token })).status, 409);
  assert.equal((await request('/trainers/not-an-id', { token })).status, 404);
});

test('permissions: only owners and staff with the trainers permission manage trainers', async () => {
  const { token: owner } = await registerOwner();
  const trainer = await addTrainer(owner);
  const member = await addMember(owner, 'Ayesha');

  const defaultStaff = await createStaff(owner);
  const me = await request('/auth/me', { token: defaultStaff });
  assert.equal(me.data.user.permissions.trainers, false, 'new staff do not get the trainers permission');
  for (const [method, path, body] of [
    ['GET', '/trainers'],
    ['POST', '/trainers', { name: 'Nope', phone: phone() }],
    ['GET', `/trainers/${trainer._id}`],
    ['PATCH', `/trainers/${trainer._id}`, { name: 'Changed' }],
    ['POST', `/trainers/${trainer._id}/archive`],
    ['POST', `/trainers/${trainer._id}/check-in`],
    ['POST', `/members/${member._id}/trainer`, { trainerId: trainer._id }],
    ['GET', `/training-sessions?from=${tomorrow()}`],
    ['POST', '/training-sessions', { trainerId: trainer._id, memberId: member._id, date: tomorrow(), time: '10:00', durationMinutes: 60 }],
    ['GET', '/trainer-attendance'],
    ['GET', '/trainers/report'],
  ]) {
    const res = await request(path, { method, token: defaultStaff, body });
    assert.equal(res.status, 403, `${method} ${path} should be forbidden, got ${res.status}`);
  }
  // Members permission alone can still see who trains a member (member profile), but not change it.
  assert.equal((await request(`/members/${member._id}/trainer`, { token: defaultStaff })).status, 200);
  const noMembers = await createStaff(owner, { members: false, trainers: false });
  assert.equal((await request(`/members/${member._id}/trainer`, { token: noMembers })).status, 403);

  const coachDesk = await createStaff(owner, { members: false, trainers: true });
  assert.equal((await request('/trainers', { token: coachDesk })).status, 200);
  assert.equal((await request(`/members/${member._id}/trainer`, { method: 'POST', token: coachDesk, body: { trainerId: trainer._id } })).status, 201);
  assert.equal((await request(`/members/${member._id}/trainer`, { token: coachDesk })).status, 200);

  // Dashboard figures follow the same permission.
  assert.equal((await request('/dashboard', { token: defaultStaff })).data.trainerStats, null);
  assert.equal((await request('/dashboard', { token: coachDesk })).data.trainerStats.totalTrainers, 1);

  // The member picker for trainer staff exposes only name, code and status, and hides archived members.
  const picker = await request('/trainers/member-options?q=Aye', { token: coachDesk });
  assert.equal(picker.status, 200);
  assert.deepEqual(Object.keys(picker.data[0]).sort(), ['_id', 'fullName', 'memberCode', 'membershipStatus']);
  assert.equal((await request('/trainers/member-options', { token: defaultStaff })).status, 403);

  // Trainers are records, never logins: no user account is created for them.
  assert.equal(await User.countDocuments({ name: 'Hamza Trainer' }), 0);
});

test('tenant isolation: trainers, assignments and sessions never cross gyms', async () => {
  const gymA = await registerOwner();
  const gymB = await registerOwner();
  const trainerA = await addTrainer(gymA.token, { name: 'Trainer A' });
  const memberA = await addMember(gymA.token, 'Member A');
  const trainerB = await addTrainer(gymB.token, { name: 'Trainer B' });
  const memberB = await addMember(gymB.token, 'Member B');

  assert.deepEqual((await request('/trainers', { token: gymB.token })).data.trainers.map((t) => t.name), ['Trainer B']);
  assert.equal((await request(`/trainers/${trainerA._id}`, { token: gymB.token })).status, 404);
  assert.equal((await request(`/trainers/${trainerA._id}`, { method: 'PATCH', token: gymB.token, body: { name: 'Hacked' } })).status, 404);
  assert.equal((await request(`/trainers/${trainerA._id}/archive`, { method: 'POST', token: gymB.token })).status, 404);
  assert.equal((await request(`/trainers/${trainerA._id}/check-in`, { method: 'POST', token: gymB.token })).status, 404);
  assert.equal((await request(`/trainers/${trainerA._id}/attendance`, { token: gymB.token })).status, 404);

  // Cross-gym assignments are refused in both directions.
  assert.equal((await request(`/members/${memberB._id}/trainer`, { method: 'POST', token: gymB.token, body: { trainerId: trainerA._id } })).status, 404);
  assert.equal((await request(`/members/${memberA._id}/trainer`, { method: 'POST', token: gymB.token, body: { trainerId: trainerB._id } })).status, 404);
  assert.equal((await request(`/members/${memberA._id}/trainer`, { token: gymB.token })).status, 404);
  assert.equal(await TrainerAssignment.countDocuments(), 0);

  // Cross-gym bookings are refused too.
  assert.equal((await book(gymB.token, trainerA, memberB)).status, 404);
  assert.equal((await book(gymB.token, trainerB, memberA)).status, 404);
  const own = await book(gymA.token, trainerA, memberA);
  assert.equal(own.status, 201);
  for (const action of ['complete', 'missed', 'cancel', 'reschedule']) {
    const res = await request(`/training-sessions/${own.data._id}/${action}`, { method: 'POST', token: gymB.token, body: { reason: 'nope', date: tomorrow(), time: '12:00' } });
    assert.equal(res.status, 404, action);
  }
  assert.equal((await request(`/training-sessions?from=${tomorrow()}`, { token: gymB.token })).data.sessions.length, 0);
  assert.equal((await request(`/training-sessions?trainerId=${trainerA._id}`, { token: gymB.token })).data.sessions.length, 0);
  assert.equal((await request('/trainers/report', { token: gymB.token })).data.trainers.length, 1);
});

test('assignments: assign, reassign, remove, history, and archive cascades', async () => {
  const { token } = await registerOwner();
  const hamza = await addTrainer(token, { name: 'Hamza' });
  const sana = await addTrainer(token, { name: 'Sana' });
  const member = await addMember(token, 'Usman');
  const solo = await addMember(token, 'No Trainer Member');

  const none = await request(`/members/${solo._id}/trainer`, { token });
  assert.equal(none.status, 200);
  assert.equal(none.data.current, null, 'members without a trainer are supported');

  const first = await request(`/members/${member._id}/trainer`, { method: 'POST', token, body: { trainerId: hamza._id, notes: 'Weight loss' } });
  assert.equal(first.status, 201);
  assert.equal(first.data.trainer.name, 'Hamza');
  assert.equal((await request(`/members/${member._id}/trainer`, { method: 'POST', token, body: { trainerId: hamza._id } })).status, 409);

  const second = await request(`/members/${member._id}/trainer`, { method: 'POST', token, body: { trainerId: sana._id } });
  assert.equal(second.status, 201);
  const view = await request(`/members/${member._id}/trainer`, { token });
  assert.equal(view.data.current.trainer.name, 'Sana');
  assert.equal(view.data.history.length, 1);
  assert.equal(view.data.history[0].trainer.name, 'Hamza');
  assert.equal(view.data.history[0].endReason, 'reassigned');
  assert.equal(view.data.history[0].endedBy.name, 'Owner');

  const sanaProfile = await request(`/trainers/${sana._id}`, { token });
  assert.deepEqual(sanaProfile.data.assignedMembers.map((a) => a.member.fullName), ['Usman']);
  assert.equal((await request(`/trainers/${hamza._id}`, { token })).data.assignmentHistory[0].member.fullName, 'Usman');
  assert.equal((await request('/trainers?q=sana', { token })).data.trainers[0].assignedMembers, 1);

  const removed = await request(`/members/${member._id}/trainer`, { method: 'DELETE', token });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.assignment.endReason, 'removed');
  assert.equal((await request(`/members/${member._id}/trainer`, { method: 'DELETE', token })).status, 404);

  // Inactive trainers and archived members cannot be assigned.
  await request(`/trainers/${hamza._id}`, { method: 'PATCH', token, body: { status: 'inactive' } });
  assert.equal((await request(`/members/${member._id}/trainer`, { method: 'POST', token, body: { trainerId: hamza._id } })).status, 409);

  // The database allows only one current trainer per member, even for simultaneous requests.
  const third = await addTrainer(token, { name: 'Third' });
  const racers = await Promise.all([
    request(`/members/${solo._id}/trainer`, { method: 'POST', token, body: { trainerId: sana._id } }),
    request(`/members/${solo._id}/trainer`, { method: 'POST', token, body: { trainerId: third._id } }),
  ]);
  assert.ok(racers.some((r) => r.status === 201));
  assert.equal(await TrainerAssignment.countDocuments({ member: solo._id, active: true }), 1);

  // Archiving a trainer with no upcoming sessions releases their members.
  await request(`/members/${member._id}/trainer`, { method: 'POST', token, body: { trainerId: sana._id } });
  const currentSoloTrainer = (await request(`/members/${solo._id}/trainer`, { token })).data.current.trainer;
  const archived = await request(`/trainers/${sana._id}/archive`, { method: 'POST', token });
  assert.equal(archived.status, 200);
  assert.equal(archived.data.membersReleased, currentSoloTrainer.name === 'Sana' ? 2 : 1);
  assert.equal((await request(`/members/${member._id}/trainer`, { token })).data.current, null);
  assert.equal((await request(`/members/${member._id}/trainer`, { token })).data.history[0].endReason, 'trainer_archived');
  assert.equal((await request(`/members/${member._id}/trainer`, { method: 'POST', token, body: { trainerId: sana._id } })).status, 404, 'archived trainers cannot be assigned');

  // Archiving a member ends their assignment and cancels future sessions; history is kept.
  const coach = await addTrainer(token, { name: 'Coach' });
  const leaver = await addMember(token, 'Leaver');
  await request(`/members/${leaver._id}/trainer`, { method: 'POST', token, body: { trainerId: coach._id } });
  const future = await book(token, coach, leaver);
  assert.equal(future.status, 201);
  assert.equal((await request(`/members/${leaver._id}/archive`, { method: 'POST', token })).status, 200);
  const after = await request(`/members/${leaver._id}/trainer`, { token });
  assert.equal(after.data.current, null);
  assert.equal(after.data.history[0].endReason, 'member_archived');
  const cancelled = await TrainingSession.findById(future.data._id).lean();
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.cancelReason, 'Member archived');
  assert.equal((await request(`/members/${leaver._id}/trainer`, { method: 'POST', token, body: { trainerId: coach._id } })).status, 409);

  // Deleting a member (no payments) removes their training records.
  const temp = await addMember(token, 'Temporary');
  await request(`/members/${temp._id}/trainer`, { method: 'POST', token, body: { trainerId: coach._id } });
  await book(token, coach, temp, { time: '15:00' });
  assert.equal((await request(`/members/${temp._id}`, { method: 'DELETE', token })).status, 200);
  assert.equal(await TrainerAssignment.countDocuments({ member: temp._id }), 0);
  assert.equal(await TrainingSession.countDocuments({ member: temp._id }), 0);
});

test('booking: validation, availability and conflicts for trainers and members', async () => {
  const owner = await registerOwner();
  const { token } = owner;
  const day = gymWeekday(addGymDays(startOfGymDay(), 1));
  const hamza = await addTrainer(token, { name: 'Hamza', availability: [{ day, start: '08:00', end: '14:00' }] });
  const sana = await addTrainer(token, { name: 'Sana' });
  const ali = await addMember(token, 'Ali');
  const zara = await addMember(token, 'Zara');

  assert.equal((await book(token, hamza, ali, { durationMinutes: 10 })).status, 400, 'too short');
  assert.equal((await book(token, hamza, ali, { durationMinutes: 62 })).status, 400, 'not a step of 5');
  assert.equal((await book(token, hamza, ali, { time: '25:00' })).status, 400);
  assert.equal((await book(token, hamza, ali, { date: '2026-02-30' })).status, 400);
  assert.equal((await book(token, hamza, ali, { date: gymDateKey(startOfGymDay()), time: '00:00' })).status, 400, 'past time');
  assert.equal((await book(token, sana, ali, { time: '23:30', durationMinutes: 60 })).status, 400, 'crosses midnight');
  const outside = await book(token, hamza, ali, { time: '13:30', durationMinutes: 60 });
  assert.equal(outside.status, 409, 'ends after working hours');
  assert.match(outside.data.message, /08:00–14:00/);
  const otherDay = await book(token, hamza, ali, { date: gymDateKey(addGymDays(startOfGymDay(), 2)) });
  assert.equal(otherDay.status, 409, 'trainer does not work that day');

  const first = await book(token, hamza, ali, { notes: 'Intro session' });
  assert.equal(first.status, 201, JSON.stringify(first.data));
  assert.equal(first.data.status, 'scheduled');
  assert.equal(first.data.scheduledBy.name, 'Owner');
  assert.equal(gymDateKey(first.data.startAt), tomorrow());

  const trainerClash = await book(token, hamza, zara, { time: '10:30' });
  assert.equal(trainerClash.status, 409);
  assert.match(trainerClash.data.message, /Hamza already has a session/);
  const memberClash = await book(token, sana, ali, { time: '09:30' });
  assert.equal(memberClash.status, 409);
  assert.match(memberClash.data.message, /Ali already has a session/);
  assert.equal((await book(token, hamza, zara, { time: '11:00' })).status, 201, 'back-to-back is fine');
  assert.equal((await book(token, sana, zara, { time: '09:00' })).status, 201, 'other trainer and member are free');

  // A cancelled session frees the slot.
  const cancel = await request(`/training-sessions/${first.data._id}/cancel`, { method: 'POST', token, body: { reason: 'Member travelling' } });
  assert.equal(cancel.status, 200);
  assert.equal((await book(token, hamza, ali, { time: '10:00' })).status, 201);

  // Inactive trainers and archived members cannot be booked.
  await request(`/trainers/${sana._id}`, { method: 'PATCH', token, body: { status: 'inactive' } });
  assert.equal((await book(token, sana, zara, { time: '16:00' })).status, 409);

  // Simultaneous identical bookings: never more than one stands.
  const free = await addTrainer(token, { name: 'Free' });
  const members = await Promise.all([1, 2, 3, 4, 5].map((n) => addMember(token, `Racer ${n}`)));
  const results = await Promise.all(members.map((m) => book(token, free, m, { time: '17:00' })));
  assert.ok(results.every((r) => r.status === 201 || r.status === 409));
  assert.ok(results.filter((r) => r.status === 201).length <= 1);
  assert.equal(await TrainingSession.countDocuments({ trainer: free._id, status: 'scheduled' }), results.filter((r) => r.status === 201).length);

  // Rescheduling checks the same rules and keeps the old time in history.
  const moved = await book(token, hamza, zara, { time: '12:00', durationMinutes: 30 });
  assert.equal(moved.status, 201);
  const clash = await request(`/training-sessions/${moved.data._id}/reschedule`, { method: 'POST', token, body: { date: tomorrow(), time: '10:15' } });
  assert.equal(clash.status, 409);
  const outsideHours = await request(`/training-sessions/${moved.data._id}/reschedule`, { method: 'POST', token, body: { date: tomorrow(), time: '13:45' } });
  assert.equal(outsideHours.status, 409);
  const ok = await request(`/training-sessions/${moved.data._id}/reschedule`, { method: 'POST', token, body: { date: tomorrow(), time: '12:30', durationMinutes: 45 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.durationMinutes, 45);
  assert.equal(ok.data.rescheduledFrom.length, 1);
  assert.equal(gymDateKey(ok.data.rescheduledFrom[0].startAt), tomorrow());
  assert.equal((await request(`/training-sessions/${moved.data._id}/reschedule`, { method: 'POST', token, body: { date: tomorrow(), time: '12:30', durationMinutes: 45 } })).status, 400, 'same time');

  // Daily and weekly views come from the date-range list.
  const dayList = await request(`/training-sessions?from=${tomorrow()}&to=${tomorrow()}`, { token });
  assert.equal(dayList.status, 200);
  assert.ok(dayList.data.sessions.length >= 4);
  assert.ok(dayList.data.sessions.every((s, i, all) => i === 0 || new Date(all[i - 1].startAt) <= new Date(s.startAt)), 'sorted by time');
  const week = await request(`/training-sessions?from=${tomorrow()}&to=${gymDateKey(addGymDays(startOfGymDay(), 7))}&trainerId=${hamza._id}`, { token });
  assert.ok(week.data.sessions.every((s) => s.trainer.name === 'Hamza'));
  assert.equal((await request('/training-sessions', { token })).status, 400, 'needs a range or a trainer/member');
  assert.equal((await request(`/training-sessions?from=${tomorrow()}&to=${gymDateKey(addGymDays(startOfGymDay(), 90))}`, { token })).status, 400, 'range too long');

  // Archiving a trainer with upcoming sessions is refused until they are moved or cancelled.
  const refused = await request(`/trainers/${hamza._id}/archive`, { method: 'POST', token });
  assert.equal(refused.status, 409);
  assert.match(refused.data.message, /upcoming session/);
});

test('session status: complete, missed and cancel record who and when; history per trainer and member', async () => {
  const owner = await registerOwner();
  const { token } = owner;
  const staff = await createStaff(token, { trainers: true });
  const trainer = await addTrainer(token, { name: 'Hamza' });
  const member = await addMember(token, 'Ali');

  const future = await book(token, trainer, member);
  const early = await request(`/training-sessions/${future.data._id}/complete`, { method: 'POST', token });
  assert.equal(early.status, 409, 'cannot complete a session that has not started');
  assert.equal((await request(`/training-sessions/${future.data._id}/missed`, { method: 'POST', token })).status, 409);
  assert.equal((await request(`/training-sessions/${future.data._id}/cancel`, { method: 'POST', token, body: {} })).status, 400, 'cancel needs a reason');

  const done = await pastSession(owner.gym._id, trainer, member, 120);
  const completed = await request(`/training-sessions/${done._id}/complete`, { method: 'POST', token: staff, body: { notes: 'Squats 3x10, good form' } });
  assert.equal(completed.status, 200);
  assert.equal(completed.data.status, 'completed');
  assert.equal(completed.data.completedBy.name, 'Front Desk');
  assert.ok(completed.data.completedAt);
  assert.equal(completed.data.notes, 'Squats 3x10, good form');
  assert.equal((await request(`/training-sessions/${done._id}/cancel`, { method: 'POST', token, body: { reason: 'Too late' } })).status, 409);
  assert.equal((await request(`/training-sessions/${done._id}/missed`, { method: 'POST', token })).status, 409);
  assert.equal((await request(`/training-sessions/${done._id}/reschedule`, { method: 'POST', token, body: { date: tomorrow(), time: '15:00' } })).status, 409);

  const noShow = await pastSession(owner.gym._id, trainer, member, 300);
  const missed = await request(`/training-sessions/${noShow._id}/missed`, { method: 'POST', token });
  assert.equal(missed.status, 200);
  assert.equal(missed.data.status, 'missed');
  assert.equal(missed.data.missedBy.name, 'Owner');

  const cancelled = await request(`/training-sessions/${future.data._id}/cancel`, { method: 'POST', token: staff, body: { reason: 'Trainer ill' } });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.cancelledBy.name, 'Front Desk');
  assert.equal(cancelled.data.cancelReason, 'Trainer ill');

  const notes = await request(`/training-sessions/${noShow._id}/notes`, { method: 'PATCH', token, body: { notes: 'Called, no answer' } });
  assert.equal(notes.status, 200);
  assert.equal(notes.data.notes, 'Called, no answer');
  assert.equal((await request(`/training-sessions/${noShow._id}/notes`, { method: 'PATCH', token, body: { notes: 'x'.repeat(1001) } })).status, 400);

  const trainerView = await request(`/trainers/${trainer._id}`, { token });
  assert.deepEqual(trainerView.data.sessionCounts, { scheduled: 0, completed: 1, cancelled: 1, missed: 1, total: 3 });
  assert.equal(trainerView.data.recentSessions.length, 3);
  const memberView = await request(`/members/${member._id}/trainer`, { token });
  assert.equal(memberView.data.sessionCounts.completed, 1);
  assert.equal(memberView.data.recentSessions.length, 3);
  assert.equal((await request(`/training-sessions?memberId=${member._id}&status=completed`, { token })).data.sessions.length, 1);

  const report = await request(`/trainers/report?from=${gymDateKey(addGymDays(startOfGymDay(), -1))}&to=${tomorrow()}`, { token });
  assert.equal(report.status, 200);
  const row = report.data.trainers.find((t) => t.name === 'Hamza');
  assert.equal(row.sessions.completed, 1);
  assert.equal(row.sessions.missed, 1);
  assert.equal(row.sessions.cancelled, 1);
  assert.equal(row.completionRatePercent, 50);
  assert.equal(report.data.totals.sessions.total, 3);
  assert.equal((await request('/trainers/report?from=2026-05-10&to=2026-05-01', { token })).status, 400);
});

test('trainer attendance: check-in/out, history and monthly summary, separate from members', async () => {
  const owner = await registerOwner();
  const { token } = owner;
  const trainer = await addTrainer(token, { name: 'Hamza' });
  const idle = await addTrainer(token, { name: 'Idle', status: 'inactive' });

  assert.equal((await request(`/trainers/${trainer._id}/check-out`, { method: 'POST', token })).status, 409, 'not checked in');
  const checkIn = await request(`/trainers/${trainer._id}/check-in`, { method: 'POST', token });
  assert.equal(checkIn.status, 201);
  assert.equal(checkIn.data.dateKey, gymDateKey());
  const again = await request(`/trainers/${trainer._id}/check-in`, { method: 'POST', token });
  assert.equal(again.status, 409);
  assert.match(again.data.message, /already checked in/);
  assert.equal((await request(`/trainers/${idle._id}/check-in`, { method: 'POST', token })).status, 409, 'inactive trainers cannot check in');

  const daily = await request('/trainer-attendance', { token });
  assert.equal(daily.status, 200);
  assert.equal(daily.data.isToday, true);
  const hamzaRow = daily.data.trainers.find((r) => r.trainer.name === 'Hamza');
  assert.ok(hamzaRow.record.checkInAt);
  assert.equal(hamzaRow.record.checkedInBy.name, 'Owner');
  assert.equal(daily.data.trainers.find((r) => r.trainer.name === 'Idle').record, null);

  const checkOut = await request(`/trainers/${trainer._id}/check-out`, { method: 'POST', token });
  assert.equal(checkOut.status, 200);
  assert.ok(checkOut.data.checkOutAt);
  assert.equal((await request(`/trainers/${trainer._id}/check-out`, { method: 'POST', token })).status, 409, 'already checked out');

  const month = gymDateKey().slice(0, 7);
  const history = await request(`/trainers/${trainer._id}/attendance?month=${month}`, { token });
  assert.equal(history.status, 200);
  assert.equal(history.data.records.length, 1);
  assert.equal(history.data.summary.daysPresent, 1);
  assert.equal(history.data.summary.daysWithoutCheckOut, 0);
  const monthly = await request(`/trainer-attendance/monthly?month=${month}`, { token });
  assert.equal(monthly.data.trainers.find((r) => r.trainer.name === 'Hamza').summary.daysPresent, 1);
  assert.equal(monthly.data.trainers.find((r) => r.trainer.name === 'Idle').summary.daysPresent, 0);
  assert.equal((await request('/trainer-attendance/monthly?month=2026-13', { token })).status, 400);
  assert.equal((await request('/trainer-attendance?date=not-a-date', { token })).status, 400);

  // Member attendance is untouched, and the dashboard counts trainers separately.
  assert.equal(await Attendance.countDocuments(), 0);
  const dash = await request('/dashboard', { token });
  assert.equal(dash.data.stats.todaysAttendance, 0);
  assert.equal(dash.data.trainerStats.checkedInToday, 1);
  assert.equal(dash.data.trainerStats.totalTrainers, 2);
  assert.equal(dash.data.trainerStats.activeTrainers, 1);
});

test('public page shows only approved trainers, and the assistant answers from trainer data', async () => {
  const owner = await registerOwner();
  const { token } = owner;
  const shown = await addTrainer(token, { name: 'Public Coach', showOnPublicPage: true, bio: 'Ten years of strength coaching', email: 'coach@example.com' });
  await addTrainer(token, { name: 'Private Coach' });
  await addTrainer(token, { name: 'Inactive Coach', showOnPublicPage: true, status: 'inactive' });
  const member = await addMember(token, 'Ali Raza');
  await request(`/members/${member._id}/trainer`, { method: 'POST', token, body: { trainerId: shown._id } });

  const page = await request(`/public/gyms/${owner.gym.slug}`);
  assert.equal(page.status, 200);
  assert.deepEqual(page.data.trainers.map((t) => t.name), ['Public Coach']);
  assert.equal(page.data.trainers[0].bio, 'Ten years of strength coaching');
  assert.equal('phone' in page.data.trainers[0], false, 'no phone on the public page');
  assert.equal('email' in page.data.trainers[0], false, 'no email on the public page');

  // Assistant: trainer questions use real trainer data and need the trainers permission.
  process.env.GEMINI_API_KEY = 'test-key';
  let prompt = '';
  setGeminiModelFactory(() => ({
    generateContent: async (p) => {
      prompt = typeof p === 'string' ? p : JSON.stringify(p);
      return { response: { text: () => 'Verified answer.' } };
    },
  }));
  const asked = await request('/ai/chat', { method: 'POST', token, body: { message: 'Which trainers do we have?' } });
  assert.equal(asked.status, 200, JSON.stringify(asked.data));
  assert.match(prompt, /Tool used: get_trainers/);
  assert.match(prompt, /Public Coach/);
  assert.match(prompt, /Ali Raza/);
  const sessions = await request('/ai/chat', { method: 'POST', token, body: { message: "How many training sessions are booked today?" } });
  assert.equal(sessions.status, 200);
  assert.match(prompt, /Tool used: get_training_sessions/);
  const lookup = await request('/ai/chat', { method: 'POST', token, body: { message: 'find Ali Raza' } });
  assert.equal(lookup.status, 200);
  assert.match(prompt, /"trainer":"Public Coach"/);

  const aiStaff = await createStaff(token, { ai: true, members: true, trainers: false });
  const denied = await request('/ai/chat', { method: 'POST', token: aiStaff, body: { message: 'Which trainers do we have?' } });
  assert.equal(denied.status, 403);
  assert.match(denied.data.message, /trainers permission/);
});
