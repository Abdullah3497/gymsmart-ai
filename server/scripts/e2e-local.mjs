#!/usr/bin/env node
/**
 * Local end-to-end integration run (no external services, no real data).
 *
 *  - Starts an in-memory MongoDB *replica set* (same transaction code path as MongoDB Atlas).
 *  - Starts local stand-ins for n8n and WAHA on 127.0.0.1 that speak the real signed protocols.
 *  - Spawns the real GymSmart API server (`node src/index.js`) with test-only secrets; server/.env is NOT loaded.
 *  - Drives owner, staff, member and public-visitor workflows over HTTP, plus the full
 *    approval -> n8n -> dispatch -> WAHA -> ack -> inbound chain.
 *
 * Usage (from server/):  npm run e2e
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
const { FollowUp, ChatwootMessage } = await import('../src/models/index.js');

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const secrets = {
  jwt: randomBytes(32).toString('hex'),
  n8n: randomBytes(32).toString('hex'),
  wahaKey: randomBytes(32).toString('hex'),
  wahaWebhook: randomBytes(32).toString('hex'),
  chatwootKey: randomBytes(32).toString('hex'),
};

const results = [];
function check(area, name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => results.push({ area, name, ok: true }))
    .catch((error) => results.push({ area, name, ok: false, error: error.message }));
}

function sign(secret, timestamp, eventId, rawBody) {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${eventId}.`).update(rawBody).digest('hex')}`;
}

async function listen(handler) {
  const srv = createServer(handler);
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  return srv;
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

async function waitFor(predicate, { timeoutMs = 40000, intervalMs = 500, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

// ---------------------------------------------------------------- infrastructure
const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
const mongoUri = replSet.getUri('gymsmart_e2e');
await mongoose.connect(mongoUri);

let apiBase = '';
const wahaCalls = []; // renewal reminders (the n8n -> WAHA chain)
const notificationCalls = []; // welcome messages, receipts, renewal confirmations (customer-message worker)
// Texts of the customer notifications, which the worker sends straight to WAHA (not through n8n).
const NOTIFICATION_TEXT = /^(Welcome to |Hi .+, we received your payment|Hi .+, your .+ membership has been renewed|Hi .+, your renewal request|Hi .+,\n\nYour member portal at )/;
const n8nEvents = [];

const wahaServer = await listen(async (req, res) => {
  const raw = await readBody(req);
  if (req.method === 'POST' && req.url === '/api/sendText') {
    const body = JSON.parse(raw);
    const text = String(body.text || '');
    // Inquiry answers quote the visitor's inquiry ("Your inquiry: ...").
    const calls = NOTIFICATION_TEXT.test(text) || text.includes('\nYour inquiry: "') ? notificationCalls : wahaCalls;
    calls.push({ apiKey: req.headers['x-api-key'], body });
    if (req.headers['x-api-key'] !== secrets.wahaKey) {
      res.writeHead(401).end('{}');
      return;
    }
    const tag = calls === wahaCalls ? 'E2E' : 'NOTE';
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: { _serialized: `true_${body.chatId}_${tag}${calls.length}` } }));
    return;
  }
  res.writeHead(404).end('{}');
});

async function dispatchToGymSmart(event) {
  const timestamp = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ eventId: event.eventId, gymId: event.gymId, outboxId: event.outboxId, timestamp });
  const response = await fetch(`${apiBase}/integrations/n8n/dispatch`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-gymsmart-timestamp': String(timestamp),
      'x-gymsmart-event-id': event.eventId,
      'x-gymsmart-signature': sign(secrets.n8n, timestamp, event.eventId, body),
    },
    body,
  });
  return { status: response.status, data: await response.json() };
}

// n8n stand-in: verify GymSmart's HMAC, acknowledge immediately, then call the signed dispatch endpoint.
const n8nServer = await listen(async (req, res) => {
  const raw = await readBody(req);
  const expected = sign(secrets.n8n, req.headers['x-gymsmart-timestamp'], req.headers['x-gymsmart-event-id'], raw);
  const valid = expected === req.headers['x-gymsmart-signature'];
  const event = JSON.parse(raw);
  n8nEvents.push({ valid, event });
  res.writeHead(valid ? 200 : 401).end('{}');
  if (valid) setTimeout(() => dispatchToGymSmart(event).then((r) => (event.dispatchResult = r)), 300);
});

const port = 5600 + Math.floor(Math.random() * 300);
apiBase = `http://127.0.0.1:${port}/api`;
const child = spawn(process.execPath, ['src/index.js'], {
  cwd: serverDir,
  env: {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    NODE_ENV: 'test',
    PORT: String(port),
    MONGODB_URI: mongoUri,
    JWT_SECRET: secrets.jwt,
    CLIENT_ORIGIN: 'http://localhost:5173',
    GEMINI_API_KEY: '',
    N8N_WEBHOOK_URL: `http://127.0.0.1:${n8nServer.address().port}/hook`,
    N8N_WEBHOOK_SECRET: secrets.n8n,
    WAHA_API_URL: `http://127.0.0.1:${wahaServer.address().port}`,
    WAHA_API_KEY: secrets.wahaKey,
    WAHA_WEBHOOK_SECRET: secrets.wahaWebhook,
    CHATWOOT_CREDENTIAL_ENCRYPTION_KEY: secrets.chatwootKey,
    RENEWAL_RECOVERY_INTERVAL_MS: '5000',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => (serverLog += d));
child.stderr.on('data', (d) => (serverLog += d));

async function api(pathname, { method = 'GET', token, body, headers = {} } = {}) {
  const response = await fetch(`${apiBase}${pathname}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    /* empty */
  }
  return { status: response.status, data };
}

