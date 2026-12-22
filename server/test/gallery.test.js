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
const TEST_DB_NAME = 'gymsmart_gallery_test';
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
    body: { gymName: `Gallery Gym ${suffix}`, ownerName: 'Owner', email: `owner-${suffix}@gym.test`, password: 'Password123!' },
  });
  assert.equal(status, 201);
  return data;
}

async function createStaff(ownerToken, permissions) {
  const email = `staff-${randomUUID().slice(0, 8)}@gym.test`;
  const created = await request('/staff', { method: 'POST', token: ownerToken, body: { name: 'Desk', email, password: 'Password123!', permissions } });
  assert.equal(created.status, 201);
  return (await request('/auth/login', { method: 'POST', body: { email, password: 'Password123!' } })).data.token;
}

let phoneSeq = 0;
const phone = () => `0302${String(3000000 + (phoneSeq += 1) + Math.floor(Math.random() * 600000)).slice(-7)}`;

// Smallest valid files of each type (real headers, so the server's content check accepts them).
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5f0000000049454e44ae426082', 'hex');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1), Buffer.from([0xff, 0xd9])]);
const dataUrl = (type, buffer) => `data:${type};base64,${buffer.toString('base64')}`;

test('gallery: owners upload, caption, reorder and remove photos; public page serves them', async () => {
  const { token, gym } = await registerOwner();
  const staff = await createStaff(token, { members: true, settings: true });

  assert.equal((await request('/settings/gallery', { token: staff })).status, 403, 'only owners manage the gallery');
  assert.equal((await request('/settings/gallery', { method: 'POST', token: staff, body: { image: dataUrl('image/png', PNG) } })).status, 403);

  // Content is checked from the bytes: an SVG or a renamed text file is refused.
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  assert.equal((await request('/settings/gallery', { method: 'POST', token, body: { image: `data:image/svg+xml;base64,${svg.toString('base64')}` } })).status, 400);
  assert.equal((await request('/settings/gallery', { method: 'POST', token, body: { image: dataUrl('image/png', Buffer.from('not really a png')) } })).status, 400);
  assert.equal((await request('/settings/gallery', { method: 'POST', token, body: { image: 'https://example.com/a.jpg' } })).status, 400);
  const tooBig = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1024 * 1024 + 10)]);
  assert.equal((await request('/settings/gallery', { method: 'POST', token, body: { image: dataUrl('image/jpeg', tooBig) } })).status, 413);

  const first = await request('/settings/gallery', { method: 'POST', token, body: { image: dataUrl('image/png', PNG), caption: 'Weights floor' } });
  assert.equal(first.status, 201, JSON.stringify(first.data));
  // The declared type does not matter; the stored type comes from the bytes.
  const second = await request('/settings/gallery', { method: 'POST', token, body: { image: dataUrl('image/png', JPEG), caption: 'Cardio' } });
  assert.equal(second.status, 201);

  const list = await request('/settings/gallery', { token });
  assert.deepEqual(list.data.images.map((i) => i.caption), ['Weights floor', 'Cardio']);
  assert.equal(list.data.max, 12);

  const served = await fetch(`${baseUrl}${second.data.url}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/jpeg');
  assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), JPEG);

  const renamed = await request(`/settings/gallery/${first.data._id}`, { method: 'PATCH', token, body: { caption: 'Free weights' } });
  assert.equal(renamed.data.caption, 'Free weights');
  assert.equal((await request(`/settings/gallery/${first.data._id}`, { method: 'PATCH', token, body: { caption: 'x'.repeat(121) } })).status, 400);

  const reordered = await request('/settings/gallery/reorder', { method: 'POST', token, body: { ids: [second.data._id, first.data._id] } });
  assert.deepEqual(reordered.data.images.map((i) => i.caption), ['Cardio', 'Free weights']);
  assert.equal((await request('/settings/gallery/reorder', { method: 'POST', token, body: { ids: [second.data._id] } })).status, 409, 'must list every photo');

  const page = await request(`/public/gyms/${gym.slug}`);
  assert.deepEqual(page.data.gallery.map((i) => i.caption), ['Cardio', 'Free weights']);
  assert.match(page.data.gallery[0].url, /^\/public\/gallery\/[a-f0-9]{24}\?v=\d+$/);

  // Hidden when the public page is switched off.
  await request('/settings/gym', { method: 'PATCH', token, body: { publicEnabled: false } });
  assert.equal((await fetch(`${baseUrl}${second.data.url}`)).status, 404);
  const ownerCopy = await fetch(`${baseUrl}/settings/gallery/${second.data._id}/image`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(ownerCopy.status, 200, 'owners still see their photos in Settings');
  assert.equal((await fetch(`${baseUrl}/settings/gallery/${second.data._id}/image`, { headers: { Authorization: `Bearer ${staff}` } })).status, 403);
  await request('/settings/gym', { method: 'PATCH', token, body: { publicEnabled: true } });

  assert.equal((await request(`/settings/gallery/${first.data._id}`, { method: 'DELETE', token })).status, 200);
  assert.equal((await request('/settings/gallery', { token })).data.images.length, 1);
  assert.equal((await fetch(`${baseUrl}${first.data.url}`)).status, 404);
});

test('gallery: twelve photo limit and tenant isolation', async () => {
  const a = await registerOwner();
  const b = await registerOwner();
  const uploads = [];
  for (let i = 0; i < 12; i += 1) {
    uploads.push(await request('/settings/gallery', { method: 'POST', token: a.token, body: { image: dataUrl('image/png', PNG), caption: `Photo ${i}` } }));
  }
  assert.ok(uploads.every((u) => u.status === 201));
  const thirteenth = await request('/settings/gallery', { method: 'POST', token: a.token, body: { image: dataUrl('image/png', PNG) } });
  assert.equal(thirteenth.status, 409);

  const target = uploads[0].data._id;
  assert.equal((await request(`/settings/gallery/${target}`, { method: 'PATCH', token: b.token, body: { caption: 'hacked' } })).status, 404);
  assert.equal((await request(`/settings/gallery/${target}`, { method: 'DELETE', token: b.token })).status, 404);
  assert.equal((await request('/settings/gallery/reorder', { method: 'POST', token: b.token, body: { ids: [target] } })).status, 409);
  assert.equal((await request('/settings/gallery', { token: b.token })).data.images.length, 0);
  assert.equal((await fetch(`${baseUrl}/settings/gallery/${target}/image`, { headers: { Authorization: `Bearer ${b.token}` } })).status, 404);
  assert.equal((await request(`/public/gyms/${b.gym.slug}`)).data.gallery.length, 0);
});

test('member portal shows the member their trainer and sessions, without staff notes', async () => {
  const { token, gym } = await registerOwner();
  const member = (await request('/members', { method: 'POST', token, body: { fullName: 'Ali Raza', phone: phone() } })).data;
  assert.equal((await request(`/members/${member._id}/portal-access`, { method: 'POST', token, body: { portalEnabled: true, password: 'Portal123!' } })).status, 200);
  const login = await request('/portal/login', { method: 'POST', body: { gymSlug: gym.slug, identifier: member.memberCode, password: 'Portal123!' } });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const memberToken = login.data.token;

  let me = await request('/portal/me', { token: memberToken });
  assert.equal(me.status, 200);
  assert.deepEqual(me.data.training, { trainer: null, upcomingSessions: [], recentSessions: [] });

  const trainer = (await request('/trainers', { method: 'POST', token, body: { name: 'Hamza Coach', phone: phone(), email: 'hamza@example.com', specialization: 'Strength' } })).data;
  await request(`/members/${member._id}/trainer`, { method: 'POST', token, body: { trainerId: trainer._id } });
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date(Date.now() + 86400000));
  const booked = await request('/training-sessions', { method: 'POST', token, body: { trainerId: trainer._id, memberId: member._id, date: tomorrow, time: '10:00', durationMinutes: 60, notes: 'Internal: owes PKR 500' } });
  assert.equal(booked.status, 201);

  me = await request('/portal/me', { token: memberToken });
  assert.equal(me.data.training.trainer.name, 'Hamza Coach');
  assert.equal(me.data.training.trainer.specialization, 'Strength');
  assert.equal('phone' in me.data.training.trainer, false, 'trainer phone stays private');
  assert.equal('email' in me.data.training.trainer, false);
  assert.equal(me.data.training.upcomingSessions.length, 1);
  assert.equal(me.data.training.upcomingSessions[0].trainerName, 'Hamza Coach');
  assert.equal('notes' in me.data.training.upcomingSessions[0], false, 'staff notes are not shown to members');

  await request(`/training-sessions/${booked.data._id}/cancel`, { method: 'POST', token, body: { reason: 'Trainer unwell' } });
  me = await request('/portal/me', { token: memberToken });
  assert.equal(me.data.training.upcomingSessions.length, 0);
  assert.equal(me.data.training.recentSessions[0].status, 'cancelled');
  assert.equal('cancelReason' in me.data.training.recentSessions[0], false);
});
