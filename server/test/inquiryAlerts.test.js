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

import http from 'node:http';
import nodemailer from 'nodemailer';

const { app } = await import('../src/index.js');
const { Gym, GymInquiry, MembershipPlan, Notification } = await import('../src/models/index.js');
const { alertNewInquiry, INQUIRY_WHATSAPP_ALERTS_PER_DAY } = await import('../src/services/inquiryAlerts.js');
const { setMailTransportFactory } = await import('../src/services/mailer.js');
const TEST_DB_NAME = 'gymsmart_inquiry_alerts_test';
let mongo;
let server;
let baseUrl;
let waha;
let wahaRequests = [];
let wahaStatus = 200;
const savedEnv = {};
const WAHA_KEYS = ['WAHA_API_URL', 'WAHA_API_KEY', 'WAHA_SESSION', 'WAHA_SESSION_GYM_ID', 'CLIENT_ORIGIN'];

before(async () => {
  mongo = await MongoMemoryServer.create({ instance: { dbName: TEST_DB_NAME } });
  await mongoose.connect(mongo.getUri(TEST_DB_NAME), { dbName: TEST_DB_NAME });
  assert.equal(mongoose.connection.name, TEST_DB_NAME);
  await Promise.all(Object.values(mongoose.connection.models).map((m) => m.init()));
  server = app.listen(0);
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  // A fake WAHA: records what would have been sent. No real WhatsApp message is ever sent.
  waha = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      wahaRequests.push({ path: req.url, apiKey: req.headers['x-api-key'], body: JSON.parse(body || '{}') });
      res.writeHead(wahaStatus, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(wahaStatus === 200 ? { id: `fake-${wahaRequests.length}` } : { error: 'down' }));
    });
  });
  waha.listen(0, '127.0.0.1');
  await once(waha, 'listening');
  for (const key of WAHA_KEYS) savedEnv[key] = process.env[key];
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  wahaRequests = [];
  wahaStatus = 200;
});