try {
  await waitFor(async () => (await fetch(`${apiBase}/health`).catch(() => null))?.ok, { label: 'API start' });

  // ---------------------------------------------------------------- OWNER
  const suffix = randomUUID().slice(0, 6);
  const reg = await api('/auth/register', {
    method: 'POST',
    body: { gymName: `E2E Gym ${suffix}`, ownerName: 'E2E Owner', email: `owner-${suffix}@e2e.test`, password: 'Owner@12345', city: 'Lahore' },
  });
  const owner = reg.data.token;
  const gym = reg.data.gym;
  let plan;
  let member;
  let secondMember;

  await check('Owner', 'register gym and log in', async () => {
    assert.equal(reg.status, 201);
    const login = await api('/auth/login', { method: 'POST', body: { email: `owner-${suffix}@e2e.test`, password: 'Owner@12345' } });
    assert.equal(login.status, 200);
    const bad = await api('/auth/login', { method: 'POST', body: { email: `owner-${suffix}@e2e.test`, password: 'wrong-pass' } });
    assert.equal(bad.status, 401);
  });

  await check('Owner', 'create membership plan', async () => {
    const r = await api('/plans', { method: 'POST', token: owner, body: { name: 'Monthly', durationDays: 30, pricePkr: 5000 } });
    assert.equal(r.status, 201);
    plan = r.data;
  });

  await check('Owner', 'add member with partial payment and portal access', async () => {
    const r = await api('/members', {
      method: 'POST',
      token: owner,
      body: { fullName: 'Test Member', phone: '0300-1234567', planId: plan._id, amountPaid: 2000, method: 'cash', portalPassword: 'Member@12345' },
    });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    member = r.data;
    assert.equal(member.paymentStatus, 'partial');
    assert.equal(member.membershipStatus, 'active');
    const r2 = await api('/members', { method: 'POST', token: owner, body: { fullName: 'Second Member', phone: '03019876543' } });
    assert.equal(r2.status, 201);
    secondMember = r2.data;
    assert.notEqual(secondMember.memberCode, member.memberCode);
  });

  await check('Owner', 'installment payment uses a replica-set transaction and computes balance', async () => {
    const r = await api('/payments', { method: 'POST', token: owner, body: { memberId: member._id, amountPaid: 2000, method: 'cash' } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.balance.remainingBalance, 1000);
    assert.equal(r.data.balance.status, 'partial');
    const status = await mongoose.connection.db.admin().command({ serverStatus: 1 });
    assert.ok(status.transactions.totalCommitted >= 1, 'payment committed inside a MongoDB transaction');
  });

  await check('Owner', 'overpayment rejected; concurrent payments cannot exceed fee', async () => {
    const over = await api('/payments', { method: 'POST', token: owner, body: { memberId: member._id, amountPaid: 1500, method: 'cash' } });
    assert.equal(over.status, 400);
    const both = await Promise.all([
      api('/payments', { method: 'POST', token: owner, body: { memberId: member._id, amountPaid: 1000, method: 'cash' } }),
      api('/payments', { method: 'POST', token: owner, body: { memberId: member._id, amountPaid: 1000, method: 'jazzcash' } }),
    ]);
    assert.equal(both.filter((x) => x.status === 201).length, 1, both.map((x) => x.status).join(','));
    const detail = await api(`/members/${member._id}`, { token: owner });
    const paid = detail.data.payments.reduce((s, p) => s + p.amountPaid, 0);
    assert.equal(paid, 5000);
    assert.equal(detail.data.member.paymentStatus, 'paid');
  });

  await check('Owner', 'idempotent payment retry does not double charge', async () => {
    const renew = await api(`/members/${secondMember._id}/renew`, { method: 'POST', token: owner, body: { planId: plan._id } });
    assert.equal(renew.status, 200);
    const key = `e2e-idem-${suffix}`;
    const a = await api('/payments', { method: 'POST', token: owner, body: { memberId: secondMember._id, amountPaid: 1000, method: 'cash', idempotencyKey: key } });
    const b = await api('/payments', { method: 'POST', token: owner, body: { memberId: secondMember._id, amountPaid: 1000, method: 'cash', idempotencyKey: key } });
    assert.equal(a.status, 201);
    assert.equal(b.status, 200);
    assert.equal(b.data.duplicate, true);
    const out = await api('/payments/outstanding', { token: owner });
    assert.equal(out.data.total, 4000);
  });

  await check('Owner', 'attendance check-in, duplicate rejection, QR check-in, check-out', async () => {
    const a = await api('/attendance/check-in', { method: 'POST', token: owner, body: { memberId: member._id } });
    assert.equal(a.status, 201);
    assert.equal((await api('/attendance/check-in', { method: 'POST', token: owner, body: { memberId: member._id } })).status, 409);
    const qr = await api('/attendance/check-in', { method: 'POST', token: owner, body: { qrCode: `GYMSMART:${secondMember.memberCode}` } });
    assert.equal(qr.status, 201);
    assert.equal((await api(`/attendance/${a.data._id}/check-out`, { method: 'POST', token: owner })).status, 200);
  });

  await check('Owner', 'dashboard reflects members, attendance and revenue', async () => {
    const d = await api('/dashboard', { token: owner });
    assert.equal(d.status, 200);
    assert.equal(d.data.stats.totalMembers, 2);
    assert.equal(d.data.stats.todaysAttendance, 2);
    assert.equal(d.data.stats.monthlyCollected, 6000);
  });

  let product;
  await check('Owner', 'POS product and sale decrement stock; receipt is numbered', async () => {
    const p = await api('/pos/products', { method: 'POST', token: owner, body: { name: 'Protein Bar', pricePkr: 250, stockQty: 3, category: 'supplements' } });
    assert.equal(p.status, 201);
    product = p.data;
    const s = await api('/pos/sales', { method: 'POST', token: owner, body: { items: [{ productId: product._id, quantity: 2 }], paymentMethod: 'cash', discountPkr: 50 } });
    assert.equal(s.status, 201);
    assert.equal(s.data.sale.totalPkr, 450);
    assert.match(s.data.sale.receiptNumber, /^POS-0001$/);
    const list = await api('/pos/products', { token: owner });
    assert.equal(list.data.find((x) => x._id === product._id).stockQty, 1);
  });

  await check('Owner', 'AI features degrade gracefully without Gemini', async () => {
    const chat = await api('/ai/chat', { method: 'POST', token: owner, body: { message: 'How many active members?' } });
    assert.equal(chat.status, 503);
    const insights = await api('/ai/insights', { token: owner });
    assert.equal(insights.status, 200);
    assert.equal(insights.data.facts.totalMembers, 2);
  });

  // ---------------------------------------------------------------- STAFF
  const staffEmail = `staff-${suffix}@e2e.test`;
  await api('/staff', {
    method: 'POST',
    token: owner,
    body: { name: 'E2E Staff', email: staffEmail, password: 'Staff@12345', permissions: { members: true, attendance: true, pos: true, ai: true, renewals: false } },
  });
  const staff = (await api('/auth/login', { method: 'POST', body: { email: staffEmail, password: 'Staff@12345' } })).data.token;

  await check('Staff', 'can work with members, attendance and POS', async () => {
    assert.equal((await api('/members', { token: staff })).status, 200);
    assert.equal((await api('/attendance', { token: staff })).status, 200);
    const s = await api('/pos/sales', { method: 'POST', token: staff, body: { items: [{ productId: product._id, quantity: 1 }] } });
    assert.equal(s.status, 201);
    const oversell = await api('/pos/sales', { method: 'POST', token: staff, body: { items: [{ productId: product._id, quantity: 1 }] } });
    assert.equal(oversell.status, 409, 'stock exhausted');
  });

  await check('Staff', 'blocked from payments, finance figures, staff admin, settings and renewals', async () => {
    assert.equal((await api('/payments', { token: staff })).status, 403);
    assert.equal((await api('/staff', { token: staff })).status, 403);
    assert.equal((await api('/settings/gym', { method: 'PATCH', token: staff, body: { name: 'x' } })).status, 403);
    assert.equal((await api('/renewals', { token: staff })).status, 403);
    const d = await api('/dashboard', { token: staff });
    assert.equal(d.data.stats.monthlyCollected, null);
    assert.equal(d.data.revenueChart.length, 0);
    const ai = await api('/ai/chat', { method: 'POST', token: staff, body: { message: 'What is revenue this month?' } });
    assert.equal(ai.status, 403);
  });

  await check('Staff', 'deactivated staff lose access immediately', async () => {
    const list = await api('/staff', { token: owner });
    const staffUser = list.data.find((u) => u.email === staffEmail);
    await api(`/staff/${staffUser._id}`, { method: 'PATCH', token: owner, body: { isActive: false } });
    assert.equal((await api('/members', { token: staff })).status, 401);
  });

  // ---------------------------------------------------------------- MEMBER PORTAL
  let memberToken;
  await check('Member', 'portal login by member code; wrong password rejected', async () => {
    const bad = await api('/portal/login', { method: 'POST', body: { gymSlug: gym.slug, identifier: member.memberCode, password: 'nope-nope' } });
    assert.equal(bad.status, 401);
    const r = await api('/portal/login', { method: 'POST', body: { gymSlug: gym.slug, identifier: member.memberCode, password: 'Member@12345' } });
    assert.equal(r.status, 200);
    memberToken = r.data.token;
    assert.equal(r.data.member.portalPasswordHash, undefined);
  });

  await check('Member', 'sees own membership, payments and attendance only', async () => {
    const me = await api('/portal/me', { token: memberToken });
    assert.equal(me.status, 200);
    assert.equal(me.data.payments.length, 3);
    assert.equal(me.data.outstandingTotal, 0);
    assert.equal(me.data.attendance.length, 1);
    assert.equal((await api('/members', { token: memberToken })).status, 403);
    assert.equal((await api(`/members/${secondMember._id}`, { token: memberToken })).status, 403);
  });

  await check('Member', 'renewal request -> owner approval creates a new membership', async () => {
    const req = await api('/portal/renewals', { method: 'POST', token: memberToken, body: { planId: plan._id, paymentMethod: 'cash' } });
    assert.equal(req.status, 201);
    assert.equal((await api('/portal/renewals', { method: 'POST', token: memberToken, body: { planId: plan._id } })).status, 409);
    const ok = await api(`/renewals/requests/${req.data._id}/approve`, { method: 'POST', token: owner, body: { amountPaid: 5000, method: 'cash' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.request.status, 'approved');
  });

  // ---------------------------------------------------------------- PUBLIC VISITOR
  await check('Visitor', 'storefront lists the gym without private data', async () => {
    const list = await api('/public/gyms');
    assert.ok(list.data.some((g) => g.slug === gym.slug));
    const page = await api(`/public/gyms/${gym.slug}`);
    assert.equal(page.status, 200);
    const text = JSON.stringify(page.data);
    for (const secret of ['memberSeq', 'chatwoot', 'paymentMethods', 'Test Member']) assert.ok(!text.includes(secret), secret);
    assert.equal(page.data.plans.length, 1);
  });

  await check('Visitor', 'inquiry is stored and visible to the owner', async () => {
    const r = await api(`/public/gyms/${gym.slug}/inquiries`, { method: 'POST', body: { name: 'Walk In', phone: '03211234567', email: 'walkin@example.test', message: 'Fees?', interestedPlan: plan._id } });
    assert.equal(r.status, 201);
    const inbox = await api('/inquiries', { token: owner });
    assert.equal(inbox.data.length, 1);
  });

  await check('Visitor', 'chatbot fails safely when AI is unavailable', async () => {
    const r = await api(`/public/gyms/${gym.slug}/chat`, { method: 'POST', body: { message: 'What plans do you have?' } });
    assert.equal(r.status, 503);
    assert.ok(r.data.suggestions.length > 0);
  });

  // ---------------------------------------------------------------- TENANT ISOLATION
  await check('Isolation', 'a second gym cannot read or modify the first gym', async () => {
    const other = await api('/auth/register', {
      method: 'POST',
      body: { gymName: `Other Gym ${suffix}`, ownerName: 'Other', email: `other-${suffix}@e2e.test`, password: 'Other@12345' },
    });
    const t = other.data.token;
    assert.equal((await api(`/members/${member._id}`, { token: t })).status, 404);
    assert.equal((await api(`/members/${member._id}`, { method: 'PATCH', token: t, body: { fullName: 'Hacked' } })).status, 404);
    assert.equal((await api('/payments', { method: 'POST', token: t, body: { memberId: member._id, amountPaid: 1, method: 'cash' } })).status, 404);
    assert.equal((await api('/members', { token: t })).data.total, 0);
    assert.equal((await api(`/pos/products/${product._id}`, { method: 'PATCH', token: t, body: { pricePkr: 1 } })).status, 404);
  });

  // ---------------------------------------------------------------- RENEWAL -> n8n -> WAHA chain
  const draft = await FollowUp.create({
    gym: gym._id,
    member: member._id,
    type: 'renewal',
    generatedMessage: 'Assalam-o-Alaikum! Your membership is due for renewal.',
    editedMessage: 'Assalam-o-Alaikum! Your membership is due for renewal.',
    status: 'draft',
  });

  let outbox;
  await check('WhatsApp chain', 'owner approval queues exactly one outbox record', async () => {
    const r = await api(`/renewals/follow-ups/${draft._id}/approve`, { method: 'POST', token: owner, body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const again = await api(`/renewals/follow-ups/${draft._id}/approve`, { method: 'POST', token: owner, body: {} });
    assert.ok([200, 409].includes(again.status));
    const msgs = await api('/integrations/messages', { token: owner });
    assert.equal(msgs.data.outbound.items.length, 1);
    outbox = msgs.data.outbound.items[0];
  });

  await check('WhatsApp chain', 'worker delivers HMAC-signed event to n8n', async () => {
    await waitFor(() => n8nEvents.length > 0, { label: 'n8n event' });
    assert.equal(n8nEvents[0].valid, true);
    assert.equal(n8nEvents[0].event.phone, '923001234567');
  });

  await check('WhatsApp chain', 'signed dispatch sends once through WAHA with gym session and stores provider ID', async () => {
    const sent = await waitFor(async () => {
      const m = await api('/integrations/messages', { token: owner });
      const item = m.data.outbound.items[0];
      return item.status === 'sent' ? item : null;
    }, { label: 'outbox sent' });
    assert.equal(wahaCalls.length, 1);
    assert.equal(wahaCalls[0].apiKey, secrets.wahaKey);
    assert.equal(wahaCalls[0].body.session, `gymsmart-${gym._id}`);
    assert.equal(wahaCalls[0].body.chatId, '923001234567@c.us');
    assert.match(sent.providerMessageId, /^true_923001234567@c\.us_E2E1$/);
    outbox = sent;
  });

  await check('WhatsApp chain', 'replayed dispatch is a duplicate and never re-sends', async () => {
    const replay = await dispatchToGymSmart(n8nEvents[0].event);
    assert.equal(replay.status, 200);
    assert.equal(replay.data.duplicate, true);
    assert.equal(wahaCalls.length, 1);
  });

  await check('WhatsApp chain', 'forged dispatch signature rejected', async () => {
    const body = JSON.stringify({ ...n8nEvents[0].event, timestamp: Math.floor(Date.now() / 1000) });
    const r = await fetch(`${apiBase}/integrations/n8n/dispatch`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-gymsmart-timestamp': String(Math.floor(Date.now() / 1000)),
        'x-gymsmart-event-id': n8nEvents[0].event.eventId,
        'x-gymsmart-signature': `sha256=${'0'.repeat(64)}`,
      },
      body,
    });
    assert.equal(r.status, 401);
  });

  const session = `gymsmart-${gym._id}`;
  await check('WhatsApp chain', 'WAHA delivery ack marks message delivered (authenticated, idempotent)', async () => {
    const ack = { event: 'message.ack', session, payload: { id: outbox.providerMessageId, ack: 3, ackName: 'DEVICE' } };
    const unauth = await api('/integrations/waha/webhook', { method: 'POST', body: ack, headers: { 'x-waha-webhook-secret': 'wrong' } });
    assert.equal(unauth.status, 401);
    const ok = await api('/integrations/waha/webhook', { method: 'POST', body: ack, headers: { 'x-waha-webhook-secret': secrets.wahaWebhook } });
    assert.equal(ok.data.delivered, true);
    const dup = await api('/integrations/waha/webhook', { method: 'POST', body: ack, headers: { 'x-waha-webhook-secret': secrets.wahaWebhook } });
    assert.equal(dup.data.duplicate, true);
    const m = await api('/integrations/messages', { token: owner });
    assert.equal(m.data.outbound.items[0].status, 'delivered');
  });

  await check('WhatsApp chain', 'member notifications (welcome, receipts) are delivered through WAHA by the worker', async () => {
    await waitFor(async () => (notificationCalls.length > 0 ? true : null), { label: 'notification sent' });
    assert.ok(notificationCalls.every((c) => c.apiKey === secrets.wahaKey && c.body.session === `gymsmart-${gym._id}`));
    assert.ok(notificationCalls.some((c) => c.body.text.startsWith('Welcome to ')), 'welcome message sent');
  });

  await check('WhatsApp chain', 'inbound member WhatsApp message is tenant-mapped, deduplicated and queued for Chatwoot', async () => {
    const inbound = {
      event: 'message',
      session,
      payload: { id: `false_923001234567@c.us_IN${suffix}`, from: '923001234567@c.us', body: 'I will renew tomorrow', timestamp: Math.floor(Date.now() / 1000) },
    };
    const headers = { 'x-waha-webhook-secret': secrets.wahaWebhook };
    const first = await api('/integrations/waha/webhook', { method: 'POST', body: inbound, headers });
    assert.equal(first.data.queued, true, JSON.stringify(first.data));
    const second = await api('/integrations/waha/webhook', { method: 'POST', body: inbound, headers });
    assert.equal(second.data.duplicate, true);
    assert.equal(await ChatwootMessage.countDocuments({ gym: gym._id, direction: 'incoming' }), 1);
    const otherGymSession = { ...inbound, session: `gymsmart-${new mongoose.Types.ObjectId()}` };
    assert.equal((await api('/integrations/waha/webhook', { method: 'POST', body: otherGymSession, headers })).status, 404);
  });
} finally {
  child.kill();
  wahaServer.close();
  n8nServer.close();
  await mongoose.disconnect();
  await replSet.stop();
}

// ---------------------------------------------------------------- report
const failed = results.filter((r) => !r.ok);
let area = '';
for (const r of results) {
  if (r.area !== area) {
    area = r.area;
    console.log(`\n${area}`);
  }
  console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n        -> ${r.error}`}`);
}
console.log(`\n${results.length - failed.length}/${results.length} end-to-end checks passed`);
if (failed.length) {
  console.log('\n--- server log (tail) ---\n' + serverLog.split('\n').slice(-40).join('\n'));
  process.exit(1);
}
