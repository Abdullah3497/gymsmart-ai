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
const { ChatwootMessage, CustomerMessage, Gym, GymInquiry, MembershipPlan } = await import(
  '../src/models/index.js'
);
const { processCustomerMessages } = await import('../src/services/customerMessages.js');
const { draftInquiryAnswer } = await import('../src/services/inquiryResponder.js');
const { setMailTransportFactory } = await import('../src/services/mailer.js');

/**
 * Customer-facing workflows: inquiry auto-answers and replies, welcome messages, receipts,
 * renewal notices, and new members added to Chatwoot. Uses an in-memory database,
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

test('a new member is added to Chatwoot, assigned to the AI agent, with their welcome message once', async () => {
  const { token } = await setup();
  // A fake Chatwoot that records requests (no real Chatwoot is contacted).
  const cw = [];
  const chatwoot = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      cw.push({ method: req.method, path: url.pathname, body: body ? JSON.parse(body) : null });
      const send = (data) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (url.pathname === '/api/v1/profile') return send({ id: 42 }); // the AI agent's Chatwoot user
      if (url.pathname.endsWith('/assignments')) return send({ id: 42 });
      if (url.pathname.endsWith('/contacts/search')) return send({ payload: [] });
      if (req.method === 'POST' && url.pathname.endsWith('/contacts')) {
        return send({ payload: { contact: { id: 501, contact_inboxes: [{ inbox: { id: 77 }, source_id: 'src-501' }] } } });
      }
      if (url.pathname.endsWith('/contacts/501/conversations')) return send({ payload: [] });
      if (req.method === 'POST' && url.pathname.endsWith('/conversations')) return send({ id: 901, status: 'open' });
      if (url.pathname.endsWith('/conversations/901/messages')) return send(req.method === 'POST' ? { id: 1001 } : { payload: [] });
      return send({});
    });
  });
  chatwoot.listen(0, '127.0.0.1');
  await once(chatwoot, 'listening');
  try {
    const configured = await request('/settings/integrations/chatwoot', {
      method: 'PATCH',
      token,
      body: {
        baseUrl: `http://127.0.0.1:${chatwoot.address().port}`,
        accountId: '123',
        inboxId: '77',
        apiToken: `test-chatwoot-api-token-${randomUUID()}-long-enough`,
        webhookSecret: `test-chatwoot-webhook-secret-${randomUUID()}-long-enough`,
        aiApiToken: `test-chatwoot-ai-token-${randomUUID()}`,
      },
    });
    assert.equal(configured.status, 200);

    // A member registered before this feature (not queued) is never added to Chatwoot.
    const { Member } = await import('../src/models/index.js');
    const old = await request('/members', { method: 'POST', token, body: { fullName: 'Old Member', phone: '0300-5550008', notifyMember: false } });
    await Member.updateOne({ _id: old.data._id }, { $set: { 'chatwootOnboarding.status': '' } });

    const created = await request('/members', { method: 'POST', token, body: { fullName: 'Chatwoot Member', phone: '0300-5550007' } });
    assert.equal(created.status, 201);
    assert.equal(cw.length, 0, 'nothing reaches Chatwoot until the gym computer sends the WhatsApp');
    assert.deepEqual(await processCustomerMessages(), { sent: 1, failed: 0 });

    assert.ok(cw.some((r) => r.method === 'POST' && r.path.endsWith('/contacts') && r.body.name === 'Chatwoot Member'), 'contact created');
    assert.ok(!cw.some((r) => r.method === 'POST' && r.path.endsWith('/contacts') && r.body.name === 'Old Member'), 'old member never added');
    const assignIndex = cw.findIndex((r) => r.method === 'POST' && r.path.endsWith('/conversations/901/assignments'));
    assert.ok(assignIndex >= 0, 'conversation assigned');
    assert.equal(cw[assignIndex].body.assignee_id, 42, 'assigned to the AI agent');
    const onboarded = await Member.findById(created.data._id);
    assert.equal(onboarded.chatwootOnboarding.status, 'done');
    assert.equal(onboarded.chatwootOnboarding.assignedToAi, true);
    const note = cw.find((r) => r.method === 'POST' && r.path.endsWith('/conversations/901/messages'));
    assert.ok(cw.indexOf(note) > assignIndex, 'assigned before the welcome is posted');
    assert.equal(note.body.private, true);
    assert.ok(note.body.content.startsWith('Welcome message sent on WhatsApp by GymSmart:'));
    assert.match(note.body.source_id, /^gymsmart-notice:/);
    const stored = await ChatwootMessage.findOne({ member: created.data._id, private: true });
    assert.equal(stored.syncStatus, 'synced');
    assert.equal(stored.whatsappStatus, '', 'a notice never counts as a staff reply (the AI keeps answering)');

    // The same notice is never posted twice.
    const { addMemberNoticeToChatwoot } = await import('../src/services/chatwoot.js');
    const posts = cw.filter((r) => r.method === 'POST' && r.path.endsWith('/messages')).length;
    const doc = await CustomerMessage.findOne({ member: created.data._id, channel: 'whatsapp' });
    assert.equal(await addMemberNoticeToChatwoot({ gymId: doc.gym, memberId: doc.member, noticeId: doc._id, text: 'x' }), 'duplicate');
    assert.equal(cw.filter((r) => r.method === 'POST' && r.path.endsWith('/messages')).length, posts);
  } finally {
    chatwoot.close();
    await once(chatwoot, 'close');
  }
});

test("an inquiry visitor's email reply shows in the inquiry; only their mail is read, nothing marked read", async () => {
  const { token, gym } = await setup();
  const sent = await request(`/public/gyms/${gym.slug}/inquiries`, {
    method: 'POST',
    body: { name: 'Shahab Test', email: 'shahab@visitor.test', message: 'Fees?' },
  });
  const inquiryId = sent.data.inquiry._id;
  const answer = await until(() => CustomerMessage.findOne({ inquiry: inquiryId, channel: 'email', status: 'sent' }), 'auto answer');

  const later = new Date(answer.sentAt.getTime() + 60_000);
  const raw = (from, id, body) =>
    Buffer.from(`From: ${from}\r\nTo: gym@gym.test\r\nSubject: Re: We received your inquiry\r\nMessage-ID: <${id}>\r\nContent-Type: text/plain\r\n\r\n${body}`);
  const mailbox = [
    { uid: 1, from: 'shahab@visitor.test', date: new Date(answer.sentAt.getTime() - 3_600_000), source: raw('shahab@visitor.test', 'old@x', 'Older mail') },
    { uid: 2, from: 'shahab@visitor.test', date: later, source: raw('Shahab <shahab@visitor.test>', 'reply@x', 'Yes, I want to become a member now.\n\nOn Mon, 29 Dec 2026, Gym wrote:\n> Hi Shahab') },
    { uid: 3, from: 'notshahab@visitor.test', date: later, source: raw('notshahab@visitor.test', 'other@x', 'Someone else') },
  ];
  const searches = [];
  const fetched = [];
  const { checkEmailReplies, setImapClientFactory } = await import('../src/services/emailReplies.js');
  setImapClientFactory(() => ({
    connect: async () => {},
    logout: async () => {},
    getMailboxLock: async () => ({ release() {} }),
    // Substring match, like IMAP FROM search.
    search: async (query) => {
      searches.push(query.from);
      return mailbox.filter((m) => m.from.includes(query.from)).map((m) => m.uid);
    },
    fetch: async function* (uids, query) {
      assert.equal(query.source, true);
      assert.equal(query.markSeen, undefined, 'never marks mail as read');
      for (const m of mailbox.filter((x) => uids.includes(x.uid))) {
        fetched.push(m.uid);
        yield { uid: m.uid, internalDate: m.date, envelope: { from: [{ address: m.from }] }, source: m.source };
      }
    },
  }));
  const env = { SMTP_HOST: 'smtp.gmail.com', SMTP_USER: 'gym@gym.test', SMTP_PASS: 'app-password' };
  try {
    assert.deepEqual(await checkEmailReplies({ env }), { saved: 1, checked: 1 });
    assert.deepEqual(searches, ['shahab@visitor.test'], 'only open inquiries we emailed are searched');

    const thread = await request(`/inquiries/${inquiryId}/messages`, { token });
    const reply = thread.data.messages.find((m) => m.direction === 'incoming');
    assert.equal(reply.text, 'Yes, I want to become a member now.', 'quoted text removed');
    assert.equal(reply.kind, 'inquiry_customer_reply');
    const inquiry = await GymInquiry.findById(inquiryId);
    assert.ok(inquiry.lastCustomerReplyAt);
    const { Notification } = await import('../src/models/index.js');
    assert.equal(await Notification.countDocuments({ title: 'Shahab Test replied to your email' }), 1);

    // Checking again saves nothing new; converted inquiries are still checked, closed ones are not.
    assert.deepEqual(await checkEmailReplies({ env }), { saved: 0, checked: 1 });
    await GymInquiry.updateOne({ _id: inquiryId }, { $set: { status: 'converted' } });
    assert.deepEqual(await checkEmailReplies({ env }), { saved: 0, checked: 1 });
    await GymInquiry.updateOne({ _id: inquiryId }, { $set: { status: 'closed' } });
    assert.deepEqual(await checkEmailReplies({ env }), { saved: 0, checked: 0 });
    assert.deepEqual(await checkEmailReplies({ env: { ...env, EMAIL_REPLIES: 'false' } }), { saved: 0, checked: 0 });
    // An inquiry made with the gym's own address is never read (that mail is GymSmart's own alerts).
    await GymInquiry.updateOne({ _id: inquiryId }, { $set: { status: 'new' } });
    assert.deepEqual(await checkEmailReplies({ env: { ...env, SMTP_USER: 'shahab@visitor.test' } }), { saved: 0, checked: 0 });
  } finally {
    setImapClientFactory(null);
  }
});

test('the AI is told public trainers and shop products, never phone numbers, costs or stock counts', async () => {
  const { gymId } = await setup();
  const { Product, Trainer } = await import('../src/models/index.js');
  const { loadGymExtras } = await import('../src/services/gymFacts.js');
  const { buildAutoReplyPrompt } = await import('../src/services/whatsappAutoReply.js');
  const { buildInquiryAnswerPrompt } = await import('../src/services/inquiryResponder.js');
  const base = { gym: gymId, phone: '0300-9990001', joiningDate: new Date(), status: 'active' };
  await Trainer.create({ ...base, name: 'Usman Tariq', specialization: 'Strength', experienceYears: 7, showOnPublicPage: true, availability: [{ day: 1, start: '06:00', end: '12:00' }] });
  await Trainer.create({ ...base, name: 'Hidden Trainer', phone: '0300-9990002', showOnPublicPage: false });
  await Product.create({ gym: gymId, name: 'Whey Protein', category: 'supplements', pricePkr: 5000, costPkr: 3100, stockQty: 17 });
  await Product.create({ gym: gymId, name: 'Creatine', category: 'supplements', pricePkr: 3000, stockQty: 0 });
  await Product.create({ gym: gymId, name: 'Old Item', pricePkr: 10, stockQty: 3, isActive: false });
  const extras = await loadGymExtras(gymId);
  const gym = { name: 'Flow Gym', facilities: ['Parking'], services: [{ title: 'Personal training' }] };
  const prompts = [
    buildAutoReplyPrompt({ gym, plans: [], member: { fullName: 'Shahab Hassan' }, history: [], messages: ['What supplements are available?'], ...extras }),
    buildInquiryAnswerPrompt({ gym, plans: [], inquiry: { name: 'Shahab', message: 'Trainers?' }, ...extras }),
  ];
  for (const prompt of prompts) {
    assert.ok(prompt.includes('- Usman Tariq (Strength, 7 years experience); available Mon 06:00-12:00'));
    assert.ok(prompt.includes('- Whey Protein (supplements): PKR 5,000, in stock'));
    assert.ok(prompt.includes('- Creatine (supplements): PKR 3,000, out of stock'));
    assert.ok(prompt.includes('Facilities: Parking') && prompt.includes('Personal training'));
    for (const secret of ['Hidden Trainer', '0300-999', '3100', '3,100', '17', 'Old Item']) assert.ok(!prompt.includes(secret), secret);
  }
});

test('scanning the same QR again checks the member out; manual check-in still blocked twice', async () => {
  const { token, plan } = await setup();
  const created = await request('/members', { method: 'POST', token, body: { fullName: 'Qr Member', phone: '0300-5550011', planId: String(plan._id), amountPaid: 3000, method: 'cash', notifyMember: false } });
  const qrCode = `GYMSMART:${created.data.memberCode}`;
  const first = await request('/attendance/check-in', { method: 'POST', token, body: { qrCode } });
  assert.equal(first.status, 201);
  assert.equal(first.data.action, 'check_in');

  const tooSoon = await request('/attendance/check-in', { method: 'POST', token, body: { qrCode } });
  assert.equal(tooSoon.status, 409, 'a double scan right after check-in does not check out');
  assert.match(tooSoon.data.message, /just checked in/);

  const { Attendance } = await import('../src/models/index.js');
  await Attendance.updateOne({ _id: first.data._id }, { $set: { checkInAt: new Date(Date.now() - 75 * 60000) } });
  const out = await request('/attendance/check-in', { method: 'POST', token, body: { qrCode } });
  assert.equal(out.status, 200);
  assert.equal(out.data.action, 'check_out');
  assert.equal(out.data.minutesInside, 75);
  assert.ok((await Attendance.findById(first.data._id)).checkOutAt);

  const again = await request('/attendance/check-in', { method: 'POST', token, body: { qrCode } });
  assert.equal(again.status, 409);
  assert.match(again.data.message, /already checked in and out today/);
  assert.equal(await Attendance.countDocuments({ member: created.data._id }), 1);
});

test('"we miss you" goes once per absence streak, only to new members, after the set number of days', async () => {
  const { token, plan, gymId } = await setup();
  const { Attendance, Member } = await import('../src/models/index.js');
  const { runMissYou } = await import('../src/services/automations.js');
  const add = (fullName, phone) =>
    request('/members', { method: 'POST', token, body: { fullName, phone, email: `${phone.replace(/\D/g, '')}@m.test`, planId: String(plan._id), amountPaid: 3000, method: 'cash', notifyMember: false } });
  const absent = (await add('Absent Member', '0300-5550021')).data;
  const regular = (await add('Regular Member', '0300-5550022')).data;
  const old = (await add('Old Member', '0300-5550023')).data;
  await Member.updateOne({ _id: old._id }, { $set: { 'chatwootOnboarding.status': '' } }); // registered before automations

  const day = 24 * 60 * 60 * 1000;
  assert.equal(await runMissYou({ now: new Date(Date.now() + 4 * day) }), 0, 'not yet: 3 days missed');
  // The regular member visited 2 days ago (relative to the check below).
  await Attendance.create({ gym: gymId, member: regular._id, checkInAt: new Date(Date.now() + 4 * day), dateKey: 'x-regular' });

  const later = new Date(Date.now() + 6 * day + 60_000);
  assert.equal(await runMissYou({ now: later }), 1);
  const sentTo = await CustomerMessage.find({ kind: 'miss_you' });
  assert.deepEqual([...new Set(sentTo.map((m) => String(m.member)))], [String(absent._id)]);
  assert.deepEqual(sentTo.map((m) => m.channel).sort(), ['email', 'whatsapp']);
  assert.match(sentTo[0].text, /We haven't seen you at .* for 5 days\. We miss you!/);

  assert.equal(await runMissYou({ now: new Date(later.getTime() + 2 * day) }), 0, 'one message per streak');
  // After a new visit, a new streak can trigger again (at least a week later).
  await Attendance.create({ gym: gymId, member: absent._id, checkInAt: new Date(later.getTime() + 3 * day), dateKey: 'x-back' });
  // Both the returning member's new streak and the regular member (now away 11 days) qualify.
  assert.equal(await runMissYou({ now: new Date(later.getTime() + 10 * day) }), 2);

  const off = await request('/settings/gym', { method: 'PATCH', token, body: { automations: { missYou: false, missYouAfterDays: 4 } } });
  assert.equal(off.status, 200);
  assert.equal(off.data.automations.missYou, false);
  assert.equal(off.data.automations.missYouAfterDays, 4);
  assert.equal((await request('/settings/gym', { method: 'PATCH', token, body: { automations: { missYouAfterDays: 1 } } })).status, 400);
  assert.equal(await runMissYou({ now: new Date(later.getTime() + 40 * day) }), 0, 'switched off');
});

test('the owner gets one daily report by email and WhatsApp at the report hour', async () => {
  const { token, plan, gymId } = await setup();
  const { startOfGymDay } = await import('../src/utils/dates.js');
  const { runDailyReports } = await import('../src/services/automations.js');
  await Gym.updateOne({ _id: gymId }, { $set: { inquiryAlertWhatsapp: '0333-1112222' } });
  await request('/members', { method: 'POST', token, body: { fullName: 'Report Member', phone: '0300-5550031', planId: String(plan._id), amountPaid: 2000, method: 'cash', notifyMember: false } });
  const dayStart = startOfGymDay(new Date());

  assert.equal(await runDailyReports({ now: new Date(dayStart.getTime() + 10 * 3600_000) }), 0, 'before 9 PM');
  assert.equal(await runDailyReports({ now: new Date(dayStart.getTime() + 23 * 3600_000) }), 1);
  assert.equal(await runDailyReports({ now: new Date(dayStart.getTime() + 23.5 * 3600_000) }), 0, 'once a day');

  const owner = await mongoose.connection.db.collection('users').findOne({ gym: new mongoose.Types.ObjectId(String(gymId)), role: 'owner' });
  const mail = mails.find((m) => m.to === owner.email);
  assert.ok(mail, 'emailed to the owner');
  assert.match(mail.subject, /daily report/);
  for (const line of ['New members: 1 (Report Member)', 'Money collected: PKR 2,000 from 1 payment', 'Outstanding balances: PKR 1,000 across 1 membership', 'Check-ins: 0']) {
    assert.ok(mail.text.includes(line), line);
  }
  const wa = await CustomerMessage.findOne({ kind: 'owner_daily_report', channel: 'whatsapp' });
  assert.equal(wa.recipient, '923331112222');
  const { Notification } = await import('../src/models/index.js');
  assert.equal(await Notification.countDocuments({ gym: gymId, title: /^Daily report/ }), 1);
});

test('portal sign-in details are sent with the password filled in only at send time, never stored', async () => {
  const { token } = await setup();
  const password = 'Portal-Pass-77';
  const created = await request('/members', {
    method: 'POST',
    token,
    body: { fullName: 'Portal Member', phone: '0300-5550041', email: 'portal@m.test', portalPassword: password },
  });
  assert.equal(created.status, 201);
  assert.deepEqual(created.data.portal, { email: 'sent', whatsapp: 'queued' });

  const mail = mails.find((m) => m.to === 'portal@m.test' && /member portal/.test(m.subject));
  assert.ok(mail.text.includes(`Password: ${password}`), 'the email carries the password');
  assert.ok(mail.text.includes(`Member ID: ${created.data.memberCode}`));
  assert.match(mail.text, /Sign in: https?:\/\/[^\s]+\/portal\/login\?gym=/);

  const stored = await CustomerMessage.find({ kind: 'portal_access' }).select('+secret').lean();
  assert.equal(stored.length, 2);
  for (const m of stored) {
    assert.ok(!m.text.includes(password) && m.text.includes('Password: ********'), 'stored text is masked');
    assert.ok(!String(m.secret || '').includes(password), 'never stored readable');
  }
  assert.ok(stored.find((m) => m.channel === 'whatsapp').secret, 'WhatsApp keeps it encrypted until sent');

  await processCustomerMessages();
  const sentText = wahaRequests.map((r) => r.body.text).find((t) => t.includes('member portal'));
  assert.ok(sentText.includes(`Password: ${password}`), 'WhatsApp message carries the password');
  const after = await CustomerMessage.findOne({ kind: 'portal_access', channel: 'whatsapp' }).select('+secret').lean();
  assert.equal(after.status, 'sent');
  assert.equal(after.secret, '', 'secret removed after sending');

  // An older record (placeholder phone and email) gets nothing at all.
  const { Member } = await import('../src/models/index.js');
  const old = await request('/members', { method: 'POST', token, body: { fullName: 'Old Portal', phone: '0300-5550042', email: 'old@m.test', notifyMember: false } });
  await Member.updateOne({ _id: old.data._id }, { $set: { 'chatwootOnboarding.status': '' } });
  const enabled = await request(`/members/${old.data._id}/portal-access`, { method: 'POST', token, body: { portalEnabled: true, password: 'Another-Pass-88' } });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.data.notification, null);
  assert.equal(await CustomerMessage.countDocuments({ kind: 'portal_access', member: old.data._id }), 0);
  const quiet = await request(`/members/${old.data._id}/portal-access`, { method: 'POST', token, body: { password: 'Third-Pass-99', sendCredentials: false } });
  assert.equal(quiet.data.notification, null);
});

test('a sale that takes a product to its low-stock level alerts the owner once; sold out alerts again', async () => {
  const { token, gymId } = await setup();
  const { Notification, Product } = await import('../src/models/index.js');
  const product = await Product.create({ gym: gymId, name: 'Protein bar', category: 'supplements', pricePkr: 450, stockQty: 7, lowStockThreshold: 5 });
  const sell = (quantity) => request('/pos/sales', { method: 'POST', token, body: { items: [{ productId: String(product._id), quantity }], paymentMethod: 'cash' } });
  const titles = async () => (await Notification.find({ gym: gymId, title: /stock/ }).sort({ createdAt: 1 })).map((n) => n.title);

  assert.equal((await sell(1)).status, 201);
  assert.deepEqual(await titles(), [], '6 left: above the level');
  await sell(1);
  assert.deepEqual(await titles(), ['Low stock: Protein bar (5 left)']);
  await sell(2);
  assert.deepEqual(await titles(), ['Low stock: Protein bar (5 left)'], 'already low: no repeat');
  await sell(3);
  assert.deepEqual(await titles(), ['Low stock: Protein bar (5 left)', 'Out of stock: Protein bar']);
  assert.equal(mails.filter((m) => /stock: Protein bar/.test(m.subject)).length, 2, 'owner emailed each time');
  assert.equal(await CustomerMessage.countDocuments({ kind: 'owner_low_stock', channel: 'whatsapp' }), 0, 'never WhatsApp');

  // Restocking then a manual stock reduction alerts again.
  await request(`/pos/products/${product._id}`, { method: 'PATCH', token, body: { stockQty: 20 } });
  await request(`/pos/products/${product._id}`, { method: 'PATCH', token, body: { stockDelta: -16 } });
  assert.equal((await titles()).length, 2, 'same day, same level: deduplicated');
});

test('older members (registered before automations) are never messaged automatically', async () => {
  const { token, plan } = await setup();
  const { Member } = await import('../src/models/index.js');
  const old = await request('/members', { method: 'POST', token, body: { fullName: 'Legacy Member', phone: '0300-5550051', email: 'legacy@m.test', planId: String(plan._id), amountPaid: 1000, method: 'cash', notifyMember: false } });
  await Member.updateOne({ _id: old.data._id }, { $set: { 'chatwootOnboarding.status': '' } });
  mails = [];
  const payment = await request('/payments', { method: 'POST', token, body: { memberId: old.data._id, amountPaid: 500, method: 'cash' } });
  assert.ok([200, 201].includes(payment.status), JSON.stringify(payment.data));
  const renewed = await request(`/members/${old.data._id}/renew`, { method: 'POST', token, body: { planId: String(plan._id), amountPaid: 3000, method: 'cash' } });
  assert.ok([200, 201].includes(renewed.status), JSON.stringify(renewed.data));
  assert.equal(await CustomerMessage.countDocuments({ member: old.data._id }), 0, 'no receipt or renewal message');
  assert.equal(mails.filter((m) => m.to === 'legacy@m.test').length, 0);
});
