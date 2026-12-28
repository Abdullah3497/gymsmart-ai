import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'gymsmart-test-only-secret-not-for-production';
process.env.GEMINI_API_KEY = '';
process.env.CHATWOOT_CREDENTIAL_ENCRYPTION_KEY = randomUUID().replace(/-/g, '').repeat(2);

const { app } = await import('../src/index.js');
const { ChatwootInboundSyncJob, ChatwootMessage, CustomerMessage, Gym, GymInquiry, Member, MembershipPlan } = await import(
  '../src/models/index.js'
);
const { processCustomerMessages } = await import('../src/services/customerMessages.js');
const { draftInquiryAnswer } = await import('../src/services/inquiryResponder.js');
const { findChatSubject } = await import('../src/services/chatwoot.js');
const { buildAutoReplyPrompt } = await import('../src/services/whatsappAutoReply.js');
const { setMailTransportFactory } = await import('../src/services/mailer.js');

/**
 * Customer-facing workflows: inquiry auto-answers and replies, welcome messages, receipts,
 * renewal notices, and WhatsApp messages from non-members (leads). Uses an in-memory database,
 * a fake WAHA server and a fake mail transport: nothing real is ever sent.
 */

const TEST_DB_NAME = 'gymsmart_workflows_test';
const KEYS = ['WAHA_API_URL', 'WAHA_API_KEY', 'WAHA_SESSION', 'WAHA_SESSION_GYM_ID', 'WAHA_WEBHOOK_SECRET', 'SMTP_HOST', 'BACKGROUND_WORKERS', 'VERCEL'];
let mongo;
let server;
let baseUrl;
let waha;
let wahaRequests = [];
let wahaStatus = 200;
let mails = [];
const savedEnv = {};

before(async () => {
  mongo = await MongoMemoryServer.create({ instance: { dbName: TEST_DB_NAME } });
  await mongoose.connect(mongo.getUri(TEST_DB_NAME), { dbName: TEST_DB_NAME });
  await Promise.all(Object.values(mongoose.connection.models).map((m) => m.init()));
  server = app.listen(0);
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  waha = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      wahaRequests.push({ path: req.url, body: JSON.parse(body || '{}') });
      res.writeHead(wahaStatus, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(wahaStatus === 200 ? { id: `fake-${wahaRequests.length}` } : { error: 'down' }));
    });
  });
  waha.listen(0, '127.0.0.1');
  await once(waha, 'listening');
  for (const key of KEYS) savedEnv[key] = process.env[key];
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  wahaRequests = [];
  wahaStatus = 200;
  mails = [];
  setMailTransportFactory(() => ({
    sendMail: async (message) => {
      mails.push(message);
      return { messageId: `m-${mails.length}` };
    },
  }));
});