afterEach(() => {
  setMailTransportFactory(null);
  for (const key of WAHA_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

after(async () => {
  for (const s of [server, waha]) {
    if (s) {
      s.close();
      await once(s, 'close');
    }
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
    body: { gymName: `Alert Gym ${suffix}`, ownerName: 'Owner', email: `owner-${suffix}@gym.test`, password: 'Password123!' },
  });
  assert.equal(status, 201);
  return data;
}

function useFakeWaha(gymId) {
  process.env.WAHA_API_URL = `http://127.0.0.1:${waha.address().port}`;
  process.env.WAHA_API_KEY = 'k'.repeat(40);
  process.env.WAHA_SESSION = 'default';
  process.env.WAHA_SESSION_GYM_ID = String(gymId);
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
}

async function until(check, label) {
  for (let i = 0; i < 100; i += 1) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.fail(`timed out waiting for ${label}`);
}

const inquiryBody = (planId) => ({
  name: 'Bilal Ahmed',
  phone: '0321-7654321',
  email: 'bilal@example.test',
  message: 'Do you have evening ladies timings?',
  ...(planId ? { interestedPlan: planId } : {}),
});

test('owner alert number: validated, owner-only, private, and each inquiry rings it once', async () => {
  const owner = await registerOwner();
  const gymId = owner.user.gym?._id || owner.user.gym;
  useFakeWaha(gymId);
  const gym = await Gym.findById(gymId);
  const plan = await MembershipPlan.create({ gym: gymId, name: 'Monthly', pricePkr: 6000, durationDays: 30 });

  const bad = await request('/settings/gym', { method: 'PATCH', token: owner.token, body: { inquiryAlertWhatsapp: '12345' } });
  assert.equal(bad.status, 400);
  const saved = await request('/settings/gym', { method: 'PATCH', token: owner.token, body: { inquiryAlertWhatsapp: '0300-1112233' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.inquiryAlertWhatsapp, '0300-1112233');
  assert.equal(saved.data.notificationPrefs.inquiryAlerts, true);

  const pub = await request(`/public/gyms/${gym.slug}`);
  assert.equal(pub.status, 200);
  assert.equal(JSON.stringify(pub.data).includes('1112233'), false, 'alert number must not be public');

  const sent = await request(`/public/gyms/${gym.slug}/inquiries`, { method: 'POST', body: inquiryBody(String(plan._id)) });
  assert.equal(sent.status, 201);
  const inquiry = await until(
    () => GymInquiry.findOne({ _id: sent.data.inquiry._id, 'whatsappAlert.status': 'sent' }),
    'whatsapp alert sent'
  );
  assert.ok(inquiry.whatsappAlert.at);
  assert.equal(wahaRequests.length, 1);
  const [call] = wahaRequests;
  assert.equal(call.path, '/api/sendText');
  assert.equal(call.body.session, 'default');
  assert.equal(call.body.chatId, '923001112233@c.us');
  for (const part of ['Bilal Ahmed', '0321-7654321', 'bilal@example.test', 'Interested in: Monthly', 'evening ladies timings', 'http://localhost:5173/inquiries']) {
    assert.ok(call.body.text.includes(part), `alert text has ${part}`);
  }

  const bell = await Notification.findOne({ gym: gymId, type: 'inquiry' }).lean();
  assert.equal(bell.title, 'New inquiry from Bilal Ahmed');
  assert.equal(bell.link, '/inquiries');
  assert.equal(bell.permission, 'members');

  // Calling again for the same inquiry never sends a second message or a second bell entry.
  assert.deepEqual(await alertNewInquiry({ gymId, inquiry }), { whatsapp: 'duplicate', email: 'off' });
  assert.equal(wahaRequests.length, 1);
  assert.equal(await Notification.countDocuments({ gym: gymId, type: 'inquiry' }), 1);

  // Clearing the number turns WhatsApp alerts off; the bell still gets inquiries.
  const off = await request('/settings/gym', { method: 'PATCH', token: owner.token, body: { inquiryAlertWhatsapp: '' } });
  assert.equal(off.data.inquiryAlertWhatsapp, '');
  const second = await request(`/public/gyms/${gym.slug}/inquiries`, { method: 'POST', body: inquiryBody() });
  assert.equal(second.status, 201);
  await until(() => Notification.countDocuments({ gym: gymId, type: 'inquiry' }).then((n) => n === 2), 'second bell entry');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(wahaRequests.length, 1);

  // The bell preference turns the in-app notification off.
  await request('/settings/gym', { method: 'PATCH', token: owner.token, body: { notificationPrefs: { inquiryAlerts: false } } });
  const third = await request(`/public/gyms/${gym.slug}/inquiries`, { method: 'POST', body: inquiryBody() });
  assert.equal(third.status, 201);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await Notification.countDocuments({ gym: gymId, type: 'inquiry' }), 2);
});

test('a WhatsApp failure never loses the inquiry, and the daily alert cap holds', async () => {
  const owner = await registerOwner();
  const gymId = owner.user.gym?._id || owner.user.gym;
  useFakeWaha(gymId);
  const gym = await Gym.findById(gymId);
  await request('/settings/gym', { method: 'PATCH', token: owner.token, body: { inquiryAlertWhatsapp: '+92 300 1112233' } });

  wahaStatus = 500;
  const sent = await request(`/public/gyms/${gym.slug}/inquiries`, { method: 'POST', body: inquiryBody() });
  assert.equal(sent.status, 201);
  const failed = await until(
    () => GymInquiry.findOne({ _id: sent.data.inquiry._id, 'whatsappAlert.status': 'failed' }),
    'failed alert recorded'
  );
  assert.equal(failed.whatsappAlert.errorCode, 'waha_http_500');
  assert.equal(failed.status, 'new');
  assert.equal(await Notification.countDocuments({ gym: gymId, type: 'inquiry' }), 1);

  // Daily cap: once the day's alerts are used up, further inquiries only reach the bell.
  wahaStatus = 200;
  wahaRequests = [];
  await GymInquiry.insertMany(
    Array.from({ length: INQUIRY_WHATSAPP_ALERTS_PER_DAY }, (_, i) => ({
      gym: gymId,
      name: `Earlier ${i}`,
      phone: '0300-0000000',
      message: 'earlier',
      whatsappAlert: { status: 'sent', at: new Date() },
    }))
  );
  const extra = await GymInquiry.create({ gym: gymId, name: 'Late', phone: '0300-0000001', message: 'late' });
  assert.equal((await alertNewInquiry({ gymId, inquiry: extra })).whatsapp, 'skipped_limit');
  assert.equal(wahaRequests.length, 0);
  assert.equal((await GymInquiry.findById(extra._id)).whatsappAlert.status, 'skipped_limit');

  // Another gym's alert setting is never used for this gym's inquiry, and a gym WAHA is not bound to is refused.
  const other = await registerOwner();
  const otherGymId = other.user.gym?._id || other.user.gym;
  await request('/settings/gym', { method: 'PATCH', token: other.token, body: { inquiryAlertWhatsapp: '0300-9998877' } });
  const otherInquiry = await GymInquiry.create({ gym: otherGymId, name: 'Other', phone: '0300-0000002', message: 'hi' });
  assert.equal((await alertNewInquiry({ gymId: otherGymId, inquiry: otherInquiry })).whatsapp, 'failed');
  assert.equal(wahaRequests.length, 0);
});

test('staff without owner role cannot change the alert number', async () => {
  const owner = await registerOwner();
  const email = `staff-${randomUUID().slice(0, 8)}@gym.test`;
  const created = await request('/staff', { method: 'POST', token: owner.token, body: { name: 'Desk', email, password: 'Password123!', permissions: { members: true } } });
  assert.equal(created.status, 201);
  const login = await request('/auth/login', { method: 'POST', body: { email, password: 'Password123!' } });
  const attempt = await request('/settings/gym', { method: 'PATCH', token: login.data.token, body: { inquiryAlertWhatsapp: '0300-1112233' } });
  assert.equal(attempt.status, 403);
});

test('email alert: Reply-To is the visitor, nothing sent until SMTP is set up, failures recorded', async () => {
  const owner = await registerOwner();
  const gymId = owner.user.gym?._id || owner.user.gym;
  const gym = await Gym.findById(gymId);
  const plan = await MembershipPlan.create({ gym: gymId, name: 'Quarterly', pricePkr: 16000, durationDays: 90 });

  // Without SMTP on the server the owner is told, and saving an address sends nothing.
  for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS']) assert.ok(!process.env[key], `${key} must not be set in tests`);
  assert.deepEqual((await request('/settings/inquiry-alerts', { token: owner.token })).data, { emailConfigured: false });
  assert.equal((await request('/settings/gym', { method: 'PATCH', token: owner.token, body: { inquiryAlertEmail: 'not-an-email' } })).status, 400);
  const saved = await request('/settings/gym', { method: 'PATCH', token: owner.token, body: { inquiryAlertEmail: 'Owner@Example.test' } });
  assert.equal(saved.data.inquiryAlertEmail, 'owner@example.test');
  const early = await GymInquiry.create({ gym: gymId, name: 'Early', phone: '0300-0000003', message: 'hello' });
  assert.equal((await alertNewInquiry({ gymId, inquiry: early })).email, 'off');

  // A test transport builds the real message (headers and all) without sending anything.
  // Owner alerts are collected in `mails`; the visitor's automatic answer in `visitorMails`.
  const mails = [];
  const visitorMails = [];
  let fail = false;
  setMailTransportFactory(() => {
    const builder = nodemailer.createTransport({ streamTransport: true, buffer: true });
    return {
      sendMail: async (message) => {
        if (fail) throw Object.assign(new Error('Invalid login'), { code: 'EAUTH' });
        const info = await builder.sendMail(message);
        (message.to === 'owner@example.test' ? mails : visitorMails).push({ message, raw: info.message.toString() });
        return info;
      },
    };
  });
  assert.deepEqual((await request('/settings/inquiry-alerts', { token: owner.token })).data, { emailConfigured: true });
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';

  const sent = await request(`/public/gyms/${gym.slug}/inquiries`, {
    method: 'POST',
    body: { name: 'Sara <script>', phone: '0321-7654321', email: 'sara@visitor.test', message: 'Fees for <b>students</b>?', interestedPlan: String(plan._id) },
  });
  assert.equal(sent.status, 201);
  await until(() => GymInquiry.findOne({ _id: sent.data.inquiry._id, 'emailAlert.status': 'sent' }), 'email alert sent');
  assert.equal(mails.length, 1);
  const [{ message, raw }] = mails;
  assert.equal(message.to, 'owner@example.test');
  assert.equal(message.replyTo, 'sara@visitor.test');
  assert.match(raw, /^Reply-To: sara@visitor\.test\r?$/m);
  assert.match(raw, /^To: owner@example\.test\r?$/m);
  assert.match(raw, /^From: "?Alert Gym \w+ via GymSmart"? <gymsmart@test\.invalid>\r?$/m);
  assert.ok(message.text.startsWith(`New inquiry on the ${gym.name} public page\n\nName: Sara`));
  assert.doesNotMatch(raw, /^From: .*sara@visitor/m, 'never sent as the visitor');
  assert.match(message.subject, /^New inquiry: Sara <script> \(/);
  assert.ok(message.text.includes('Interested in: Quarterly') && message.text.includes('Reply to this email to answer Sara'));
  assert.ok(message.html.includes('Sara &lt;script&gt;') && message.html.includes('&lt;b&gt;students&lt;/b&gt;'), 'html is escaped');
  assert.ok(!message.html.includes('<script>') && !message.html.includes('<b>students'));
  assert.ok(message.html.includes('http://localhost:5173/inquiries'));

  // The visitor got an automatic answer too (a template here, as Gemini is not configured in tests).
  await until(() => visitorMails.length === 1 || null, 'visitor auto-answer sent');
  assert.equal(visitorMails[0].message.to, 'sara@visitor.test');
  assert.match(visitorMails[0].message.subject, /^We received your inquiry/);
  assert.ok(visitorMails[0].message.text.startsWith('Hi Sara'));

  // A visitor without (or with a malformed) email: no Reply-To, and the email says to call instead.
  const noEmail = await GymInquiry.create({ gym: gymId, name: 'Ali', phone: '0300-0000004', email: 'bad address@x', message: 'hi' });
  assert.equal((await alertNewInquiry({ gymId, inquiry: noEmail })).email, 'sent');
  assert.equal(mails[1].message.replyTo, undefined);
  assert.doesNotMatch(mails[1].raw, /^Reply-To:/m);
  assert.ok(mails[1].message.text.includes('did not leave an email address'));
  assert.equal((await alertNewInquiry({ gymId, inquiry: noEmail })).email, 'duplicate');
  assert.equal(mails.length, 2);

  // An SMTP failure is recorded and the inquiry is kept.
  fail = true;
  const failing = await GymInquiry.create({ gym: gymId, name: 'Zara', phone: '0300-0000005', message: 'hi' });
  assert.equal((await alertNewInquiry({ gymId, inquiry: failing })).email, 'failed');
  const stored = await GymInquiry.findById(failing._id);
  assert.equal(stored.emailAlert.status, 'failed');
  assert.equal(stored.emailAlert.errorCode, 'EAUTH');
  assert.equal(stored.status, 'new');

  // The public page never shows the alert email.
  assert.equal(JSON.stringify((await request(`/public/gyms/${gym.slug}`)).data).includes('owner@example'), false);
});

test('hosted copy (BACKGROUND_WORKERS=false) skips the WhatsApp alert but still rings the bell', async () => {
  const owner = await registerOwner();
  const gymId = owner.user.gym?._id || owner.user.gym;
  useFakeWaha(gymId);
  await request('/settings/gym', { method: 'PATCH', token: owner.token, body: { inquiryAlertWhatsapp: '0300-1112233' } });
  const previous = process.env.BACKGROUND_WORKERS;
  process.env.BACKGROUND_WORKERS = 'false';
  try {
    const inquiry = await GymInquiry.create({ gym: gymId, name: 'Online Visitor', email: 'v@example.test', message: 'hi' });
    assert.deepEqual(await alertNewInquiry({ gymId, inquiry }), { whatsapp: 'off', email: 'off' });
    assert.equal(wahaRequests.length, 0);
    assert.equal(await Notification.countDocuments({ gym: gymId, type: 'inquiry' }), 1);
  } finally {
    if (previous === undefined) delete process.env.BACKGROUND_WORKERS;
    else process.env.BACKGROUND_WORKERS = previous;
  }
});

test('on serverless hosting (VERCEL set) the email alert is sent before the visitor gets a reply', async () => {
  const owner = await registerOwner();
  const gymId = owner.user.gym?._id || owner.user.gym;
  const gym = await Gym.findById(gymId);
  await request('/settings/gym', { method: 'PATCH', token: owner.token, body: { inquiryAlertEmail: 'owner@example.test' } });
  const mails = [];
  setMailTransportFactory(() => ({ sendMail: async (message) => { mails.push(message); return { messageId: 'x' }; } }));
  const previous = { VERCEL: process.env.VERCEL, BACKGROUND_WORKERS: process.env.BACKGROUND_WORKERS };
  process.env.VERCEL = '1';
  process.env.BACKGROUND_WORKERS = 'false';
  try {
    const sent = await request(`/public/gyms/${gym.slug}/inquiries`, {
      method: 'POST',
      body: { name: 'Serverless Visitor', email: 'visitor@example.test', message: 'Do you have evening classes?' },
    });
    assert.equal(sent.status, 201);
    // No waiting: by the time the reply arrived the alert and the visitor's answer were sent.
    assert.equal(mails.filter((m) => m.to === 'owner@example.test').length, 1);
    assert.equal(mails.filter((m) => m.to === 'visitor@example.test').length, 1);
    assert.equal((await GymInquiry.findById(sent.data.inquiry._id)).emailAlert.status, 'sent');
    assert.equal(await Notification.countDocuments({ gym: gymId, type: 'inquiry' }), 1);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