afterEach(() => {
  setMailTransportFactory(null);
  for (const key of KEYS) {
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

async function request(path, { method = 'GET', token, body, headers = {} } = {}) {
  const all = { ...headers };
  if (token) all.Authorization = `Bearer ${token}`;
  if (body !== undefined) all['Content-Type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, { method, headers: all, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}

async function setup() {
  const suffix = randomUUID().slice(0, 8);
  const { status, data } = await request('/auth/register', {
    method: 'POST',
    body: { gymName: `Flow Gym ${suffix}`, ownerName: 'Owner', email: `owner-${suffix}@gym.test`, password: 'Password123!' },
  });
  assert.equal(status, 201);
  const gymId = data.user.gym?._id || data.user.gym;
  const gym = await Gym.findByIdAndUpdate(gymId, { $set: { whatsappNumber: '0300-1110000', openingHours: '6 AM – 10 PM' } }, { returnDocument: 'after' });
  const plan = await MembershipPlan.create({ gym: gymId, name: 'Monthly Basic', pricePkr: 3000, durationDays: 30 });
  process.env.WAHA_API_URL = `http://127.0.0.1:${waha.address().port}`;
  process.env.WAHA_API_KEY = 'k'.repeat(40);
  process.env.WAHA_SESSION = 'default';
  process.env.WAHA_SESSION_GYM_ID = String(gymId);
  process.env.WAHA_WEBHOOK_SECRET = `test-waha-webhook-secret-${randomUUID()}-long-enough`;
  return { token: data.token, gymId, gym, plan };
}

async function until(check, label) {
  for (let i = 0; i < 100; i += 1) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.fail(`timed out waiting for ${label}`);
}

test('an inquiry gets an automatic answer by email and WhatsApp, once', async () => {
  const { gym, gymId, plan } = await setup();
  const sent = await request(`/public/gyms/${gym.slug}/inquiries`, {
    method: 'POST',
    body: { name: 'Hina Akhtar', email: 'hina@visitor.test', phone: '0321-5550001', message: 'What are your fees?', interestedPlan: String(plan._id) },
  });
  assert.equal(sent.status, 201);
  const inquiry = await until(() => GymInquiry.findOne({ _id: sent.data.inquiry._id, 'autoResponse.status': 'sent' }), 'auto answer');
  assert.equal(inquiry.autoResponse.author, 'template', 'Gemini is off in tests, so the template answers');
  assert.equal(inquiry.whatsappChatId, '923215550001@c.us');

  const visitorMail = mails.find((m) => m.to === 'hina@visitor.test');
  assert.ok(visitorMail, 'visitor emailed');
  assert.match(visitorMail.subject, /^We received your inquiry/);
  assert.ok(visitorMail.text.includes('Monthly Basic: PKR 3,000 for 30 days'));
  assert.ok(visitorMail.text.includes('What are your fees?'), 'quotes their inquiry');

  const queued = await CustomerMessage.findOne({ inquiry: inquiry._id, channel: 'whatsapp' });
  assert.equal(queued.status, 'queued');
  assert.equal(queued.recipient, '923215550001');
  assert.deepEqual(await processCustomerMessages(), { sent: 1, failed: 0 });
  assert.equal(wahaRequests.length, 1);
  assert.equal(wahaRequests[0].body.chatId, '923215550001@c.us');

  // Never answered twice.
  const { autoRespondToInquiry } = await import('../src/services/inquiryResponder.js');
  assert.deepEqual(await autoRespondToInquiry({ gymId, inquiry }), { email: 'duplicate', whatsapp: 'duplicate' });
  assert.equal(await CustomerMessage.countDocuments({ inquiry: inquiry._id }), 2);
});

test('the AI writes the inquiry answer when available, and the template covers AI failures', async () => {
  const gym = { name: 'G', openingHours: '6-10' };
  const inquiry = { name: 'Ali Raza', message: 'Do you have yoga?' };
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  try {
    let prompt = '';
    const ai = await draftInquiryAnswer({ gym, inquiry, plans: [], planName: '', generate: async (p) => ((prompt = p), { reply: 'Hi Ali, yes we do.' }) });
    assert.deepEqual(ai, { text: 'Hi Ali, yes we do.', author: 'ai' });
    assert.ok(prompt.includes('Do you have yoga?') && prompt.includes('use only these'));
    const fallback = await draftInquiryAnswer({ gym, inquiry, plans: [], planName: '', generate: async () => { throw new Error('quota'); } });
    assert.equal(fallback.author, 'template');
    assert.ok(fallback.text.startsWith('Hi Ali,'));
  } finally {
    process.env.GEMINI_API_KEY = prev;
  }
});

test('staff reply to an inquiry by email/WhatsApp; it shows in the inquiry conversation', async () => {
  const { token, gym } = await setup();
  const sent = await request(`/public/gyms/${gym.slug}/inquiries`, {
    method: 'POST',
    body: { name: 'Bilal', email: 'bilal@visitor.test', phone: '0300-5550002', message: 'Timings on Sunday?' },
  });
  const id = sent.data.inquiry._id;
  await until(() => GymInquiry.findOne({ _id: id, 'autoResponse.status': 'sent' }), 'auto answer');

  assert.equal((await request(`/inquiries/${id}/reply`, { method: 'POST', token, body: { message: '  ' } })).status, 400);
  const reply = await request(`/inquiries/${id}/reply`, { method: 'POST', token, body: { message: 'We are closed on Sunday.' } });
  assert.equal(reply.status, 201);
  assert.deepEqual(reply.data.result, { email: 'sent', whatsapp: 'queued' });
  assert.equal(reply.data.inquiry.status, 'contacted', 'replying marks the inquiry contacted');
  const staffMail = mails.find((m) => m.subject.startsWith('Re: your inquiry'));
  assert.ok(staffMail.text.startsWith('Hi Bilal,\n\nWe are closed on Sunday.'));

  const thread = await request(`/inquiries/${id}/messages`, { token });
  assert.equal(thread.status, 200);
  const kinds = thread.data.messages.map((m) => `${m.kind}:${m.channel}`);
  assert.deepEqual(kinds.sort(), ['inquiry_ack:email', 'inquiry_ack:whatsapp', 'inquiry_reply:email', 'inquiry_reply:whatsapp'].sort());
  assert.ok(thread.data.messages.find((m) => m.kind === 'inquiry_reply').createdBy?.name === 'Owner');

  // Email-only channel choice, and an inquiry with no contact details cannot be replied to.
  const emailOnly = await request(`/inquiries/${id}/reply`, { method: 'POST', token, body: { message: 'Email only', channels: ['email'] } });
  assert.deepEqual(emailOnly.data.result, { email: 'sent', whatsapp: 'off' });
  const bare = await GymInquiry.create({ gym: thread.data.inquiry.gym, name: 'X', message: 'hi' });
  assert.equal((await request(`/inquiries/${bare._id}/reply`, { method: 'POST', token, body: { message: 'hello' } })).status, 400);
});

test('converting an inquiry welcomes the new member; adding a member can skip the welcome', async () => {
  const { token, gym, plan } = await setup();
  const sent = await request(`/public/gyms/${gym.slug}/inquiries`, {
    method: 'POST',
    body: { name: 'Sana Iqbal', email: 'sana@visitor.test', phone: '0333-5550003', message: 'I want to join' },
  });
  await until(() => GymInquiry.findOne({ _id: sent.data.inquiry._id, 'autoResponse.status': 'sent' }), 'auto answer');
  const converted = await request(`/inquiries/${sent.data.inquiry._id}/convert`, {
    method: 'POST',
    token,
    body: { planId: String(plan._id), amountPaid: 1000, method: 'cash' },
  });
  assert.equal(converted.status, 201);
  assert.deepEqual(converted.data.welcome, { email: 'sent', whatsapp: 'queued' });
  const welcomeMail = mails.find((m) => m.to === 'sana@visitor.test' && m.subject.startsWith('Welcome'));
  assert.ok(welcomeMail.text.includes(`member code is ${converted.data.member.memberCode}`));
  assert.ok(welcomeMail.text.includes('Plan: Monthly Basic'));
  assert.ok(welcomeMail.text.includes('Paid: PKR 1,000 · Remaining: PKR 2,000'));
  const memberId = converted.data.member._id;
  assert.equal(await CustomerMessage.countDocuments({ member: memberId, kind: 'welcome' }), 2);

  const history = await request(`/members/${memberId}/messages`, { token });
  assert.deepEqual(history.data.map((m) => `${m.kind}:${m.channel}`).sort(), ['welcome:email', 'welcome:whatsapp']);

  const quiet = await request('/members', { method: 'POST', token, body: { fullName: 'No Notice', phone: '0300-5550099', notifyMember: false } });
  assert.equal(quiet.status, 201);
  assert.equal(quiet.data.welcome, null);
  assert.equal(await CustomerMessage.countDocuments({ member: quiet.data._id }), 0);
});

test('payments send a receipt and renewals send a confirmation', async () => {
  const { token, plan } = await setup();
  const created = await request('/members', {
    method: 'POST',
    token,
    body: { fullName: 'Usman Tariq', phone: '0300-5550004', email: 'usman@member.test', planId: String(plan._id), amountPaid: 0, method: 'cash' },
  });
  assert.equal(created.status, 201);
  const memberId = created.data._id;
  const paid = await request('/payments', { method: 'POST', token, body: { memberId, amountPaid: 1500, method: 'cash' } });
  assert.equal(paid.status, 201);
  assert.deepEqual(paid.data.receipt, { email: 'sent', whatsapp: 'queued' });
  const receipt = mails.find((m) => m.subject.startsWith('Payment receipt'));
  assert.ok(receipt.text.includes('Amount: PKR 1,500'));
  assert.ok(receipt.text.includes('Remaining balance: PKR 1,500'));

  const renewed = await request(`/members/${memberId}/renew`, { method: 'POST', token, body: { planId: String(plan._id), amountPaid: 3000, method: 'cash' } });
  assert.equal(renewed.status, 200);
  assert.deepEqual(renewed.data.notification, { email: 'sent', whatsapp: 'queued' });
  const confirmation = mails.find((m) => m.subject.startsWith('Membership renewed'));
  assert.ok(confirmation.text.includes('Payment: fully paid'));
  const kinds = (await CustomerMessage.find({ member: memberId, channel: 'whatsapp' })).map((m) => m.kind).sort();
  assert.deepEqual(kinds, ['payment_receipt', 'renewal_confirmation', 'welcome']);
});

test('queued WhatsApp: hosted copy only queues; failures retry only when WAHA was not reached', async () => {
  const { token } = await setup();
  process.env.BACKGROUND_WORKERS = 'false';
  const created = await request('/members', { method: 'POST', token, body: { fullName: 'Queue Test', phone: '0300-5550005' } });
  assert.equal(created.status, 201);
  assert.equal(wahaRequests.length, 0, 'the hosted copy never contacts WAHA');
  const doc = await CustomerMessage.findOne({ member: created.data._id, channel: 'whatsapp' });
  assert.equal(doc.status, 'queued');

  // WAHA reachable but failing (500): retried later.
  wahaStatus = 500;
  await processCustomerMessages();
  let stored = await CustomerMessage.findById(doc._id);
  assert.equal(stored.status, 'queued');
  assert.equal(stored.attemptCount, 1);
  assert.ok(stored.nextAttemptAt > new Date());

  // Next attempt succeeds.
  wahaStatus = 200;
  await CustomerMessage.updateOne({ _id: doc._id }, { $set: { nextAttemptAt: new Date(0) } });
  assert.deepEqual(await processCustomerMessages(), { sent: 1, failed: 0 });
  stored = await CustomerMessage.findById(doc._id);
  assert.equal(stored.status, 'sent');

  // A send interrupted mid-way is never repeated (it may have arrived).
  await CustomerMessage.updateOne({ _id: doc._id }, { $set: { status: 'sending', sendingAt: new Date(Date.now() - 10 * 60 * 1000) } });
  const before = wahaRequests.length;
  await processCustomerMessages();
  assert.equal((await CustomerMessage.findById(doc._id)).status, 'failed');
  assert.equal(wahaRequests.length, before);
});

test('WhatsApp from a non-member becomes a lead that reaches Chatwoot, and moves to the member on conversion', async () => {
  const { token, gymId, plan } = await setup();
  const headers = { 'X-WAHA-Webhook-Secret': process.env.WAHA_WEBHOOK_SECRET };
  const inbound = (id, body) => ({
    event: 'message',
    session: 'default',
    payload: {
      from: '923459990001@c.us',
      fromMe: false,
      id: { _serialized: `false_923459990001@c.us_${id}` },
      body,
      _data: { notifyName: 'Kamran' },
      timestamp: Math.floor(Date.now() / 1000),
    },
  });
  const first = await request('/integrations/waha/webhook', { method: 'POST', body: inbound('l-1', 'Salam, fees kitni hai?'), headers });
  assert.equal(first.status, 200);
  assert.equal(first.data.queued, true, 'no longer ignored');
  const lead = await GymInquiry.findOne({ gym: gymId, source: 'whatsapp' });
  assert.equal(lead.name, 'Kamran');
  assert.equal(lead.phone, '+923459990001');
  assert.equal(lead.message, 'Salam, fees kitni hai?');
  const msg = await ChatwootMessage.findOne({ providerMessageId: 'false_923459990001@c.us_l-1' });
  assert.equal(String(msg.member), String(lead._id));
  assert.ok(await ChatwootInboundSyncJob.exists({ message: msg._id }), 'queued for Chatwoot');

  // The second message joins the same lead.
  await request('/integrations/waha/webhook', { method: 'POST', body: inbound('l-2', 'Timings?'), headers });
  assert.equal(await GymInquiry.countDocuments({ gym: gymId, source: 'whatsapp' }), 1);

  // The lead is a valid chat subject, and the AI is told it is not a member yet.
  const subject = await findChatSubject(gymId, lead._id);
  assert.equal(subject.isLead, true);
  assert.equal(subject.phone, '+923459990001');
  const prompt = buildAutoReplyPrompt({ gym: { name: 'G' }, plans: [], member: subject, history: [], messages: ['hi'] });
  assert.ok(prompt.includes('NOT a member yet'));

  // The lead's WhatsApp chat appears in its inquiry conversation.
  const thread = await request(`/inquiries/${lead._id}/messages`, { token });
  assert.deepEqual(thread.data.messages.filter((m) => m.kind === 'whatsapp_chat').map((m) => m.text), ['Salam, fees kitni hai?', 'Timings?']);

  // Converting the lead moves the chat to the member; later messages go to the member directly.
  const converted = await request(`/inquiries/${lead._id}/convert`, { method: 'POST', token, body: { planId: String(plan._id), amountPaid: 0, method: 'cash' } });
  assert.equal(converted.status, 201);
  const memberId = converted.data.member._id;
  assert.equal(await ChatwootMessage.countDocuments({ member: memberId }), 2);
  assert.equal(await ChatwootMessage.countDocuments({ member: lead._id }), 0);
  await request('/integrations/waha/webhook', { method: 'POST', body: inbound('l-3', 'Thanks!'), headers });
  assert.equal(String((await ChatwootMessage.findOne({ providerMessageId: 'false_923459990001@c.us_l-3' })).member), String(memberId));
  assert.equal(await GymInquiry.countDocuments({ gym: gymId, source: 'whatsapp' }), 1, 'no new lead for a member');
});

test('adding a member directly with a lead\'s phone takes over the lead and its chat', async () => {
  const { token, gymId } = await setup();
  const headers = { 'X-WAHA-Webhook-Secret': process.env.WAHA_WEBHOOK_SECRET };
  await request('/integrations/waha/webhook', {
    method: 'POST',
    headers,
    body: {
      event: 'message',
      session: 'default',
      payload: { from: '923459990002@c.us', fromMe: false, id: { _serialized: 'false_923459990002@c.us_d-1' }, body: 'Hello', timestamp: Math.floor(Date.now() / 1000) },
    },
  });
  const lead = await GymInquiry.findOne({ gym: gymId, source: 'whatsapp' });
  assert.equal(lead.name, 'WhatsApp +923459990002', 'named by number when WhatsApp gives no name');
  const created = await request('/members', { method: 'POST', token, body: { fullName: 'Direct Add', phone: '0345-9990002' } });
  assert.equal(created.status, 201);
  const updated = await GymInquiry.findById(lead._id);
  assert.equal(updated.status, 'converted');
  assert.equal(String(updated.convertedMember), String(created.data._id));
  assert.equal(await ChatwootMessage.countDocuments({ member: created.data._id }), 1);
  assert.ok(await Member.exists({ _id: created.data._id }));
});
