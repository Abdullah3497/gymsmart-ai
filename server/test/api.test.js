import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  ChatwootContact,
  ChatwootConversation,
  ChatwootInboundSyncJob,
  ChatwootMessage,
  ChatwootSyncJob,
  ChatwootWebhookReceipt,
  FollowUp,
  Gym,
  Member,
  Membership,
  OutboundMessage,
  WebhookReceipt,
} from '../src/models/index.js';
import { transitionOutboundMessage } from '../src/services/renewalDispatch.js';
import { addGymDays, gymDateKey, startOfGymDay } from '../src/utils/dates.js';
import {
  createWebhookSignature,
  deliverPendingN8nEvents,
} from '../src/services/n8nWebhook.js';
import { processPendingChatwootSync, signChatwootWebhook } from '../src/services/chatwoot.js';
import { reconcileRenewalState } from '../src/services/renewalRecovery.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'gymsmart-test-only-secret-not-for-production';
process.env.GEMINI_API_KEY = '';
process.env.CHATWOOT_CREDENTIAL_ENCRYPTION_KEY = randomUUID()
  .replace(/-/g, '')
  .repeat(2);

const { app } = await import('../src/index.js');
const TEST_DB_NAME = 'gymsmart_test';
let mongo;
let server;
let baseUrl;

before(async () => {
  mongo = await MongoMemoryServer.create({ instance: { dbName: TEST_DB_NAME } });
  await mongoose.connect(mongo.getUri(TEST_DB_NAME), { dbName: TEST_DB_NAME });
  assert.equal(mongoose.connection.name, TEST_DB_NAME, 'tests must use the dedicated in-memory database');
  await Promise.all(Object.values(mongoose.connection.models).map((model) => model.init()));

  server = app.listen(0);
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});

beforeEach(async () => {
  await Promise.all(
    Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({}))
  );
});

after(async () => {
  if (server) {
    server.close();
    await once(server, 'close');
  }
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

async function request(path, { method = 'GET', token, body, extraHeaders = {} } = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  return { response, data };
}

function signedCallbackHeaders(body, eventId = randomUUID(), timestamp = String(Math.floor(Date.now() / 1000)), overrides = {}) {
  const rawBody = JSON.stringify(body);
  return {
    'X-GymSmart-Timestamp': timestamp,
    'X-GymSmart-Event-Id': eventId,
    'X-GymSmart-Signature': createWebhookSignature({
      secret: process.env.N8N_WEBHOOK_SECRET,
      timestamp,
      eventId,
      rawBody,
    }),
    ...overrides,
  };
}

function signedDispatchHeaders(body) {
  const timestamp = String(body.timestamp);
  const rawBody = JSON.stringify(body);
  return {
    'X-GymSmart-Timestamp': timestamp,
    'X-GymSmart-Event-Id': body.eventId,
    'X-GymSmart-Signature': createWebhookSignature({
      secret: process.env.N8N_WEBHOOK_SECRET,
      timestamp,
      eventId: body.eventId,
      rawBody,
    }),
  };
}

function setN8nConfig({
  url = '',
  secret = `test-webhook-secret-${randomUUID()}-long-enough`,
  maxAttempts = '5',
  maxManualRetries = '3',
} = {}) {
  const previous = {
    url: process.env.N8N_WEBHOOK_URL,
    secret: process.env.N8N_WEBHOOK_SECRET,
    maxAttempts: process.env.N8N_MAX_ATTEMPTS,
    maxManualRetries: process.env.N8N_MAX_MANUAL_RETRIES,
  };
  process.env.N8N_WEBHOOK_URL = url;
  process.env.N8N_WEBHOOK_SECRET = secret;
  process.env.N8N_MAX_ATTEMPTS = maxAttempts;
  process.env.N8N_MAX_MANUAL_RETRIES = maxManualRetries;
  return () => {
    if (previous.url === undefined) delete process.env.N8N_WEBHOOK_URL;
    else process.env.N8N_WEBHOOK_URL = previous.url;
    if (previous.secret === undefined) delete process.env.N8N_WEBHOOK_SECRET;
    else process.env.N8N_WEBHOOK_SECRET = previous.secret;
    if (previous.maxAttempts === undefined) delete process.env.N8N_MAX_ATTEMPTS;
    else process.env.N8N_MAX_ATTEMPTS = previous.maxAttempts;
    if (previous.maxManualRetries === undefined) delete process.env.N8N_MAX_MANUAL_RETRIES;
    else process.env.N8N_MAX_MANUAL_RETRIES = previous.maxManualRetries;
  };
}

function setWahaConfig({ url, apiKey = `test-waha-api-key-${randomUUID()}-long-enough`, session = 'test-session' }) {
  const previous = {
    url: process.env.WAHA_API_URL,
    apiKey: process.env.WAHA_API_KEY,
    session: process.env.WAHA_SESSION,
    webhookSecret: process.env.WAHA_WEBHOOK_SECRET,
    timeout: process.env.WAHA_HTTP_TIMEOUT_MS,
    attempts: process.env.WAHA_MAX_SEND_ATTEMPTS,
    retryDelay: process.env.WAHA_RETRY_BASE_DELAY_MS,
  };
  process.env.WAHA_API_URL = url;
  process.env.WAHA_API_KEY = apiKey;
  process.env.WAHA_SESSION = session;
  process.env.WAHA_WEBHOOK_SECRET = `test-waha-webhook-secret-${randomUUID()}-long-enough`;
  process.env.WAHA_HTTP_TIMEOUT_MS = '50';
  process.env.WAHA_MAX_SEND_ATTEMPTS = '3';
  process.env.WAHA_RETRY_BASE_DELAY_MS = '1000';
  return () => {
    const restoreValue = (key, value) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restoreValue('WAHA_API_URL', previous.url);
    restoreValue('WAHA_API_KEY', previous.apiKey);
    restoreValue('WAHA_SESSION', previous.session);
    restoreValue('WAHA_WEBHOOK_SECRET', previous.webhookSecret);
    restoreValue('WAHA_HTTP_TIMEOUT_MS', previous.timeout);
    restoreValue('WAHA_MAX_SEND_ATTEMPTS', previous.attempts);
    restoreValue('WAHA_RETRY_BASE_DELAY_MS', previous.retryDelay);
  };
}

function setChatwootConfig() {
  const keys = [
    'CHATWOOT_WEBHOOK_MAX_SKEW_SECONDS',
    'CHATWOOT_HTTP_TIMEOUT_MS',
    'CHATWOOT_MAX_ATTEMPTS',
    'CHATWOOT_RETRY_BASE_DELAY_MS',
    'CHATWOOT_RETRY_MAX_DELAY_MS',
  ];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.CHATWOOT_WEBHOOK_MAX_SKEW_SECONDS = '300';
  process.env.CHATWOOT_HTTP_TIMEOUT_MS = '1000';
  process.env.CHATWOOT_MAX_ATTEMPTS = '5';
  process.env.CHATWOOT_RETRY_BASE_DELAY_MS = '1000';
  process.env.CHATWOOT_RETRY_MAX_DELAY_MS = '5000';
  return () => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  };
}

async function configureChatwootGym(owner, url, accountId = '123') {
  const webhookSecret = `test-chatwoot-webhook-secret-${randomUUID()}-long-enough`;
  const result = await request('/settings/integrations/chatwoot', {
    method: 'PATCH',
    token: owner.token,
    body: {
      baseUrl: url,
      accountId,
      inboxId: '77',
      apiToken: `test-chatwoot-api-token-${randomUUID()}-long-enough`,
      webhookSecret,
    },
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.configured, true);
  assert.equal('apiToken' in result.data, false);
  assert.equal('webhookSecret' in result.data, false);
  return webhookSecret;
}

function signedChatwootHeaders(
  body,
  deliveryId,
  timestamp = String(Math.floor(Date.now() / 1000)),
  overrides = {},
  secret
) {
  const rawBody = JSON.stringify(body);
  return {
    'X-Chatwoot-Timestamp': timestamp,
    'X-Chatwoot-Delivery': deliveryId,
    'X-Chatwoot-Signature': signChatwootWebhook({
      secret,
      timestamp,
      rawBody,
    }),
    ...overrides,
  };
}

async function registerOwner(name = 'Test Owner') {
  const email = `${randomUUID()}@example.test`;
  const { response, data } = await request('/auth/register', {
    method: 'POST',
    body: {
      gymName: `${name}'s Gym`,
      ownerName: name,
      email,
      password: 'TestPassword123',
    },
  });

  assert.equal(response.status, 201);
  return { ...data, email, password: 'TestPassword123' };
}

async function createPlan(token, overrides = {}) {
  const { response, data } = await request('/plans', {
    method: 'POST',
    token,
    body: {
      name: `Monthly ${randomUUID()}`,
      durationDays: 30,
      pricePkr: 2000,
      description: 'Test plan',
      ...overrides,
    },
  });
  assert.equal(response.status, 201);
  return data;
}

async function createMember(token, overrides = {}) {
  const { response, data } = await request('/members', {
    method: 'POST',
    token,
    body: {
      fullName: 'Test Member',
      phone: `0300${Math.floor(Math.random() * 1_000_0000).toString().padStart(7, '0')}`,
      ...overrides,
    },
  });
  assert.equal(response.status, 201);
  return data;
}

async function createDraft(owner, overrides = {}) {
  const plan = await createPlan(owner.token);
  const member = await createMember(owner.token, {
    fullName: 'Renewal Test Member',
    planId: plan._id,
    amountPaid: 0,
    method: 'cash',
  });
  return FollowUp.create({
    gym: owner.gym._id,
    member: member._id,
    membership: member.currentMembership,
    generatedMessage: 'Generated renewal text',
    editedMessage: 'Edited renewal text',
    ...overrides,
  });
}

async function createApprovedOutbox(owner, phone) {
  const draft = await createDraft(owner);
  if (phone !== undefined) {
    await Member.updateOne({ _id: draft.member, gym: owner.gym._id }, { $set: { phone } });
  }
  const approval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
    method: 'POST',
    token: owner.token,
    body: { editedMessage: 'Approved renewal message for test' },
  });
  assert.equal(approval.response.status, 200);
  await OutboundMessage.updateOne(
    { _id: approval.data.outbound._id, gym: owner.gym._id },
    { $set: { n8nDispatchStatus: 'acknowledged' } }
  );
  return { draft, outbound: approval.data.outbound };
}

async function createQueuedApprovedOutbox(owner) {
  const draft = await createDraft(owner);
  const approval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
    method: 'POST',
    token: owner.token,
    body: { editedMessage: 'Approved renewal message for test' },
  });
  assert.equal(approval.response.status, 200);
  return { draft, outbound: approval.data.outbound };
}

async function dispatchFromN8n(outbound, gymId = outbound.gym, headerOverrides = {}) {
  const payload = {
    eventId: outbound.n8nEventId,
    gymId: gymId.toString(),
    outboxId: outbound._id.toString(),
    timestamp: Math.floor(Date.now() / 1000),
  };
  return request('/integrations/n8n/dispatch', {
    method: 'POST',
    body: payload,
    extraHeaders: { ...signedDispatchHeaders(payload), ...headerOverrides },
  });
}

async function startWahaMock(handler) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    await handler(req, res, Buffer.concat(chunks).toString('utf8'));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    server,
    url: `http://127.0.0.1:${server.address().port}`,
    close: async () => {
      server.close();
      await once(server, 'close');
    },
  };
}

async function createStaff(owner, permissions) {
  const email = `${randomUUID()}@staff.example.test`;
  const password = 'StaffPassword123';
  const created = await request('/staff', {
    method: 'POST',
    token: owner.token,
    body: { name: 'Test Staff', email, password, permissions },
  });
  assert.equal(created.response.status, 201);

  const login = await request('/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.response.status, 200);
  return { ...created.data, token: login.data.token };
}

test('registration, login, and authenticated identity work; protected routes reject unauthenticated access', async () => {
  const owner = await registerOwner();
  assert.ok(owner.token);
  assert.equal(owner.user.role, 'owner');
  assert.equal(owner.user.passwordHash, undefined);

  const login = await request('/auth/login', {
    method: 'POST',
    body: { email: owner.email, password: owner.password },
  });
  assert.equal(login.response.status, 200);
  assert.ok(login.data.token);

  const me = await request('/auth/me', { token: login.data.token });
  assert.equal(me.response.status, 200);
  assert.equal(me.data.user.email, owner.email);

  const badLogin = await request('/auth/login', {
    method: 'POST',
    body: { email: owner.email, password: 'incorrect-password' },
  });
  assert.equal(badLogin.response.status, 401);

  const protectedDashboard = await request('/dashboard');
  assert.equal(protectedDashboard.response.status, 401);

  const protectedMembers = await request('/members', { token: 'invalid-token' });
  assert.equal(protectedMembers.response.status, 401);
});

test('members can be created with a membership and retrieved with their history', async () => {
  const owner = await registerOwner();
  const plan = await createPlan(owner.token);
  const member = await createMember(owner.token, {
    fullName: 'Membership Test Member',
    planId: plan._id,
    amountPaid: 500,
    method: 'cash',
  });

  assert.equal(member.fullName, 'Membership Test Member');
  assert.equal(member.membershipStatus, 'active');
  assert.equal(member.paymentStatus, 'partial');

  const list = await request('/members', { token: owner.token });
  assert.equal(list.response.status, 200);
  assert.equal(list.data.total, 1);
  assert.equal(list.data.items[0]._id, member._id);

  const detail = await request(`/members/${member._id}`, { token: owner.token });
  assert.equal(detail.response.status, 200);
  assert.equal(detail.data.member._id, member._id);
  assert.equal(detail.data.memberships.length, 1);
  assert.equal(detail.data.payments.length, 1);
});

test('membership plans can be created, listed, and updated', async () => {
  const owner = await registerOwner();
  const plan = await createPlan(owner.token, { name: 'Editable Plan' });

  const listed = await request('/plans', { token: owner.token });
  assert.equal(listed.response.status, 200);
  assert.ok(listed.data.some((item) => item._id === plan._id));

  const updated = await request(`/plans/${plan._id}`, {
    method: 'PATCH',
    token: owner.token,
    body: {
      name: 'Updated Plan',
      durationDays: 45,
      pricePkr: 3500,
      description: 'Updated description',
      isActive: false,
    },
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.data.name, 'Updated Plan');
  assert.equal(updated.data.durationDays, 45);
  assert.equal(updated.data.pricePkr, 3500);
  assert.equal(updated.data.description, 'Updated description');
  assert.equal(updated.data.isActive, false);
});

test('attendance supports check-in, duplicate rejection, check-out, and retrieval', async () => {
  const owner = await registerOwner();
  const plan = await createPlan(owner.token);
  // Only members with a paid, active membership can check in.
  const member = await createMember(owner.token, { planId: plan._id, amountPaid: plan.pricePkr, method: 'cash' });

  const checkIn = await request('/attendance/check-in', {
    method: 'POST',
    token: owner.token,
    body: { memberId: member._id },
  });
  assert.equal(checkIn.response.status, 201);
  assert.equal(checkIn.data.member._id, member._id);

  const duplicate = await request('/attendance/check-in', {
    method: 'POST',
    token: owner.token,
    body: { memberId: member._id },
  });
  assert.equal(duplicate.response.status, 409);

  const checkOut = await request(`/attendance/${checkIn.data._id}/check-out`, {
    method: 'POST',
    token: owner.token,
  });
  assert.equal(checkOut.response.status, 200);
  assert.ok(checkOut.data.checkOutAt);

  const list = await request('/attendance', { token: owner.token });
  assert.equal(list.response.status, 200);
  assert.equal(list.data.total, 1);
  assert.equal(list.data.items[0]._id, checkIn.data._id);

  const qrMember = await createMember(owner.token, { fullName: 'QR Attendance Member', planId: plan._id, amountPaid: plan.pricePkr, method: 'cash' });
  const qrCheckIn = await request('/attendance/check-in', {
    method: 'POST',
    token: owner.token,
    body: { qrCode: `GYMSMART:${qrMember.memberCode}` },
  });
  assert.equal(qrCheckIn.response.status, 201);
  assert.equal(qrCheckIn.data.member._id, qrMember._id);

  const invalidQr = await request('/attendance/check-in', {
    method: 'POST',
    token: owner.token,
    body: { qrCode: 'not-a-member-qr' },
  });
  assert.equal(invalidQr.response.status, 400);
});

test('payments can be recorded and retrieved with computed status', async () => {
  const owner = await registerOwner();
  const plan = await createPlan(owner.token, { pricePkr: 1000 });
  const member = await createMember(owner.token, { planId: plan._id, amountPaid: 0 });

  const created = await request('/payments', {
    method: 'POST',
    token: owner.token,
    body: {
      membershipId: member.currentMembership,
      memberId: member._id,
      amountPaid: 250,
      method: 'jazzcash',
      notes: 'Test payment',
      idempotencyKey: `payment-${randomUUID()}`,
    },
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.data.status, 'partial');
  assert.equal(created.data.amountPaid, 250);

  const list = await request('/payments?page=1&limit=12', { token: owner.token });
  assert.equal(list.response.status, 200);
  assert.equal(list.data.total, 1);
  assert.equal(list.data.items[0]._id, created.data._id);

  const outstanding = await request('/payments/outstanding', { token: owner.token });
  assert.equal(outstanding.response.status, 200);
  assert.equal(outstanding.data.total, 750);
});

test('membership installments keep immutable receipts and calculate the remaining balance', async () => {
  const owner = await registerOwner();
  const plan = await createPlan(owner.token, { pricePkr: 5000 });
  const member = await createMember(owner.token, {
    planId: plan._id,
    amountPaid: 2000,
    method: 'cash',
  });
  const key = `installment-${randomUUID()}`;
  const body = {
    membershipId: member.currentMembership,
    memberId: member._id,
    amountPaid: 1000,
    method: 'jazzcash',
    notes: 'Second installment',
    idempotencyKey: key,
  };

  const first = await request('/payments', { method: 'POST', token: owner.token, body });
  assert.equal(first.response.status, 201);
  assert.equal(first.data.balance.amountPaid, 3000);
  assert.equal(first.data.balance.remainingBalance, 2000);
  assert.equal(first.data.balance.status, 'partial');

  const duplicate = await request('/payments', { method: 'POST', token: owner.token, body });
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.data.duplicate, true);

  const history = await request(`/members/${member._id}`, { token: owner.token });
  assert.equal(history.data.payments.length, 2);
  assert.equal(history.data.membershipBalances[0].amountPaid, 3000);
  assert.equal(history.data.membershipBalances[0].remainingBalance, 2000);

  const overpayment = await request('/payments', {
    method: 'POST',
    token: owner.token,
    body: { ...body, amountPaid: 2000.01, idempotencyKey: `over-${randomUUID()}` },
  });
  assert.equal(overpayment.response.status, 400);
});

test('concurrent installments cannot exceed a membership fee', async () => {
  const owner = await registerOwner();
  const plan = await createPlan(owner.token, { pricePkr: 1000 });
  const member = await createMember(owner.token, { planId: plan._id, amountPaid: 0 });
  const results = await Promise.all(
    [1, 2].map((number) =>
      request('/payments', {
        method: 'POST',
        token: owner.token,
        body: {
          membershipId: member.currentMembership,
          amountPaid: 600,
          method: 'cash',
          idempotencyKey: `concurrent-${number}-${randomUUID()}`,
        },
      })
    )
  );
  assert.equal(results.filter((result) => result.response.status === 201).length, 1);
  assert.ok(results.some((result) => result.response.status === 400 || result.response.status === 409));

  const detail = await request(`/members/${member._id}`, { token: owner.token });
  assert.equal(detail.data.membershipBalances[0].amountPaid, 600);
  assert.equal(detail.data.membershipBalances[0].remainingBalance, 400);
});

test('invalid initial payments are rejected before creating a member', async () => {
  const owner = await registerOwner();
  const plan = await createPlan(owner.token, { pricePkr: 1000 });
  const response = await request('/members', {
    method: 'POST',
    token: owner.token,
    body: {
      fullName: 'Overpaid Member',
      phone: `0300${Math.floor(Math.random() * 1_000_0000).toString().padStart(7, '0')}`,
      planId: plan._id,
      amountPaid: 1000.01,
      method: 'cash',
    },
  });
  assert.equal(response.response.status, 400);
  const members = await request('/members', { token: owner.token });
  assert.equal(members.data.total, 0);
});

test('dashboard statistics reflect stored members, attendance, and payments', async () => {
  const owner = await registerOwner();
  const plan = await createPlan(owner.token, { pricePkr: 2000 });
  const member = await createMember(owner.token, {
    planId: plan._id,
    amountPaid: 500,
    method: 'cash',
  });

  const checkIn = await request('/attendance/check-in', {
    method: 'POST',
    token: owner.token,
    body: { memberId: member._id },
  });
  assert.equal(checkIn.response.status, 201);

  const dashboard = await request('/dashboard', { token: owner.token });
  assert.equal(dashboard.response.status, 200);
  assert.equal(dashboard.data.stats.totalMembers, 1);
  assert.equal(dashboard.data.stats.activeMemberships, 1);
  assert.equal(dashboard.data.stats.todaysAttendance, 1);
  assert.equal(dashboard.data.stats.monthlyCollected, 500);
  assert.equal(dashboard.data.stats.pendingOutstanding, 1500);
});

test('gym data is isolated across members, plans, attendance, payments, and dashboard', async () => {
  const gymA = await registerOwner('Gym A Owner');
  const gymB = await registerOwner('Gym B Owner');
  const planA = await createPlan(gymA.token, { name: 'Gym A Plan' });
  const memberA = await createMember(gymA.token, {
    fullName: 'Gym A Member',
    planId: planA._id,
    amountPaid: 100,
    method: 'cash',
  });

  const checkIn = await request('/attendance/check-in', {
    method: 'POST',
    token: gymA.token,
    body: { memberId: memberA._id },
  });
  assert.equal(checkIn.response.status, 201);

  const membersB = await request('/members', { token: gymB.token });
  assert.equal(membersB.data.total, 0);

  const memberDetailB = await request(`/members/${memberA._id}`, { token: gymB.token });
  assert.equal(memberDetailB.response.status, 404);

  const plansB = await request('/plans?includeInactive=true', { token: gymB.token });
  assert.equal(plansB.response.status, 200);
  assert.equal(plansB.data.length, 0);

  const planUpdateB = await request(`/plans/${planA._id}`, {
    method: 'PATCH',
    token: gymB.token,
    body: { name: 'Unauthorized Update' },
  });
  assert.equal(planUpdateB.response.status, 404);

  const paymentsB = await request('/payments', { token: gymB.token });
  assert.equal(paymentsB.data.total, 0);

  const attendanceB = await request('/attendance', { token: gymB.token });
  assert.equal(attendanceB.data.total, 0);

  const crossTenantCheckIn = await request('/attendance/check-in', {
    method: 'POST',
    token: gymB.token,
    body: { memberId: memberA._id },
  });
  assert.equal(crossTenantCheckIn.response.status, 404);

  const crossTenantPayment = await request('/payments', {
    method: 'POST',
    token: gymB.token,
    body: {
      membershipId: memberA.currentMembership,
      memberId: memberA._id,
      amountPaid: 100,
      method: 'cash',
      idempotencyKey: `cross-${randomUUID()}`,
    },
  });
  assert.equal(crossTenantPayment.response.status, 404);

  const dashboardB = await request('/dashboard', { token: gymB.token });
  assert.equal(dashboardB.data.stats.totalMembers, 0);
  assert.equal(dashboardB.data.stats.todaysAttendance, 0);
  assert.equal(dashboardB.data.stats.monthlyCollected, 0);
});

test('owner approval snapshots edited content and queues exactly one idempotent outbox record', async () => {
  const owner = await registerOwner();
  const draft = await createDraft(owner);

  const approved = await request(`/renewals/follow-ups/${draft._id}/approve`, {
    method: 'POST',
    token: owner.token,
    body: { editedMessage: 'Owner-reviewed message' },
  });
  assert.equal(approved.response.status, 200);
  assert.equal(approved.data.status, 'queued');
  assert.equal(approved.data.approvedMessage, 'Owner-reviewed message');
  assert.equal(approved.data.editedMessage, 'Owner-reviewed message');
  assert.equal(approved.data.approvedBy, owner.user._id);
  assert.ok(approved.data.approvedAt);
  assert.equal(approved.data.outbound.status, 'queued');
  assert.equal(approved.data.outbound.messageContent, 'Owner-reviewed message');
  assert.ok(approved.data.outbound.idempotencyKey);
  assert.ok(approved.data.outbound.n8nEventId);
  assert.equal(approved.data.outbound.n8nDispatchStatus, 'pending');

  const repeatedApproval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
    method: 'POST',
    token: owner.token,
    body: { editedMessage: 'A later request must not replace approved content' },
  });
  assert.equal(repeatedApproval.response.status, 200);
  assert.equal(repeatedApproval.data.outbound._id, approved.data.outbound._id);
  assert.equal(repeatedApproval.data.approvedMessage, 'Owner-reviewed message');
  assert.equal(await OutboundMessage.countDocuments({ gym: owner.gym._id, followUp: draft._id }), 1);
});

test('unapproved renewal drafts do not create n8n events or outbox records', async () => {
  const owner = await registerOwner();
  const draft = await createDraft(owner);

  assert.equal(draft.status, 'draft');
  assert.equal(draft.n8nEventId, undefined);
  assert.equal(await OutboundMessage.countDocuments({ gym: owner.gym._id }), 0);
});

test('legacy follow-up patch still supports editing and approving a draft', async () => {
  const owner = await registerOwner();
  const draft = await createDraft(owner);

  const approved = await request(`/renewals/follow-ups/${draft._id}`, {
    method: 'PATCH',
    token: owner.token,
    body: { editedMessage: 'Legacy UI reviewed message', status: 'approved' },
  });
  assert.equal(approved.response.status, 200);
  assert.equal(approved.data.status, 'queued');
  assert.equal(approved.data.approvedMessage, 'Legacy UI reviewed message');
  assert.ok(approved.data.outbound);
});

test('staff approval requires the existing renewals permission; explicitly authorized staff may approve', async () => {
  const owner = await registerOwner();
  const draft = await createDraft(owner);
  const unauthorizedStaff = await createStaff(owner, { renewals: false });

  const denied = await request(`/renewals/follow-ups/${draft._id}/approve`, {
    method: 'POST',
    token: unauthorizedStaff.token,
    body: { editedMessage: 'Staff message' },
  });
  assert.equal(denied.response.status, 403);
  assert.equal((await FollowUp.findById(draft._id)).status, 'draft');

  const authorizedStaff = await createStaff(owner, { renewals: true });
  const approved = await request(`/renewals/follow-ups/${draft._id}/approve`, {
    method: 'POST',
    token: authorizedStaff.token,
    body: { editedMessage: 'Authorized staff-reviewed message' },
  });
  assert.equal(approved.response.status, 200);
  assert.equal(approved.data.status, 'queued');
  assert.equal(approved.data.approvedBy, authorizedStaff._id);
});

test('renewal drafts are tenant isolated and cannot be dispatched before approval', async () => {
  const gymA = await registerOwner('Renewal Gym A');
  const gymB = await registerOwner('Renewal Gym B');
  const draft = await createDraft(gymA);

  const crossTenantApproval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
    method: 'POST',
    token: gymB.token,
    body: { editedMessage: 'Unauthorized' },
  });
  assert.equal(crossTenantApproval.response.status, 404);
  assert.equal((await FollowUp.findById(draft._id)).status, 'draft');
  assert.equal(await OutboundMessage.countDocuments({ gym: gymA.gym._id }), 0);

  const invalidDispatch = await request(`/renewals/follow-ups/${draft._id}`, {
    method: 'PATCH',
    token: gymA.token,
    body: { status: 'sending' },
  });
  assert.equal(invalidDispatch.response.status, 400);
  assert.equal(await OutboundMessage.countDocuments({ gym: gymA.gym._id }), 0);

  await assert.rejects(
    transitionOutboundMessage({
      outboundId: new mongoose.Types.ObjectId(),
      gymId: gymA.gym._id,
      nextStatus: 'sending',
    }),
    (error) => error.statusCode === 404
  );
});

test('outbound queue allows only controlled delivery transitions and one sending claim', async () => {
  const owner = await registerOwner();
  const draft = await createDraft(owner);
  const approval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
    method: 'POST',
    token: owner.token,
    body: { editedMessage: 'Approved message' },
  });
  const outboundId = approval.data.outbound._id;

  const claimed = await transitionOutboundMessage({
    outboundId,
    gymId: owner.gym._id,
    nextStatus: 'sending',
  });
  assert.equal(claimed.status, 'sending');
  assert.equal(claimed.attemptCount, 1);

  await assert.rejects(
    transitionOutboundMessage({
      outboundId,
      gymId: owner.gym._id,
      nextStatus: 'sending',
    }),
    (error) => error.statusCode === 409
  );

  const latest = await OutboundMessage.findById(outboundId);
  assert.equal(latest.status, 'sending');
  assert.equal(latest.attemptCount, 1);
  assert.equal((await FollowUp.findById(draft._id)).status, 'sending');

  const sent = await transitionOutboundMessage({
    outboundId,
    gymId: owner.gym._id,
    nextStatus: 'sent',
  });
  assert.equal(sent.status, 'sent');
  assert.ok(sent.sentAt);

  const delivered = await transitionOutboundMessage({
    outboundId,
    gymId: owner.gym._id,
    nextStatus: 'delivered',
  });
  assert.equal(delivered.status, 'delivered');
  assert.ok(delivered.deliveredAt);
});

test('owner can reject a draft without creating an outbound record', async () => {
  const owner = await registerOwner();
  const draft = await createDraft(owner);

  const rejected = await request(`/renewals/follow-ups/${draft._id}/reject`, {
    method: 'POST',
    token: owner.token,
  });
  assert.equal(rejected.response.status, 200);
  assert.equal(rejected.data.status, 'rejected');
  assert.equal(rejected.data.rejectedBy, owner.user._id);
  assert.ok(rejected.data.rejectedAt);
  assert.equal(await OutboundMessage.countDocuments({ gym: owner.gym._id }), 0);

  const cannotApprove = await request(`/renewals/follow-ups/${draft._id}/approve`, {
    method: 'POST',
    token: owner.token,
    body: {},
  });
  assert.equal(cannotApprove.response.status, 409);
});

test('deleting a member also removes their pending renewal and outbox records', async () => {
  const owner = await registerOwner();
  const draft = await createDraft(owner);
  const approval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
    method: 'POST',
    token: owner.token,
    body: {},
  });
  assert.equal(approval.response.status, 200);
  const outboundId = approval.data.outbound._id;
  await ChatwootContact.create({
    gym: owner.gym._id,
    member: draft.member,
    accountId: '123',
    inboxId: '77',
    contactId: '12',
    status: 'synced',
  });
  await ChatwootConversation.create({
    gym: owner.gym._id,
    member: draft.member,
    accountId: '123',
    inboxId: '77',
    contactId: '12',
    conversationId: '21',
  });
  await ChatwootMessage.create({
    gym: owner.gym._id,
    member: draft.member,
    accountId: '123',
    conversationId: '21',
    externalId: 'provider-delete-test',
    direction: 'incoming',
    content: 'Test message',
  });
  await ChatwootSyncJob.create({
    gym: owner.gym._id,
    member: draft.member,
    outbound: outboundId,
    idempotencyKey: approval.data.outbound.idempotencyKey,
  });

  const deleted = await request(`/members/${draft.member}`, {
    method: 'DELETE',
    token: owner.token,
  });
  assert.equal(deleted.response.status, 200);
  assert.equal(await FollowUp.countDocuments({ gym: owner.gym._id, member: draft.member }), 0);
  assert.equal(await OutboundMessage.countDocuments({ gym: owner.gym._id, member: draft.member }), 0);
  assert.equal(await ChatwootContact.countDocuments({ gym: owner.gym._id, member: draft.member }), 0);
  assert.equal(await ChatwootConversation.countDocuments({ gym: owner.gym._id, member: draft.member }), 0);
  assert.equal(await ChatwootMessage.countDocuments({ gym: owner.gym._id, member: draft.member }), 0);
  assert.equal(await ChatwootSyncJob.countDocuments({ gym: owner.gym._id, member: draft.member }), 0);
});

test('failed outbound messages retain errors and can be safely requeued for retry', async () => {
  const owner = await registerOwner();
  const draft = await createDraft(owner);
  const approval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
    method: 'POST',
    token: owner.token,
    body: {},
  });
  const outboundId = approval.data.outbound._id;

  await transitionOutboundMessage({ outboundId, gymId: owner.gym._id, nextStatus: 'sending' });
  const failed = await transitionOutboundMessage({
    outboundId,
    gymId: owner.gym._id,
    nextStatus: 'failed',
    errorMessage: 'Temporary provider failure',
  });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.lastError, 'Temporary provider failure');
  assert.ok(failed.failedAt);

  const requeued = await transitionOutboundMessage({
    outboundId,
    gymId: owner.gym._id,
    nextStatus: 'queued',
  });
  assert.equal(requeued.status, 'queued');
  assert.equal(requeued.lastError, '');
  assert.equal(requeued.failedAt, null);
  assert.equal((await FollowUp.findById(draft._id)).status, 'queued');
});

test('n8n callback accepts valid HMAC signatures and only records processing status', async () => {
  const restore = setN8nConfig();
  try {
    const owner = await registerOwner();
    const draft = await createDraft(owner);
    const approval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
      method: 'POST',
      token: owner.token,
      body: {},
    });
    const payload = {
      eventId: approval.data.outbound.n8nEventId,
      gymId: owner.gym._id,
      outboxId: approval.data.outbound._id,
      status: 'processing',
    };
    const eventId = randomUUID();
    const callback = await request('/integrations/n8n/callback', {
      method: 'POST',
      body: payload,
      extraHeaders: signedCallbackHeaders(payload, eventId),
    });

    assert.equal(callback.response.status, 200);
    assert.equal(callback.data.status, 'processing');
    assert.equal((await OutboundMessage.findById(payload.outboxId)).status, 'processing');
    assert.equal(await WebhookReceipt.countDocuments({ eventId }), 1);

    for (const status of ['sent', 'delivered']) {
      const nextPayload = {
        ...payload,
        status,
        ...(status === 'sent' ? { providerMessageId: 'waha-provider-message-123' } : {}),
      };
      const nextCallback = await request('/integrations/n8n/callback', {
        method: 'POST',
        body: nextPayload,
        extraHeaders: signedCallbackHeaders(nextPayload),
      });
      assert.equal(nextCallback.response.status, 200);
      assert.equal(nextCallback.data.status, status);
    }
    assert.equal((await FollowUp.findById(draft._id)).status, 'delivered');
    assert.equal(
      (await OutboundMessage.findById(payload.outboxId)).providerMessageId,
      'waha-provider-message-123'
    );
  } finally {
    restore();
  }
});

test('n8n callback rejects invalid signatures and expired timestamps', async () => {
  const restore = setN8nConfig();
  try {
    const owner = await registerOwner();
    const draft = await createDraft(owner);
    const approval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
      method: 'POST',
      token: owner.token,
      body: {},
    });
    const payload = {
      eventId: approval.data.outbound.n8nEventId,
      gymId: owner.gym._id,
      outboxId: approval.data.outbound._id,
      status: 'processing',
    };
    const invalid = await request('/integrations/n8n/callback', {
      method: 'POST',
      body: payload,
      extraHeaders: signedCallbackHeaders(payload, randomUUID(), undefined, {
        'X-GymSmart-Signature': `sha256=${'0'.repeat(64)}`,
      }),
    });
    assert.equal(invalid.response.status, 401);

    const expiredTimestamp = String(Math.floor(Date.now() / 1000) - 600);
    const expired = await request('/integrations/n8n/callback', {
      method: 'POST',
      body: payload,
      extraHeaders: signedCallbackHeaders(payload, randomUUID(), expiredTimestamp),
    });
    assert.equal(expired.response.status, 401);
    assert.equal((await OutboundMessage.findById(payload.outboxId)).status, 'queued');
  } finally {
    restore();
  }
});

test('n8n callback rejects duplicate callback event IDs', async () => {
  const restore = setN8nConfig();
  try {
    const owner = await registerOwner();
    const draft = await createDraft(owner);
    const approval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
      method: 'POST',
      token: owner.token,
      body: {},
    });
    const payload = {
      eventId: approval.data.outbound.n8nEventId,
      gymId: owner.gym._id,
      outboxId: approval.data.outbound._id,
      status: 'processing',
    };
    const headers = signedCallbackHeaders(payload);
    const first = await request('/integrations/n8n/callback', {
      method: 'POST',
      body: payload,
      extraHeaders: headers,
    });
    const replay = await request('/integrations/n8n/callback', {
      method: 'POST',
      body: payload,
      extraHeaders: headers,
    });

    assert.equal(first.response.status, 200);
    assert.equal(replay.response.status, 409);
  } finally {
    restore();
  }
});

test('n8n callback cannot update an outbox record using another gym ID', async () => {
  const restore = setN8nConfig();
  try {
    const gymA = await registerOwner('Callback Gym A');
    const gymB = await registerOwner('Callback Gym B');
    const draft = await createDraft(gymA);
    const approval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
      method: 'POST',
      token: gymA.token,
      body: {},
    });
    const payload = {
      eventId: approval.data.outbound.n8nEventId,
      gymId: gymB.gym._id,
      outboxId: approval.data.outbound._id,
      status: 'processing',
    };
    const callback = await request('/integrations/n8n/callback', {
      method: 'POST',
      body: payload,
      extraHeaders: signedCallbackHeaders(payload),
    });

    assert.equal(callback.response.status, 404);
    assert.equal((await OutboundMessage.findById(approval.data.outbound._id)).status, 'queued');
    assert.equal(await WebhookReceipt.countDocuments(), 0);
  } finally {
    restore();
  }
});

test('failed n8n event delivery is retried with the same signed event ID without changing message status', async () => {
  const secret = `test-webhook-secret-${randomUUID()}-long-enough`;
  let requests = 0;
  const received = [];
  const webhook = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const eventId = req.headers['x-gymsmart-event-id'];
    const timestamp = req.headers['x-gymsmart-timestamp'];
    const expected = createWebhookSignature({ secret, timestamp, eventId, rawBody });
    received.push({
      eventId,
      signature: req.headers['x-gymsmart-signature'],
      expected,
      body: JSON.parse(rawBody),
    });
    requests += 1;
    res.statusCode = requests === 1 ? 503 : 204;
    res.end();
  });
  webhook.listen(0, '127.0.0.1');
  await once(webhook, 'listening');
  const restore = setN8nConfig({
    url: `http://127.0.0.1:${webhook.address().port}/renewals`,
    secret,
  });

  try {
    const owner = await registerOwner();
    const draft = await createDraft(owner);
    const approval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
      method: 'POST',
      token: owner.token,
      body: {},
    });
    const outboxId = approval.data.outbound._id;

    const firstAttempt = await deliverPendingN8nEvents();
    assert.deepEqual(firstAttempt, { attempted: 1, acknowledged: 0 });
    let outbox = await OutboundMessage.findById(outboxId);
    assert.equal(outbox.n8nDispatchStatus, 'failed');
    assert.equal(outbox.status, 'queued');
    assert.equal(outbox.n8nLastError, 'n8n_http_503');

    await OutboundMessage.updateOne({ _id: outboxId }, { $set: { n8nNextAttemptAt: new Date(0) } });
    const retry = await deliverPendingN8nEvents();
    assert.deepEqual(retry, { attempted: 1, acknowledged: 1 });
    outbox = await OutboundMessage.findById(outboxId);
    assert.equal(outbox.n8nDispatchStatus, 'acknowledged');
    assert.equal(outbox.n8nDispatchAttempts, 2);
    assert.equal(outbox.status, 'queued');

    assert.equal(requests, 2);
    assert.equal(received[0].eventId, received[1].eventId);
    assert.equal(received[0].signature, received[0].expected);
    assert.equal(received[1].signature, received[1].expected);
    assert.deepEqual(Object.keys(received[0].body).sort(), [
      'approvedMessage',
      'eventId',
      'gymId',
      'memberName',
      'memberRef',
      'outboxId',
      'phone',
      'timestamp',
    ].sort());
    assert.equal(received[0].body.approvedMessage, approval.data.outbound.messageContent);
    assert.equal(received[0].body.eventId, approval.data.outbound.n8nEventId);
    assert.equal(received[0].body.memberRef, draft.member.toString());
    assert.equal(JSON.stringify(received[0].body).includes(secret), false);
  } finally {
    restore();
    webhook.close();
    await once(webhook, 'close');
  }
});

test('queued Phase 1 outbox records receive event metadata without losing their queued status', async () => {
  const webhook = createServer((_req, res) => {
    res.statusCode = 204;
    res.end();
  });
  webhook.listen(0, '127.0.0.1');
  await once(webhook, 'listening');
  const restore = setN8nConfig({
    url: `http://127.0.0.1:${webhook.address().port}/renewals`,
  });

  try {
    const owner = await registerOwner();
    const draft = await createDraft(owner);
    const approval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
      method: 'POST',
      token: owner.token,
      body: {},
    });
    const outboxId = approval.data.outbound._id;
    await OutboundMessage.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(outboxId) },
      {
        $unset: {
          n8nEventId: '',
          n8nEventCreatedAt: '',
          n8nDispatchStatus: '',
          n8nDispatchAttempts: '',
          n8nLastAttemptAt: '',
          n8nNextAttemptAt: '',
          n8nAcknowledgedAt: '',
          n8nLastError: '',
        },
      }
    );

    const dispatch = await deliverPendingN8nEvents();
    const updated = await OutboundMessage.findById(outboxId);
    assert.deepEqual(dispatch, { attempted: 1, acknowledged: 1 });
    assert.ok(updated.n8nEventId);
    assert.equal(updated.n8nDispatchStatus, 'acknowledged');
    assert.equal(updated.status, 'queued');
  } finally {
    restore();
    webhook.close();
    await once(webhook, 'close');
  }
});

test('signed n8n dispatch sends approved text through WAHA once and stores its provider ID', async () => {
  const restoreN8n = setN8nConfig();
  const requests = [];
  const waha = await startWahaMock(async (req, res, rawBody) => {
    requests.push({
      path: req.url,
      apiKey: req.headers['x-api-key'],
      body: JSON.parse(rawBody),
    });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: { _serialized: 'false_923001234567@c.us_message-123' } }));
  });
  const restoreWaha = setWahaConfig({ url: waha.url });

  try {
    const owner = await registerOwner();
    const { draft, outbound } = await createApprovedOutbox(owner, '0300-1234567');
    await transitionOutboundMessage({
      outboundId: outbound._id,
      gymId: owner.gym._id,
      nextStatus: 'processing',
    });
    const first = await dispatchFromN8n(outbound);

    assert.equal(first.response.status, 200);
    assert.equal(first.data.status, 'sent');
    assert.equal(first.data.providerMessageId, 'false_923001234567@c.us_message-123');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].path, '/api/sendText');
    assert.equal(requests[0].apiKey, process.env.WAHA_API_KEY);
    assert.deepEqual(requests[0].body, {
      session: `gymsmart-${owner.gym._id.toString()}`,
      chatId: '923001234567@c.us',
      text: 'Approved renewal message for test',
    });
    assert.equal((await OutboundMessage.findById(outbound._id)).status, 'sent');
    assert.equal((await FollowUp.findById(draft._id)).status, 'sent');

    const duplicate = await dispatchFromN8n(outbound);
    assert.equal(duplicate.response.status, 200);
    assert.equal(duplicate.data.duplicate, true);
    assert.equal(duplicate.data.status, 'sent');
    assert.equal(requests.length, 1);
  } finally {
    restoreWaha();
    restoreN8n();
    await waha.close();
  }
});

test('WAHA Core single-gym mode: only the bound gym uses the default session, outbound and inbound', async () => {
  const restoreN8n = setN8nConfig();
  const requests = [];
  const waha = await startWahaMock(async (req, res, rawBody) => {
    requests.push(JSON.parse(rawBody));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: { _serialized: 'true_923001234567@c.us_single-gym' } }));
  });
  const restoreWaha = setWahaConfig({ url: waha.url, session: 'default' });
  const previousGymBinding = process.env.WAHA_SESSION_GYM_ID;

  try {
    const boundOwner = await registerOwner('Bound Gym Owner');
    const otherOwner = await registerOwner('Other Gym Owner');
    process.env.WAHA_SESSION_GYM_ID = boundOwner.gym._id.toString();

    // Bound gym sends through WAHA Core's "default" session.
    const bound = await createApprovedOutbox(boundOwner, '0300-1234567');
    await transitionOutboundMessage({ outboundId: bound.outbound._id, gymId: boundOwner.gym._id, nextStatus: 'processing' });
    const sent = await dispatchFromN8n(bound.outbound);
    assert.equal(sent.response.status, 200);
    assert.equal(sent.data.status, 'sent');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].session, 'default');

    // Another gym must never borrow the bound gym's WhatsApp number.
    const other = await createApprovedOutbox(otherOwner, '0301-7654321');
    await transitionOutboundMessage({ outboundId: other.outbound._id, gymId: otherOwner.gym._id, nextStatus: 'processing' });
    const refused = await dispatchFromN8n(other.outbound);
    assert.equal(refused.response.status, 503);
    assert.match(refused.data.message, /not configured for this gym/i);
    assert.equal(requests.length, 1, 'nothing sent for the unbound gym');
    assert.equal((await OutboundMessage.findById(other.outbound._id)).status, 'processing');

    // Inbound on "default" maps only to the bound gym; per-gym session names are rejected in this mode.
    const headers = { 'X-WAHA-Webhook-Secret': process.env.WAHA_WEBHOOK_SECRET };
    const inbound = (session, id) => ({
      event: 'message',
      session,
      payload: {
        from: '923001234567@c.us',
        fromMe: false,
        id: { _serialized: `false_923001234567@c.us_${id}` },
        body: 'Single-gym inbound test',
        timestamp: Math.floor(Date.now() / 1000),
      },
    });
    const received = await request('/integrations/waha/webhook', { method: 'POST', body: inbound('default', 'in-1'), extraHeaders: headers });
    assert.equal(received.response.status, 200);
    assert.equal(received.data.queued, true);
    const stored = await ChatwootMessage.findOne({ providerMessageId: 'false_923001234567@c.us_in-1' });
    assert.equal(stored.gym.toString(), boundOwner.gym._id.toString());

    const perGym = await request('/integrations/waha/webhook', {
      method: 'POST',
      body: inbound(`gymsmart-${otherOwner.gym._id}`, 'in-2'),
      extraHeaders: headers,
    });
    assert.equal(perGym.response.status, 404);

    // Misconfigured binding fails closed.
    process.env.WAHA_SESSION_GYM_ID = 'not-an-object-id';
    const misconfigured = await request('/integrations/waha/webhook', { method: 'POST', body: inbound('default', 'in-3'), extraHeaders: headers });
    assert.equal(misconfigured.response.status, 503);
  } finally {
    if (previousGymBinding === undefined) delete process.env.WAHA_SESSION_GYM_ID;
    else process.env.WAHA_SESSION_GYM_ID = previousGymBinding;
    restoreWaha();
    restoreN8n();
    await waha.close();
  }
});

test('inbound WAHA messages from privacy linked IDs (@lid) are resolved to the member phone through WAHA', async () => {
  const lookups = [];
  let failLookups = false;
  const waha = await startWahaMock(async (req, res) => {
    lookups.push({ url: req.url, apiKey: req.headers['x-api-key'] });
    if (failLookups) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    if (req.url.endsWith(encodeURIComponent('111222333444555@lid'))) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ lid: '111222333444555@lid', pn: '923001112233@c.us' }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  });
  const restoreWaha = setWahaConfig({ url: waha.url });
  const previousGymBinding = process.env.WAHA_SESSION_GYM_ID;
  delete process.env.WAHA_SESSION_GYM_ID;

  try {
    const owner = await registerOwner('LID Gym Owner');
    const { draft } = await createApprovedOutbox(owner, '0300-1112233');
    const session = `gymsmart-${owner.gym._id}`;
    const headers = { 'X-WAHA-Webhook-Secret': process.env.WAHA_WEBHOOK_SECRET };
    const inbound = (from, id) => ({
      event: 'message',
      session,
      payload: {
        from,
        fromMe: false,
        id: { _serialized: `false_${from}_${id}` },
        body: 'Reply from a linked-ID sender',
        timestamp: Math.floor(Date.now() / 1000),
      },
    });

    const mapped = await request('/integrations/waha/webhook', {
      method: 'POST',
      body: inbound('111222333444555@lid', 'lid-1'),
      extraHeaders: headers,
    });
    assert.equal(mapped.response.status, 200);
    assert.equal(mapped.data.queued, true);
    assert.equal(lookups.length, 1);
    assert.equal(lookups[0].url, `/api/${session}/lids/${encodeURIComponent('111222333444555@lid')}`);
    assert.equal(lookups[0].apiKey, process.env.WAHA_API_KEY);
    const stored = await ChatwootMessage.findOne({ providerMessageId: 'false_111222333444555@lid_lid-1' });
    assert.equal(stored.member.toString(), draft.member.toString());
    assert.ok(await ChatwootInboundSyncJob.findOne({ message: stored._id }));

    const unknown = await request('/integrations/waha/webhook', {
      method: 'POST',
      body: inbound('999888777666555@lid', 'lid-2'),
      extraHeaders: headers,
    });
    assert.equal(unknown.response.status, 200);
    assert.equal(unknown.data.ignored, true);

    const group = await request('/integrations/waha/webhook', {
      method: 'POST',
      body: inbound('120363000000000000@g.us', 'grp-1'),
      extraHeaders: headers,
    });
    assert.equal(group.data.ignored, true);
    assert.equal(lookups.length, 2, 'group messages never trigger a WAHA lookup');

    failLookups = true;
    const outage = await request('/integrations/waha/webhook', {
      method: 'POST',
      body: inbound('111222333444555@lid', 'lid-3'),
      extraHeaders: headers,
    });
    assert.equal(outage.response.status, 503, 'WAHA lookup failure returns 503 so WAHA retries the webhook');
    assert.equal(await ChatwootMessage.countDocuments({ providerMessageId: 'false_111222333444555@lid_lid-3' }), 0);
  } finally {
    if (previousGymBinding === undefined) delete process.env.WAHA_SESSION_GYM_ID;
    else process.env.WAHA_SESSION_GYM_ID = previousGymBinding;
    restoreWaha();
    await waha.close();
  }
});

test('unapproved and cross-gym n8n dispatches are rejected before reaching WAHA', async () => {
  const restoreN8n = setN8nConfig();
  let requests = 0;
  const waha = await startWahaMock(async (_req, res) => {
    requests += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  const restoreWaha = setWahaConfig({ url: waha.url });

  try {
    const gymA = await registerOwner('Dispatch Gym A');
    const gymB = await registerOwner('Dispatch Gym B');
    const { draft, outbound } = await createApprovedOutbox(gymA, '0300-1234567');
    const invalidSignature = await dispatchFromN8n(outbound, gymA.gym._id, {
      'X-GymSmart-Signature': `sha256=${'0'.repeat(64)}`,
    });
    assert.equal(invalidSignature.response.status, 401);

    await FollowUp.updateOne({ _id: draft._id, gym: gymA.gym._id }, { $set: { status: 'draft' } });

    const unapproved = await dispatchFromN8n(outbound);
    assert.equal(unapproved.response.status, 403);

    const crossGym = await dispatchFromN8n(outbound, gymB.gym._id);
    assert.equal(crossGym.response.status, 404);
    assert.equal(requests, 0);
    assert.equal((await OutboundMessage.findById(outbound._id)).status, 'queued');
  } finally {
    restoreWaha();
    restoreN8n();
    await waha.close();
  }
});

test('invalid member phone is failed without calling WAHA', async () => {
  const restoreN8n = setN8nConfig();
  let requests = 0;
  const waha = await startWahaMock(async (_req, res) => {
    requests += 1;
    res.writeHead(200);
    res.end('{}');
  });
  const restoreWaha = setWahaConfig({ url: waha.url });

  try {
    const owner = await registerOwner();
    const { draft, outbound } = await createApprovedOutbox(owner, 'not a phone');
    const response = await dispatchFromN8n(outbound);

    assert.equal(response.response.status, 422);
    assert.equal(response.data.status, 'failed');
    assert.equal(response.data.retryable, false);
    assert.equal(response.data.ok, false);
    assert.equal((await OutboundMessage.findById(outbound._id)).lastError, 'invalid_recipient_number');
    assert.equal((await FollowUp.findById(draft._id)).status, 'failed');
    assert.equal(requests, 0);
  } finally {
    restoreWaha();
    restoreN8n();
    await waha.close();
  }
});

test('WAHA 429 failures can be retried after backoff without duplicating an accepted send', async () => {
  const restoreN8n = setN8nConfig();
  const requests = [];
  const waha = await startWahaMock(async (req, res, rawBody) => {
    requests.push({
      eventId: req.headers['x-gymsmart-event-id'],
      body: JSON.parse(rawBody),
    });
    if (requests.length === 1) {
      res.writeHead(429);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'waha-message-after-retry' }));
  });
  const restoreWaha = setWahaConfig({ url: waha.url });

  try {
    const owner = await registerOwner();
    const { outbound } = await createApprovedOutbox(owner, '+92 300 1234567');
    const first = await dispatchFromN8n(outbound);
    assert.equal(first.response.status, 503);
    assert.equal(first.data.status, 'failed');
    assert.equal(first.data.retryable, true);
    assert.ok(first.data.retryAt);

    const tooEarly = await dispatchFromN8n(outbound);
    assert.equal(tooEarly.response.status, 429);
    assert.equal(requests.length, 1);

    await OutboundMessage.updateOne(
      { _id: outbound._id },
      { $set: { sendNextAttemptAt: new Date(0) } }
    );
    const retried = await dispatchFromN8n(outbound);
    assert.equal(retried.response.status, 200);
    assert.equal(retried.data.status, 'sent');
    assert.equal(retried.data.providerMessageId, 'waha-message-after-retry');
    assert.equal(requests.length, 2);
    assert.equal(requests[0].eventId, requests[1].eventId);
    assert.equal((await OutboundMessage.findById(outbound._id)).attemptCount, 2);
  } finally {
    restoreWaha();
    restoreN8n();
    await waha.close();
  }
});

test('permanent WAHA rejection is retained and cannot be retried indefinitely', async () => {
  const restoreN8n = setN8nConfig();
  let requests = 0;
  const waha = await startWahaMock(async (_req, res) => {
    requests += 1;
    res.writeHead(400);
    res.end();
  });
  const restoreWaha = setWahaConfig({ url: waha.url });

  try {
    const owner = await registerOwner();
    const { outbound } = await createApprovedOutbox(owner, '0300-1234567');
    const failure = await dispatchFromN8n(outbound);
    assert.equal(failure.response.status, 502);
    assert.equal(failure.data.status, 'failed');
    assert.equal(failure.data.retryable, false);
    assert.equal(failure.data.errorCode, 'waha_http_400');

    const noRetry = await dispatchFromN8n(outbound);
    assert.equal(noRetry.response.status, 409);
    assert.equal(requests, 1);
  } finally {
    restoreWaha();
    restoreN8n();
    await waha.close();
  }
});

test('authorized users can safely retry confirmed failures once through a new n8n event', async () => {
  const restoreN8n = setN8nConfig();
  const n8nEvents = [];
  const webhook = await startWahaMock(async (_req, res, rawBody) => {
    n8nEvents.push(JSON.parse(rawBody));
    res.writeHead(204);
    res.end();
  });
  const restoreN8nUrl = setN8nConfig({ url: webhook.url });
  let wahaSends = 0;
  const waha = await startWahaMock(async (_req, res) => {
    wahaSends += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'retry-send-provider-id' }));
  });
  const restoreWaha = setWahaConfig({ url: waha.url });

  try {
    const owner = await registerOwner();
    const otherOwner = await registerOwner('Other Gym');
    const unauthorizedStaff = await createStaff(owner, { renewals: false });
    const { draft, outbound } = await createApprovedOutbox(owner, '0300-1234567');
    await transitionOutboundMessage({
      outboundId: outbound._id,
      gymId: owner.gym._id,
      nextStatus: 'sending',
    });
    await transitionOutboundMessage({
      outboundId: outbound._id,
      gymId: owner.gym._id,
      nextStatus: 'failed',
      errorMessage: 'operator_confirmed_not_sent',
    });

    const attention = await request('/integrations/renewal-outbox/attention', {
      token: owner.token,
    });
    assert.equal(attention.response.status, 200);
    assert.equal(attention.data.items.find((item) => item._id === outbound._id).canRetry, true);

    const unauthorized = await request(`/integrations/renewal-outbox/${outbound._id}/retry`, {
      method: 'POST',
      token: unauthorizedStaff.token,
    });
    assert.equal(unauthorized.response.status, 403);
    const crossGym = await request(`/integrations/renewal-outbox/${outbound._id}/retry`, {
      method: 'POST',
      token: otherOwner.token,
    });
    assert.equal(crossGym.response.status, 404);

    const concurrentRetries = await Promise.all([
      request(`/integrations/renewal-outbox/${outbound._id}/retry`, {
        method: 'POST',
        token: owner.token,
      }),
      request(`/integrations/renewal-outbox/${outbound._id}/retry`, {
        method: 'POST',
        token: owner.token,
      }),
    ]);
    assert.deepEqual(
      concurrentRetries.map((result) => result.response.status).sort(),
      [200, 409]
    );

    const retried = await OutboundMessage.findById(outbound._id);
    assert.equal(retried.status, 'queued');
    assert.equal(retried.n8nDispatchStatus, 'pending');
    assert.notEqual(retried.n8nEventId, outbound.n8nEventId);
    assert.equal(retried.idempotencyKey, outbound.idempotencyKey);
    assert.equal(retried.operatorHistory.at(-1).action, 'waha_manual_retry');
    assert.equal((await FollowUp.findById(draft._id)).status, 'queued');

    const duplicate = await request(`/integrations/renewal-outbox/${outbound._id}/retry`, {
      method: 'POST',
      token: owner.token,
    });
    assert.equal(duplicate.response.status, 409);

    const delivery = await deliverPendingN8nEvents();
    assert.equal(delivery.acknowledged, 1);
    assert.equal(n8nEvents.length, 1);
    assert.equal(n8nEvents[0].eventId, retried.n8nEventId);

    const dispatched = await dispatchFromN8n(await OutboundMessage.findById(outbound._id));
    assert.equal(dispatched.response.status, 200);
    assert.equal(dispatched.data.status, 'sent');
    assert.equal(wahaSends, 1);
  } finally {
    restoreWaha();
    restoreN8nUrl();
    restoreN8n();
    await waha.close();
    await webhook.close();
  }
});

test('WAHA timeout is recorded as an unknown outcome and is not automatically retried', async () => {
  const restoreN8n = setN8nConfig();
  let requests = 0;
  const waha = await startWahaMock(async (_req, res) => {
    requests += 1;
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (!res.destroyed) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'late-unknown-provider-id' }));
    }
  });
  const restoreWaha = setWahaConfig({ url: waha.url });

  try {
    const owner = await registerOwner();
    const { outbound } = await createApprovedOutbox(owner, '0300-1234567');
    const response = await dispatchFromN8n(outbound);
    assert.equal(response.response.status, 502);
    assert.equal(response.data.status, 'failed');
    assert.equal(response.data.retryable, false);
    assert.equal((await OutboundMessage.findById(outbound._id)).lastError, 'provider_timeout_unknown');

    const duplicate = await dispatchFromN8n(outbound);
    assert.equal(duplicate.response.status, 409);
    const unsafeRetry = await request(`/integrations/renewal-outbox/${outbound._id}/retry`, {
      method: 'POST',
      token: owner.token,
    });
    assert.equal(unsafeRetry.response.status, 409);
    await new Promise((resolve) => setTimeout(resolve, 175));
    assert.equal(requests, 1);
  } finally {
    restoreWaha();
    restoreN8n();
    await waha.close();
  }
});

test('stale WAHA sends are flagged for manual review and are never automatically resent', async () => {
  const restoreN8n = setN8nConfig();
  let sends = 0;
  const waha = await startWahaMock((_req, res) => {
    sends += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  const restoreWaha = setWahaConfig({ url: waha.url });
  const previousStaleThreshold = process.env.WAHA_STALE_SEND_MS;
  process.env.WAHA_STALE_SEND_MS = '1000';

  try {
    const owner = await registerOwner();
    const { draft, outbound } = await createApprovedOutbox(owner, '0300-1234567');
    await transitionOutboundMessage({
      outboundId: outbound._id,
      gymId: owner.gym._id,
      nextStatus: 'sending',
    });
    await OutboundMessage.updateOne(
      { _id: outbound._id },
      { $set: { sendingAt: new Date(Date.now() - 10000) } }
    );

    const recovery = await reconcileRenewalState();
    const stale = await OutboundMessage.findById(outbound._id);
    assert.equal(recovery.staleMarked, 1);
    assert.equal(stale.status, 'manual_review');
    assert.equal(stale.operatorHistory.at(-1).action, 'stale_send_flagged');
    assert.equal((await FollowUp.findById(draft._id)).status, 'manual_review');

    const dispatch = await dispatchFromN8n(outbound);
    assert.equal(dispatch.response.status, 403);
    assert.equal(sends, 0);
  } finally {
    restoreWaha();
    restoreN8n();
    if (previousStaleThreshold === undefined) delete process.env.WAHA_STALE_SEND_MS;
    else process.env.WAHA_STALE_SEND_MS = previousStaleThreshold;
    await waha.close();
  }
});

test('renewal operators can reconcile an ambiguous send once and unauthorized staff cannot', async () => {
  const owner = await registerOwner();
  const staffWithoutRenewals = await createStaff(owner, { renewals: false });
  const authorizedStaff = await createStaff(owner, { renewals: true });
  const { draft, outbound } = await createApprovedOutbox(owner);
  await transitionOutboundMessage({
    outboundId: outbound._id,
    gymId: owner.gym._id,
    nextStatus: 'sending',
  });
  await OutboundMessage.updateOne(
    { _id: outbound._id },
    { $set: { sendingAt: new Date(Date.now() - 600000) } }
  );
  const previousStaleThreshold = process.env.WAHA_STALE_SEND_MS;
  process.env.WAHA_STALE_SEND_MS = '1000';

  try {
    const attention = await request('/integrations/renewal-outbox/attention', {
      token: authorizedStaff.token,
    });
    assert.equal(attention.response.status, 200);
    assert.equal(attention.data.items.some((item) => item._id === outbound._id), true);

    const denied = await request(`/integrations/renewal-outbox/${outbound._id}/reconcile`, {
      method: 'POST',
      token: staffWithoutRenewals.token,
      body: { action: 'confirmed_sent' },
    });
    assert.equal(denied.response.status, 403);

    const payload = {
      action: 'confirmed_sent',
      providerMessageId: 'waha-reconciled-message-id',
      note: 'Verified in WAHA session history',
    };
    const reconciled = await request(`/integrations/renewal-outbox/${outbound._id}/reconcile`, {
      method: 'POST',
      token: authorizedStaff.token,
      body: payload,
    });
    assert.equal(reconciled.response.status, 200);
    assert.equal(reconciled.data.status, 'sent');

    const duplicate = await request(`/integrations/renewal-outbox/${outbound._id}/reconcile`, {
      method: 'POST',
      token: authorizedStaff.token,
      body: payload,
    });
    assert.equal(duplicate.response.status, 409);

    const updated = await OutboundMessage.findById(outbound._id);
    assert.equal(updated.providerMessageId, payload.providerMessageId);
    assert.equal(updated.operatorHistory.at(-1).actor.toString(), authorizedStaff._id);
    assert.equal(updated.operatorHistory.at(-1).action, 'confirmed_sent');
    assert.equal(updated.operatorHistory.length, 1);
    assert.equal((await FollowUp.findById(draft._id)).status, 'sent');
    assert.equal(await ChatwootSyncJob.countDocuments({ outbound: outbound._id }), 1);

    const failed = await createApprovedOutbox(owner);
    await transitionOutboundMessage({
      outboundId: failed.outbound._id,
      gymId: owner.gym._id,
      nextStatus: 'sending',
    });
    await OutboundMessage.updateOne(
      { _id: failed.outbound._id },
      { $set: { sendingAt: new Date(Date.now() - 600000) } }
    );
    const confirmedFailed = await request(
      `/integrations/renewal-outbox/${failed.outbound._id}/reconcile`,
      {
        method: 'POST',
        token: authorizedStaff.token,
        body: { action: 'confirmed_failed', note: 'Verified not delivered' },
      }
    );
    assert.equal(confirmedFailed.response.status, 200);
    assert.equal(confirmedFailed.data.status, 'failed');
    assert.equal((await OutboundMessage.findById(failed.outbound._id)).sendNextAttemptAt, null);
    assert.equal((await FollowUp.findById(failed.draft._id)).status, 'failed');

    const review = await createApprovedOutbox(owner);
    await transitionOutboundMessage({
      outboundId: review.outbound._id,
      gymId: owner.gym._id,
      nextStatus: 'sending',
    });
    await OutboundMessage.updateOne(
      { _id: review.outbound._id },
      { $set: { sendingAt: new Date(Date.now() - 600000) } }
    );
    const heldForReview = await request(
      `/integrations/renewal-outbox/${review.outbound._id}/reconcile`,
      {
        method: 'POST',
        token: authorizedStaff.token,
        body: { action: 'manual_review', note: 'Provider log unavailable' },
      }
    );
    assert.equal(heldForReview.response.status, 200);
    assert.equal(heldForReview.data.status, 'manual_review');
  } finally {
    if (previousStaleThreshold === undefined) delete process.env.WAHA_STALE_SEND_MS;
    else process.env.WAHA_STALE_SEND_MS = previousStaleThreshold;
  }
});

test('recovery repairs partial FollowUp updates and recreates Chatwoot jobs idempotently', async () => {
  const owner = await registerOwner();
  const { draft, outbound } = await createApprovedOutbox(owner);
  await OutboundMessage.updateOne(
    { _id: outbound._id, gym: owner.gym._id },
    { $set: { status: 'sent', sentAt: new Date() } }
  );

  const firstRecovery = await reconcileRenewalState();
  assert.equal(firstRecovery.followUpsRepaired, 1);
  assert.equal(firstRecovery.chatwootJobsRestored, 1);
  assert.equal((await FollowUp.findById(draft._id)).status, 'sent');
  assert.equal(await ChatwootSyncJob.countDocuments({ outbound: outbound._id }), 1);

  const secondRecovery = await reconcileRenewalState();
  assert.equal(secondRecovery.followUpsRepaired, 0);
  assert.equal(secondRecovery.chatwootJobsRestored, 0);
  assert.equal(await ChatwootSyncJob.countDocuments({ outbound: outbound._id }), 1);
});

test('recovery completes an approval interrupted before its outbox record was persisted', async () => {
  const owner = await registerOwner();
  const draft = await createDraft(owner);
  const approval = await request(`/renewals/follow-ups/${draft._id}/approve`, {
    method: 'POST',
    token: owner.token,
    body: { editedMessage: 'Approved renewal message for test' },
  });
  assert.equal(approval.response.status, 200);
  const previousEventId = approval.data.outbound.n8nEventId;

  await OutboundMessage.deleteOne({ _id: approval.data.outbound._id, gym: owner.gym._id });
  await FollowUp.updateOne(
    { _id: draft._id, gym: owner.gym._id },
    { $set: { status: 'approved', queuedAt: null } }
  );

  const recovery = await reconcileRenewalState();
  const recoveredFollowUp = await FollowUp.findById(draft._id);
  const recoveredOutbound = await OutboundMessage.findOne({
    gym: owner.gym._id,
    followUp: draft._id,
  });
  assert.equal(recovery.approvedOutboxesEnsured, 1);
  assert.ok(recoveredOutbound);
  assert.notEqual(recoveredOutbound.n8nEventId, previousEventId);
  assert.equal(recoveredOutbound.messageContent, recoveredFollowUp.approvedMessage);
  assert.equal(recoveredFollowUp.status, 'queued');

  const rerun = await reconcileRenewalState();
  assert.equal(rerun.approvedOutboxesEnsured, 0);
  assert.equal(await OutboundMessage.countDocuments({ gym: owner.gym._id, followUp: draft._id }), 1);
});

test('n8n retries are bounded, dead-lettered events can be retried once with their original event ID', async () => {
  let requests = 0;
  const webhook = createServer((_req, res) => {
    requests += 1;
    res.statusCode = requests <= 2 ? 503 : 204;
    res.end();
  });
  webhook.listen(0, '127.0.0.1');
  await once(webhook, 'listening');
  const restore = setN8nConfig({
    url: `http://127.0.0.1:${webhook.address().port}/renewals`,
    maxAttempts: '2',
  });

  try {
    const owner = await registerOwner();
    const { outbound } = await createQueuedApprovedOutbox(owner);

    await deliverPendingN8nEvents();
    await OutboundMessage.updateOne(
      { _id: outbound._id },
      { $set: { n8nNextAttemptAt: new Date(0) } }
    );
    await deliverPendingN8nEvents();

    let updated = await OutboundMessage.findById(outbound._id);
    assert.equal(updated.n8nDispatchStatus, 'dead_letter');
    assert.equal(updated.n8nDispatchAttempts, 2);
    assert.equal(updated.n8nTotalDispatchAttempts, 2);
    assert.ok(updated.n8nDeadLetteredAt);
    assert.equal(requests, 2);

    const unauthorized = await createStaff(owner, { renewals: false });
    const deniedRetry = await request(`/integrations/n8n/outbox/${outbound._id}/retry`, {
      method: 'POST',
      token: unauthorized.token,
    });
    assert.equal(deniedRetry.response.status, 403);

    const retry = await request(`/integrations/n8n/outbox/${outbound._id}/retry`, {
      method: 'POST',
      token: owner.token,
    });
    assert.equal(retry.response.status, 200);
    assert.equal(retry.data.eventId, outbound.n8nEventId);
    assert.equal(retry.data.status, 'pending');

    const duplicateRetry = await request(`/integrations/n8n/outbox/${outbound._id}/retry`, {
      method: 'POST',
      token: owner.token,
    });
    assert.equal(duplicateRetry.response.status, 404);

    await deliverPendingN8nEvents();
    updated = await OutboundMessage.findById(outbound._id);
    assert.equal(updated.n8nDispatchStatus, 'acknowledged');
    assert.equal(updated.n8nDispatchAttempts, 1);
    assert.equal(updated.n8nTotalDispatchAttempts, 3);
    assert.equal(updated.n8nEventId, outbound.n8nEventId);
    assert.equal(updated.n8nManualRetryCount, 1);
    assert.equal(updated.operatorHistory.at(-1).action, 'n8n_manual_retry');
    assert.equal(requests, 3);
  } finally {
    restore();
    webhook.close();
    await once(webhook, 'close');
  }
});

test('n8n authentication failures go directly to dead letter without repeated requests', async () => {
  let requests = 0;
  const webhook = createServer((_req, res) => {
    requests += 1;
    res.writeHead(401);
    res.end();
  });
  webhook.listen(0, '127.0.0.1');
  await once(webhook, 'listening');
  const restore = setN8nConfig({
    url: `http://127.0.0.1:${webhook.address().port}/renewals`,
    maxAttempts: '5',
  });

  try {
    const owner = await registerOwner();
    const { outbound } = await createQueuedApprovedOutbox(owner);
    await deliverPendingN8nEvents();
    const failed = await OutboundMessage.findById(outbound._id);
    assert.equal(failed.n8nDispatchStatus, 'dead_letter');
    assert.equal(failed.n8nLastError, 'n8n_http_401');
    assert.equal(failed.n8nNextAttemptAt, null);
    assert.equal(requests, 1);
    await deliverPendingN8nEvents();
    assert.equal(requests, 1);
  } finally {
    restore();
    webhook.close();
    await once(webhook, 'close');
  }
});

test('archived members are excluded from renewal candidates and new draft generation', async () => {
  const owner = await registerOwner();
  const member = await createMember(owner.token);
  await Member.updateOne(
    { _id: member._id, gym: owner.gym._id },
    {
      $set: {
        membershipStatus: 'archived',
        membershipExpiryDate: new Date(Date.now() - 86400000),
      },
    }
  );

  const dashboard = await request('/renewals', { token: owner.token });
  assert.equal(dashboard.response.status, 200);
  const candidates = [
    ...dashboard.data.expiringToday,
    ...dashboard.data.expiring3,
    ...dashboard.data.expiring7,
    ...dashboard.data.expired,
  ];
  assert.equal(candidates.some((candidate) => candidate._id === member._id), false);

  const generated = await request('/renewals/generate', {
    method: 'POST',
    token: owner.token,
    body: { memberId: member._id, language: 'en' },
  });
  assert.equal(generated.response.status, 404);
  assert.equal(await FollowUp.countDocuments({ gym: owner.gym._id, member: member._id }), 0);
});

test('gym calendar helpers normalize date-only input and instants to Pakistan day boundaries', () => {
  assert.equal(startOfGymDay('2025-03-10').toISOString(), '2025-03-09T19:00:00.000Z');
  assert.equal(gymDateKey(new Date('2025-03-09T20:00:00.000Z')), '2025-03-10');
  assert.equal(gymDateKey(new Date('2025-03-09T18:59:59.999Z')), '2025-03-09');
  assert.equal(gymDateKey(addGymDays('2025-03-10', 1)), '2025-03-11');
});

test('renewal dashboard places membership dates in non-overlapping Pakistan calendar buckets', async () => {
  const owner = await registerOwner();
  const plan = await createPlan(owner.token, { durationDays: 30 });
  const today = gymDateKey(new Date());
  const createExpiringMember = async (expiryOffset, fullName) =>
    createMember(owner.token, {
      fullName,
      planId: plan._id,
      membershipStartDate: gymDateKey(addGymDays(today, expiryOffset - plan.durationDays)),
    });

  const todayMember = await createExpiringMember(0, 'Expires Today');
  const threeDayMember = await createExpiringMember(3, 'Expires In Three Days');
  const sevenDayMember = await createExpiringMember(7, 'Expires In Seven Days');
  const expiredMember = await createExpiringMember(-1, 'Expired Yesterday');

  const dashboard = await request('/renewals', { token: owner.token });
  assert.equal(dashboard.response.status, 200);
  assert.deepEqual(dashboard.data.expiringToday.map((member) => member._id), [todayMember._id]);
  assert.deepEqual(dashboard.data.expiring3.map((member) => member._id), [threeDayMember._id]);
  assert.deepEqual(dashboard.data.expiring7.map((member) => member._id), [sevenDayMember._id]);
  assert.ok(dashboard.data.expired.some((member) => member._id === expiredMember._id));
});

test('renewal sync repairs a partially updated expired membership and keeps archived members archived', async () => {
  const owner = await registerOwner();
  const plan = await createPlan(owner.token, { durationDays: 30 });
  const expired = await createMember(owner.token, {
    fullName: 'Status Recovery Member',
    planId: plan._id,
    amountPaid: plan.pricePkr,
    method: 'cash',
    membershipStartDate: gymDateKey(addGymDays(new Date(), -31)),
  });
  const archived = await createMember(owner.token, {
    fullName: 'Archived Expired Member',
    planId: plan._id,
    amountPaid: plan.pricePkr,
    method: 'cash',
    membershipStartDate: gymDateKey(addGymDays(new Date(), -31)),
  });
  const active = await createMember(owner.token, {
    fullName: 'Stale Expiry Cache Member',
    planId: plan._id,
    amountPaid: plan.pricePkr,
    method: 'cash',
    membershipStartDate: gymDateKey(new Date()),
  });
  const orphaned = await createMember(owner.token, { fullName: 'Missing Membership Member' });
  await Membership.updateOne(
    { _id: expired.currentMembership, gym: owner.gym._id },
    { $set: { status: 'expired' } }
  );
  await Member.updateOne(
    { _id: expired._id, gym: owner.gym._id },
    { $set: { membershipStatus: 'active' } }
  );
  await Member.updateOne(
    { _id: archived._id, gym: owner.gym._id },
    { $set: { membershipStatus: 'archived' } }
  );
  await Member.updateOne(
    { _id: active._id, gym: owner.gym._id },
    { $set: { membershipExpiryDate: startOfGymDay(addGymDays(new Date(), -1)) } }
  );
  await Member.updateOne(
    { _id: orphaned._id, gym: owner.gym._id },
    {
      $set: {
        membershipStatus: 'active',
        membershipExpiryDate: startOfGymDay(addGymDays(new Date(), -1)),
      },
    }
  );

  const dashboard = await request('/renewals', { token: owner.token });
  assert.equal(dashboard.response.status, 200);
  const repaired = await Member.findById(expired._id);
  const keptArchived = await Member.findById(archived._id);
  const repairedActive = await Member.findById(active._id);
  const repairedOrphan = await Member.findById(orphaned._id);
  const activeMembership = await Membership.findById(active.currentMembership);
  assert.equal(repaired.membershipStatus, 'expired');
  assert.equal(keptArchived.membershipStatus, 'archived');
  assert.equal(repairedActive.membershipStatus, 'active');
  assert.equal(gymDateKey(repairedActive.membershipExpiryDate), gymDateKey(activeMembership.endDate));
  assert.equal(repairedOrphan.membershipStatus, 'expired');
  assert.ok(dashboard.data.expired.some((member) => member._id === expired._id.toString()));
  assert.ok(dashboard.data.expired.some((member) => member._id === orphaned._id.toString()));
  assert.equal(dashboard.data.expired.some((member) => member._id === archived._id.toString()), false);
});

  test('Chatwoot contact sync creates once and updates the existing tenant mapping', async () => {
    const calls = [];
    const chatwoot = await startWahaMock(async (req, res, rawBody) => {
      const body = rawBody ? JSON.parse(rawBody) : null;
      calls.push({ method: req.method, path: req.url, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.method === 'GET') {
        res.end(JSON.stringify({ payload: [] }));
      } else if (req.method === 'POST' && req.url.endsWith('/contacts')) {
        res.end(
          JSON.stringify({
            payload: {
              id: 41,
              identifier: body?.identifier,
              contact_inboxes: [{ inbox: { id: 77 }, source_id: 'contact-source-41' }],
            },
          })
        );
      } else {
        res.end(JSON.stringify({ id: 41 }));
      }
    });
    const restoreChatwoot = setChatwootConfig();

    try {
      const owner = await registerOwner('Chatwoot Contact Owner');
      await configureChatwootGym(owner, chatwoot.url);
      const member = await createMember(owner.token, { fullName: 'First Contact Name' });
      const first = await request(`/integrations/chatwoot/members/${member._id}/sync`, {
        method: 'POST',
        token: owner.token,
      });
      assert.equal(first.response.status, 200);
      assert.equal(first.data.status, 'synced');
      assert.equal(first.data.contactId, '41');

      await Member.updateOne(
        { _id: member._id, gym: owner.gym._id },
        { $set: { fullName: 'Updated Contact Name' } }
      );
      const second = await request(`/integrations/chatwoot/members/${member._id}/sync`, {
        method: 'POST',
        token: owner.token,
      });
      assert.equal(second.response.status, 200);
      assert.equal(second.data.contactId, '41');
      assert.equal(calls.filter((call) => call.method === 'POST' && call.path.endsWith('/contacts')).length, 1);
      assert.equal(calls.filter((call) => call.method === 'PATCH' && call.path.endsWith('/contacts/41')).length, 1);
      assert.equal(calls.at(-1).body.name, 'Updated Contact Name');

      const mapping = await ChatwootContact.findOne({ gym: owner.gym._id, member: member._id });
      assert.equal(mapping.contactId, '41');
      assert.equal(mapping.sourceId, 'contact-source-41');
      assert.equal(mapping.status, 'synced');
    } finally {
      restoreChatwoot();
      await chatwoot.close();
    }
  });

  test('Chatwoot credentials are owner-only, hidden from responses, and unique per gym', async () => {
    const gymA = await registerOwner('Chatwoot Config A');
    const gymB = await registerOwner('Chatwoot Config B');
    const staff = await createStaff(gymA, {});
    const apiToken = `private-chatwoot-token-${randomUUID()}`;
    const webhookSecret = `private-chatwoot-webhook-${randomUUID()}-long-enough`;
    const payload = {
      baseUrl: 'https://chatwoot.example.test',
      accountId: '881',
      inboxId: '4',
      apiToken,
      webhookSecret,
    };

    const denied = await request('/settings/integrations/chatwoot', {
      method: 'PATCH',
      token: staff.token,
      body: payload,
    });
    assert.equal(denied.response.status, 403);

    const saved = await request('/settings/integrations/chatwoot', {
      method: 'PATCH',
      token: gymA.token,
      body: payload,
    });
    assert.equal(saved.response.status, 200);
    assert.equal(saved.data.configured, true);
    assert.equal(JSON.stringify(saved.data).includes(apiToken), false);
    assert.equal(JSON.stringify(saved.data).includes(webhookSecret), false);

    const retrieved = await request('/settings/integrations/chatwoot', { token: gymA.token });
    assert.equal(retrieved.response.status, 200);
    assert.equal(retrieved.data.apiTokenConfigured, true);
    assert.equal(retrieved.data.webhookSecretConfigured, true);
    assert.equal(JSON.stringify(retrieved.data).includes(apiToken), false);
    assert.equal(JSON.stringify(retrieved.data).includes(webhookSecret), false);

    const duplicateAccount = await request('/settings/integrations/chatwoot', {
      method: 'PATCH',
      token: gymB.token,
      body: payload,
    });
    assert.equal(duplicateAccount.response.status, 409);
  });

  test('sent approved renewals sync to Chatwoot as private, idempotent conversation notes', async () => {
    const calls = [];
    const chatwoot = await startWahaMock(async (req, res, rawBody) => {
      const body = rawBody ? JSON.parse(rawBody) : null;
      calls.push({ method: req.method, path: req.url, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.method === 'GET' && req.url.includes('/contacts/search')) {
        res.end(JSON.stringify({ payload: [] }));
      } else if (req.method === 'POST' && req.url.endsWith('/contacts')) {
        res.end(
          JSON.stringify({
            payload: {
              id: 42,
              contact_inboxes: [{ inbox: { id: 77 }, source_id: 'contact-source-42' }],
            },
          })
        );
      } else if (req.method === 'GET' && req.url.endsWith('/contacts/42/conversations')) {
        res.end(JSON.stringify({ payload: [] }));
      } else if (req.method === 'POST' && req.url.endsWith('/conversations')) {
        res.end(JSON.stringify({ id: 62, status: 'open' }));
      } else if (req.method === 'GET' && req.url.endsWith('/conversations/62/messages')) {
        res.end(JSON.stringify({ payload: [] }));
      } else if (req.method === 'POST' && req.url.endsWith('/conversations/62/messages')) {
        res.end(JSON.stringify({ id: 92, source_id: body.source_id, private: true }));
      } else {
        res.end(JSON.stringify({ id: 42 }));
      }
    });
    const restoreChatwoot = setChatwootConfig();

    try {
      const owner = await registerOwner('Chatwoot Outbound Owner');
      await configureChatwootGym(owner, chatwoot.url);
      const { outbound } = await createApprovedOutbox(owner);
      await transitionOutboundMessage({
        outboundId: outbound._id,
        gymId: owner.gym._id,
        nextStatus: 'sent',
        providerMessageId: 'false_923001234567@c.us_message-92',
      });
      assert.equal(await ChatwootSyncJob.countDocuments({ outbound: outbound._id }), 1);

      const cycle = await processPendingChatwootSync();
      assert.equal(cycle.completed, 1);
      const job = await ChatwootSyncJob.findOne({ outbound: outbound._id });
      assert.equal(job.status, 'completed');
      assert.equal(job.chatwootConversationId, '62');
      assert.equal(job.chatwootMessageId, '92');

      const sentNote = calls.find(
        (call) => call.method === 'POST' && call.path.endsWith('/conversations/62/messages')
      );
      assert.equal(sentNote.body.private, true);
      assert.equal(sentNote.body.message_type, 'outgoing');
      assert.equal(sentNote.body.content, 'Approved renewal message for test');
      assert.equal(sentNote.body.source_id, 'false_923001234567@c.us_message-92');

      await processPendingChatwootSync();
      assert.equal(
        calls.filter((call) => call.method === 'POST' && call.path.endsWith('/conversations/62/messages')).length,
        1
      );
      assert.equal(await ChatwootConversation.countDocuments({ gym: owner.gym._id }), 1);
      assert.equal(await ChatwootMessage.countDocuments({ gym: owner.gym._id, private: true }), 1);
    } finally {
      restoreChatwoot();
      await chatwoot.close();
    }
  });

  test('Chatwoot webhooks verify signatures, deduplicate deliveries, and map messages only to their local tenant', async () => {
    const chatwoot = await startWahaMock(async (req, res, rawBody) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.method === 'GET') {
        res.end(JSON.stringify({ payload: [] }));
      } else if (req.method === 'POST' && req.url.endsWith('/contacts')) {
        res.end(
          JSON.stringify({
            payload: {
              id: 43,
              contact_inboxes: [{ inbox: { id: 77 }, source_id: 'contact-source-43' }],
            },
          })
        );
      } else {
        res.end(JSON.stringify({ id: 43 }));
      }
    });
    const restoreChatwoot = setChatwootConfig();

    try {
      const gymA = await registerOwner('Chatwoot Gym A');
      const gymB = await registerOwner('Chatwoot Gym B');
      const webhookSecret = await configureChatwootGym(gymA, chatwoot.url);
      const memberA = await createMember(gymA.token);
      const memberB = await createMember(gymB.token);
      const contactSync = await request(`/integrations/chatwoot/members/${memberA._id}/sync`, {
        method: 'POST',
        token: gymA.token,
      });
      assert.equal(contactSync.response.status, 200);

      const event = {
        event: 'message_created',
        id: 501,
        account: { id: 123 },
        inbox: { id: 77 },
        message_type: 0,
        content: 'Incoming customer question',
        source_id: 'waha-incoming-provider-id',
        created_at: Math.floor(Date.now() / 1000),
        conversation: {
          id: 601,
          inbox_id: 77,
          contact_id: 43,
          status: 'open',
          custom_attributes: {
            gymSmartGymId: gymB.gym._id.toString(),
            gymSmartMemberId: memberB._id,
          },
        },
      };
      const invalid = await request('/integrations/chatwoot/webhook', {
        method: 'POST',
        body: event,
        extraHeaders: signedChatwootHeaders(
          event,
          'invalid-chatwoot-delivery',
          undefined,
          { 'X-Chatwoot-Signature': `sha256=${'0'.repeat(64)}` },
          webhookSecret
        ),
      });
      assert.equal(invalid.response.status, 401);
      assert.equal(await ChatwootWebhookReceipt.countDocuments(), 0);

      const expiredTimestamp = String(Math.floor(Date.now() / 1000) - 600);
      const expired = await request('/integrations/chatwoot/webhook', {
        method: 'POST',
        body: event,
        extraHeaders: signedChatwootHeaders(
          event,
          'expired-chatwoot-delivery',
          expiredTimestamp,
          {},
          webhookSecret
        ),
      });
      assert.equal(expired.response.status, 401);

      const headers = signedChatwootHeaders(
        event,
        'chatwoot-delivery-501',
        undefined,
        {},
        webhookSecret
      );
      const received = await request('/integrations/chatwoot/webhook', {
        method: 'POST',
        body: event,
        extraHeaders: headers,
      });
      assert.equal(received.response.status, 200);
      assert.equal(received.data.ok, true);
      const stored = await ChatwootMessage.findOne({ externalId: 'waha-incoming-provider-id' });
      assert.equal(stored.gym.toString(), gymA.gym._id.toString());
      assert.equal(stored.member.toString(), memberA._id);

      const duplicate = await request('/integrations/chatwoot/webhook', {
        method: 'POST',
        body: event,
        extraHeaders: headers,
      });
      assert.equal(duplicate.response.status, 200);
      assert.equal(duplicate.data.duplicate, true);
      assert.equal(await ChatwootMessage.countDocuments({ gym: gymA.gym._id }), 1);
      assert.equal(await ChatwootMessage.countDocuments({ gym: gymB.gym._id }), 0);

      const crossGymRead = await request(
        `/integrations/chatwoot/members/${memberA._id}/messages`,
        { token: gymB.token }
      );
      assert.equal(crossGymRead.response.status, 404);
      const ownGymRead = await request(
        `/integrations/chatwoot/members/${memberB._id}/messages`,
        { token: gymB.token }
      );
      assert.equal(ownGymRead.response.status, 200);
      assert.equal(ownGymRead.data.total, 0);
    } finally {
      restoreChatwoot();
      await chatwoot.close();
    }
  });

  test('WAHA inbound messages are authenticated, tenant-mapped, deduplicated, and queued as incoming Chatwoot messages', async () => {
    const calls = [];
    const chatwoot = await startWahaMock(async (req, res, rawBody) => {
      const body = rawBody ? JSON.parse(rawBody) : null;
      calls.push({ method: req.method, path: req.url, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.method === 'GET' && req.url.includes('/contacts/search')) {
        res.end(JSON.stringify({ payload: [] }));
      } else if (req.method === 'POST' && req.url.endsWith('/contacts')) {
        res.end(
          JSON.stringify({
            payload: {
              id: 71,
              contact_inboxes: [{ inbox: { id: 77 }, source_id: 'incoming-contact-source' }],
            },
          })
        );
      } else if (req.method === 'GET' && req.url.endsWith('/contacts/71/conversations')) {
        res.end(JSON.stringify({ payload: [] }));
      } else if (req.method === 'POST' && req.url.endsWith('/conversations')) {
        res.end(JSON.stringify({ id: 72, status: 'open' }));
      } else if (req.method === 'GET' && req.url.endsWith('/conversations/72/messages')) {
        res.end(JSON.stringify({ payload: [] }));
      } else if (req.method === 'POST' && req.url.endsWith('/conversations/72/messages')) {
        res.end(JSON.stringify({ id: 73, source_id: body.source_id }));
      } else {
        res.end(JSON.stringify({ id: 71 }));
      }
    });
    const restoreChatwoot = setChatwootConfig();
    const restoreWaha = setWahaConfig({ url: 'http://127.0.0.1:0' });

    try {
      const gymA = await registerOwner('Inbound WAHA Gym A');
      const gymB = await registerOwner('Inbound WAHA Gym B');
      const memberA = await createMember(gymA.token, {
        phone: '0300 123 4567',
        fullName: 'Gym A WhatsApp Contact',
      });
      await createMember(gymB.token, {
        phone: '0300 123 4567',
        fullName: 'Gym B WhatsApp Contact',
      });
      await configureChatwootGym(gymA, chatwoot.url);

      const event = {
        event: 'message',
        session: `gymsmart-${gymA.gym._id.toString()}`,
        payload: {
          from: '923001234567@c.us',
          fromMe: false,
          id: { _serialized: 'false_923001234567@c.us_inbound-1' },
          body: 'Can I renew next week?',
          timestamp: Math.floor(Date.now() / 1000),
        },
      };
      const unauthorized = await request('/integrations/waha/webhook', {
        method: 'POST',
        body: event,
        extraHeaders: { 'X-WAHA-Webhook-Secret': 'invalid' },
      });
      assert.equal(unauthorized.response.status, 401);
      assert.equal(await ChatwootInboundSyncJob.countDocuments(), 0);

      const headers = { 'X-WAHA-Webhook-Secret': process.env.WAHA_WEBHOOK_SECRET };
      const received = await request('/integrations/waha/webhook', {
        method: 'POST',
        body: event,
        extraHeaders: headers,
      });
      assert.equal(received.response.status, 200, JSON.stringify(received.data));
      assert.equal(received.data.queued, true);
      assert.equal(calls.length, 0);

      const message = await ChatwootMessage.findOne({
        gym: gymA.gym._id,
        providerMessageId: 'false_923001234567@c.us_inbound-1',
      });
      assert.equal(message.member.toString(), memberA._id);
      assert.equal(message.direction, 'incoming');
      assert.equal(message.private, false);
      assert.equal(message.syncStatus, 'pending');

      const duplicate = await request('/integrations/waha/webhook', {
        method: 'POST',
        body: event,
        extraHeaders: headers,
      });
      assert.equal(duplicate.response.status, 200);
      assert.equal(duplicate.data.duplicate, true);
      assert.equal(await ChatwootInboundSyncJob.countDocuments(), 1);
      assert.equal(await ChatwootMessage.countDocuments({ gym: gymB.gym._id }), 0);

      const cycle = await processPendingChatwootSync();
      assert.equal(cycle.completed, 1);
      const job = await ChatwootInboundSyncJob.findOne({ gym: gymA.gym._id });
      assert.equal(job.status, 'completed');
      assert.equal(job.chatwootConversationId, '72');
      assert.equal(job.chatwootMessageId, '73');
      const forwarded = calls.find(
        (call) => call.method === 'POST' && call.path.endsWith('/conversations/72/messages')
      );
      assert.equal(forwarded.body.message_type, 'incoming');
      assert.equal(forwarded.body.private, false);
      assert.equal(forwarded.body.content, 'Can I renew next week?');

      const gymBRead = await request(
        `/integrations/chatwoot/members/${memberA._id}/messages`,
        { token: gymB.token }
      );
      assert.equal(gymBRead.response.status, 404);
    } finally {
      restoreChatwoot();
      restoreWaha();
      await chatwoot.close();
    }
  });

  test('Chatwoot transient failures are retried with bounded backoff', async () => {
    let searchCalls = 0;
    const chatwoot = await startWahaMock(async (req, res, rawBody) => {
      const body = rawBody ? JSON.parse(rawBody) : null;
      if (req.method === 'GET' && req.url.includes('/contacts/search') && searchCalls++ === 0) {
        res.writeHead(503);
        res.end();
        return;
      }

      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.method === 'GET' && req.url.includes('/contacts/search')) {
        res.end(JSON.stringify({ payload: [] }));
      } else if (req.method === 'POST' && req.url.endsWith('/contacts')) {
        res.end(
          JSON.stringify({
            payload: {
              id: 45,
              contact_inboxes: [{ inbox: { id: 77 }, source_id: 'contact-source-45' }],
            },
          })
        );
      } else if (req.method === 'GET' && req.url.endsWith('/contacts/45/conversations')) {
        res.end(JSON.stringify({ payload: [] }));
      } else if (req.method === 'POST' && req.url.endsWith('/conversations')) {
        res.end(JSON.stringify({ id: 65, status: 'open' }));
      } else if (req.method === 'GET' && req.url.endsWith('/conversations/65/messages')) {
        res.end(JSON.stringify({ payload: [] }));
      } else if (req.method === 'POST' && req.url.endsWith('/conversations/65/messages')) {
        res.end(JSON.stringify({ id: 95, source_id: body.source_id }));
      } else {
        res.end(JSON.stringify({ id: 45 }));
      }
    });
    const restoreChatwoot = setChatwootConfig();

    try {
      const owner = await registerOwner('Chatwoot Retry Owner');
      await configureChatwootGym(owner, chatwoot.url);
      const { outbound } = await createApprovedOutbox(owner);
      await transitionOutboundMessage({
        outboundId: outbound._id,
        gymId: owner.gym._id,
        nextStatus: 'sent',
        providerMessageId: 'waha-provider-message-95',
      });

      const firstCycle = await processPendingChatwootSync();
      assert.equal(firstCycle.completed, 0);
      let job = await ChatwootSyncJob.findOne({ outbound: outbound._id });
      assert.equal(job.status, 'failed');
      assert.equal(job.lastError, 'chatwoot_http_503');
      assert.ok(job.nextAttemptAt > new Date());

      await ChatwootSyncJob.updateOne(
        { _id: job._id },
        { $set: { nextAttemptAt: new Date(0) } }
      );
      await ChatwootContact.updateOne(
        { gym: owner.gym._id, member: outbound.member },
        { $set: { nextAttemptAt: new Date(0) } }
      );
      const secondCycle = await processPendingChatwootSync();
      assert.equal(secondCycle.completed, 1);
      job = await ChatwootSyncJob.findOne({ outbound: outbound._id });
      assert.equal(job.status, 'completed');
      assert.equal(searchCalls, 2);
    } finally {
      restoreChatwoot();
      await chatwoot.close();
    }
  });

  test('Chatwoot contact and conversation APIs enforce existing staff member permissions', async () => {
    let requests = 0;
    const chatwoot = await startWahaMock(async (req, res) => {
      requests += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.method === 'GET') res.end(JSON.stringify({ payload: [] }));
      else {
        res.end(
          JSON.stringify({
            payload: {
              id: 44,
              contact_inboxes: [{ inbox: { id: 77 }, source_id: 'contact-source-44' }],
            },
          })
        );
      }
    });
    const restoreChatwoot = setChatwootConfig();

    try {
      const owner = await registerOwner('Chatwoot Staff Owner');
      await configureChatwootGym(owner, chatwoot.url);
      const member = await createMember(owner.token);
      const restrictedStaff = await createStaff(owner, { members: false });
      const deniedSync = await request(`/integrations/chatwoot/members/${member._id}/sync`, {
        method: 'POST',
        token: restrictedStaff.token,
      });
      assert.equal(deniedSync.response.status, 403);
      const deniedMessages = await request(
        `/integrations/chatwoot/members/${member._id}/messages`,
        { token: restrictedStaff.token }
      );
      assert.equal(deniedMessages.response.status, 403);
      assert.equal(requests, 0);

      const permittedStaff = await createStaff(owner, { members: true });
      const allowedSync = await request(`/integrations/chatwoot/members/${member._id}/sync`, {
        method: 'POST',
        token: permittedStaff.token,
      });
      assert.equal(allowedSync.response.status, 200);
      assert.equal(allowedSync.data.status, 'synced');
      assert.ok(requests > 0);
    } finally {
      restoreChatwoot();
      await chatwoot.close();
    }
  });

test('Chatwoot contact sync saves the contact without its phone when Chatwoot rejects the number, and manual sync re-queues failed WhatsApp replies', async () => {
  const calls = [];
  const chatwoot = await startWahaMock(async (req, res, rawBody) => {
    const body = rawBody ? JSON.parse(rawBody) : null;
    calls.push({ method: req.method, path: req.url, body });
    const reply = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (req.method === 'GET') return reply(200, { payload: [] });
    // Chatwoot rejects the number because a stale contact already holds it.
    if (body?.phone_number) return reply(422, { message: 'Phone number has already been taken' });
    if (req.method === 'POST' && req.url.endsWith('/contacts')) {
      return reply(200, {
        payload: { id: 51, identifier: body?.identifier, contact_inboxes: [{ inbox: { id: 77 }, source_id: 'contact-source-51' }] },
      });
    }
    return reply(200, { id: 51 });
  });
  const restoreChatwoot = setChatwootConfig();

  try {
    const owner = await registerOwner('Chatwoot Phone Conflict Owner');
    await configureChatwootGym(owner, chatwoot.url);
    const member = await createMember(owner.token, { fullName: 'Conflict Member', phone: '0300-4445566' });

    const synced = await request(`/integrations/chatwoot/members/${member._id}/sync`, { method: 'POST', token: owner.token });
    assert.equal(synced.response.status, 200);
    assert.equal(synced.data.status, 'synced');
    assert.equal(synced.data.contactId, '51');
    const creates = calls.filter((call) => call.method === 'POST' && call.path.endsWith('/contacts'));
    assert.equal(creates.length, 2);
    assert.equal(creates[0].body.phone_number, '+923004445566');
    assert.equal('phone_number' in creates[1].body, false, 'retried without the rejected phone');
    assert.equal(synced.data.requeuedReplies, 0);

    // A reply whose Chatwoot sync failed permanently is re-queued by the next manual sync.
    const message = await ChatwootMessage.create({
      gym: owner.gym._id,
      member: member._id,
      accountId: `pending:${owner.gym._id}`,
      conversationId: `pending:${owner.gym._id}:reply-1`,
      externalId: `waha:${owner.gym._id}:reply-1`,
      providerMessageId: 'reply-1',
      direction: 'incoming',
      private: false,
      content: 'Member reply that failed to sync',
      syncStatus: 'failed',
      lastError: 'chatwoot_http_422',
    });
    await ChatwootInboundSyncJob.create({
      gym: owner.gym._id,
      member: member._id,
      message: message._id,
      providerMessageId: 'reply-1',
      status: 'failed',
      attemptCount: 1,
      nextAttemptAt: null,
      lastError: 'chatwoot_http_422',
    });
    const otherOwner = await registerOwner('Chatwoot Other Gym Owner');
    const otherMember = await createMember(otherOwner.token, { fullName: 'Other Gym Member' });
    const otherMessage = await ChatwootMessage.create({
      gym: otherOwner.gym._id,
      member: otherMember._id,
      accountId: `pending:${otherOwner.gym._id}`,
      conversationId: `pending:${otherOwner.gym._id}:reply-2`,
      externalId: `waha:${otherOwner.gym._id}:reply-2`,
      providerMessageId: 'reply-2',
      direction: 'incoming',
      private: false,
      content: 'Other gym reply',
      syncStatus: 'failed',
    });
    await ChatwootInboundSyncJob.create({
      gym: otherOwner.gym._id,
      member: otherMember._id,
      message: otherMessage._id,
      providerMessageId: 'reply-2',
      status: 'failed',
      attemptCount: 1,
      nextAttemptAt: null,
    });

    const resynced = await request(`/integrations/chatwoot/members/${member._id}/sync`, { method: 'POST', token: owner.token });
    assert.equal(resynced.response.status, 200);
    assert.equal(resynced.data.requeuedReplies, 1);
    const job = await ChatwootInboundSyncJob.findOne({ message: message._id });
    assert.equal(job.status, 'queued');
    assert.equal(job.attemptCount, 0);
    assert.ok(job.nextAttemptAt <= new Date());
    assert.equal((await ChatwootMessage.findById(message._id)).syncStatus, 'pending');
    assert.equal((await ChatwootInboundSyncJob.findOne({ message: otherMessage._id })).status, 'failed', 'other gyms untouched');
  } finally {
    restoreChatwoot();
    await chatwoot.close();
  }
});

test('renewing a member records "renewed" as the outcome of their open renewal reminders', async () => {
  const owner = await registerOwner('Outcome Gym Owner');
  const plan = await createPlan(owner.token);
  const member = await createMember(owner.token, { fullName: 'Renewing Member' });
  const other = await createMember(owner.token, { fullName: 'Other Member' });
  const reminder = (memberId, fields) =>
    FollowUp.create({ gym: owner.gym._id, member: memberId, generatedMessage: 'Please renew', ...fields });
  const [delivered, draft, rejected, declined, otherMember] = await Promise.all([
    reminder(member._id, { status: 'delivered' }),
    reminder(member._id, { status: 'draft' }),
    reminder(member._id, { status: 'rejected' }),
    reminder(member._id, { status: 'sent', outcome: 'declined' }),
    reminder(other._id, { status: 'delivered' }),
  ]);

  // A backdated membership that is already over is not a renewal.
  const backdated = await request(`/members/${member._id}/renew`, {
    method: 'POST',
    token: owner.token,
    body: { planId: plan._id, startDate: '2020-01-01', amountPaid: 0, method: 'cash' },
  });
  assert.equal(backdated.response.status, 200);
  assert.equal((await FollowUp.findById(delivered._id)).outcome, 'pending');

  // A paid renewal is a renewal (an unpaid one stays pending payment and is not counted).
  const renewed = await request(`/members/${member._id}/renew`, {
    method: 'POST',
    token: owner.token,
    body: { planId: plan._id, amountPaid: plan.pricePkr, method: 'cash' },
  });
  assert.equal(renewed.response.status, 200);
  assert.equal((await FollowUp.findById(delivered._id)).outcome, 'renewed');
  assert.equal((await FollowUp.findById(draft._id)).outcome, 'renewed');
  assert.equal((await FollowUp.findById(rejected._id)).outcome, 'pending', 'rejected drafts untouched');
  assert.equal((await FollowUp.findById(declined._id)).outcome, 'declined', 'existing outcomes kept');
  assert.equal((await FollowUp.findById(otherMember._id)).outcome, 'pending', 'other members untouched');
});

test('staff replies typed in Chatwoot are sent to the member on WhatsApp exactly once; notes, bots and GymSmart echoes are not', async () => {
  const chatwootCalls = [];
  const chatwoot = await startWahaMock(async (req, res, rawBody) => {
    const body = rawBody ? JSON.parse(rawBody) : null;
    chatwootCalls.push({ method: req.method, path: req.url, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.method === 'GET') return res.end(JSON.stringify({ payload: [] }));
    if (req.method === 'POST' && req.url.endsWith('/contacts')) {
      return res.end(JSON.stringify({ payload: { id: 43, contact_inboxes: [{ inbox: { id: 77 }, source_id: 'src-43' }] } }));
    }
    return res.end(JSON.stringify({ id: 990 }));
  });
  const sends = [];
  const waha = await startWahaMock(async (req, res, rawBody) => {
    const body = JSON.parse(rawBody);
    sends.push(body);
    if (body.text.includes('FAIL')) {
      res.writeHead(500, { 'content-type': 'application/json' });
      return res.end('{}');
    }
    res.writeHead(201, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ id: { _serialized: `true_923007778899@c.us_${sends.length}` } }));
  });
  const restoreChatwoot = setChatwootConfig();
  const restoreWaha = setWahaConfig({ url: waha.url });
  const previousBinding = process.env.WAHA_SESSION_GYM_ID;
  delete process.env.WAHA_SESSION_GYM_ID;

  try {
    const owner = await registerOwner('Staff Reply Gym');
    const secret = await configureChatwootGym(owner, chatwoot.url);
    const member = await createMember(owner.token, { phone: '0300-7778899', fullName: 'Reply Member' });
    const sync = await request(`/integrations/chatwoot/members/${member._id}/sync`, { method: 'POST', token: owner.token });
    assert.equal(sync.response.status, 200);

    let delivery = 0;
    const post = (fields) => {
      const event = {
        event: 'message_created',
        account: { id: 123 },
        inbox: { id: 77 },
        message_type: 1,
        private: false,
        sender: { id: 5, type: 'user', name: 'Front desk' },
        created_at: Math.floor(Date.now() / 1000),
        conversation: { id: 701, inbox_id: 77, contact_id: 43, status: 'open' },
        ...fields,
      };
      delivery += 1;
      return request('/integrations/chatwoot/webhook', {
        method: 'POST',
        body: event,
        extraHeaders: signedChatwootHeaders(event, `staff-reply-${delivery}`, undefined, {}, secret),
      });
    };

    const reply = await post({ id: 801, content: 'Yes, we are open until 10 PM today.' });
    assert.equal(reply.response.status, 200, JSON.stringify(reply.data));
    assert.equal(reply.data.whatsapp, 'sent');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].chatId, '923007778899@c.us');
    assert.equal(sends[0].session, `gymsmart-${owner.gym._id}`);
    assert.equal(sends[0].text, 'Yes, we are open until 10 PM today.');
    const stored = await ChatwootMessage.findOne({ gym: owner.gym._id, chatwootMessageId: '801' });
    assert.equal(stored.whatsappStatus, 'sent');
    assert.equal(stored.providerMessageId, 'true_923007778899@c.us_1');

    // Chatwoot delivering the same message again (new delivery ID) never sends twice.
    const again = await post({ id: 801, content: 'Yes, we are open until 10 PM today.' });
    assert.equal(again.data.whatsapp, 'duplicate');

    // Private notes, bot messages, incoming messages and GymSmart's own posts are never sent.
    await post({ id: 802, private: true, content: 'Internal note for staff' });
    await post({ id: 803, sender: { id: 9, type: 'agent_bot' }, content: 'Bot text' });
    await post({ id: 804, message_type: 0, sender: { id: 43, type: 'contact' }, content: 'Member text' });
    await post({
      id: 805,
      source_id: `gymsmart-ai:${owner.gym._id}:abc`,
      content_attributes: { gymsmart_ai: true },
      content: 'AI reply echoed back by Chatwoot',
    });
    assert.equal(sends.length, 1);

    // A failed send is recorded, staff get a private note, and it is not retried automatically.
    const failed = await post({ id: 806, content: 'Please FAIL this one' });
    assert.equal(failed.data.whatsapp, 'failed');
    assert.equal(sends.length, 2);
    const note = chatwootCalls.find(
      (c) => c.method === 'POST' && c.path.endsWith('/conversations/701/messages') && c.body?.private === true
    );
    assert.match(note.body.content, /Not delivered to WhatsApp \(waha_http_500\)/);
    assert.equal((await ChatwootMessage.findOne({ gym: owner.gym._id, chatwootMessageId: '806' })).whatsappStatus, 'failed');
  } finally {
    if (previousBinding === undefined) delete process.env.WAHA_SESSION_GYM_ID;
    else process.env.WAHA_SESSION_GYM_ID = previousBinding;
    restoreWaha();
    restoreChatwoot();
    await waha.close();
    await chatwoot.close();
  }
});

test('AI auto-reply combines quick messages; the Chatwoot assignee (AI agent, person, or none) decides who answers', async () => {
  const { setGeminiModelFactory } = await import('../src/services/gemini.js');
  const { processPendingAutoReplies } = await import('../src/services/chatwoot.js');
  const prompts = [];
  let aiResponse = { reply: 'We open at 6 AM and close at 10 PM. See you soon!', handoff: false };
  let aiFails = false;
  const conversationStatus = { 72: 'open' };
  const conversationAssignee = {};
  let nextConversationId = 71;
  setGeminiModelFactory(() => ({
    generateContent: async (prompt) => {
      prompts.push(String(prompt));
      if (aiFails) throw Object.assign(new Error('quota exceeded'), { status: 429 });
      return { response: { text: () => JSON.stringify(aiResponse) } };
    },
  }));
  const chatwootCalls = [];
  let nextMessageId = 900;
  const chatwoot = await startWahaMock(async (req, res, rawBody) => {
    const body = rawBody ? JSON.parse(rawBody) : null;
    chatwootCalls.push({ method: req.method, path: req.url, body, token: req.headers.api_access_token || req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json' });
    const single = req.url.match(/\/conversations\/(\d+)$/);
    if (req.method === 'GET' && single) {
      const assignee = conversationAssignee[single[1]];
      return res.end(JSON.stringify({ id: Number(single[1]), status: conversationStatus[single[1]] || 'open', meta: assignee ? { assignee: { id: assignee } } : {} }));
    }
    if (req.method === 'GET' && req.url === '/api/v1/profile') return res.end(JSON.stringify({ id: 3, name: 'GymSmart AI' }));
    if (req.method === 'GET') return res.end(JSON.stringify({ payload: [] }));
    if (req.method === 'POST' && req.url.endsWith('/contacts')) {
      return res.end(JSON.stringify({ payload: { id: 71, contact_inboxes: [{ inbox: { id: 77 }, source_id: 'src-71' }] } }));
    }
    if (req.method === 'POST' && req.url.endsWith('/conversations')) {
      nextConversationId += 1;
      conversationStatus[nextConversationId] = 'open';
      return res.end(JSON.stringify({ id: nextConversationId, status: 'open' }));
    }
    if (req.method === 'POST' && /\/conversations\/\d+\/messages$/.test(req.url)) {
      nextMessageId += 1;
      return res.end(JSON.stringify({ id: nextMessageId, source_id: body?.source_id }));
    }
    return res.end(JSON.stringify({ id: 71 }));
  });
  const sends = [];
  const waha = await startWahaMock(async (req, res, rawBody) => {
    sends.push(JSON.parse(rawBody));
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: { _serialized: `true_923001234567@c.us_ai-${sends.length}` } }));
  });
  const restoreChatwoot = setChatwootConfig();
  const restoreWaha = setWahaConfig({ url: waha.url });
  const previousBinding = process.env.WAHA_SESSION_GYM_ID;
  delete process.env.WAHA_SESSION_GYM_ID;
  // Runs the auto-reply step as if the member had been quiet for 21 seconds.
  const afterQuiet = () => processPendingAutoReplies({ now: new Date(Date.now() + 21_000) });

  try {
    const owner = await registerOwner('Auto Reply Gym');
    const webhookSecret = await configureChatwootGym(owner, chatwoot.url);
    const aiToken = 'gymsmart-ai-agent-token-long-enough';
    const setAiToken = await request('/settings/integrations/chatwoot', {
      method: 'PATCH',
      token: owner.token,
      body: { baseUrl: chatwoot.url, accountId: '123', inboxId: '77', aiApiToken: aiToken },
    });
    assert.equal(setAiToken.response.status, 200, JSON.stringify(setAiToken.data));
    assert.equal(setAiToken.data.aiApiTokenConfigured, true);
    assert.equal(JSON.stringify(setAiToken.data).includes(aiToken), false);
    await createPlan(owner.token, { name: 'Monthly Gold', pricePkr: 4500, durationDays: 30 });
    const member = await createMember(owner.token, { phone: '0300 123 4567', fullName: 'Ali Raza' });
    await createMember(owner.token, { phone: '0300 765 4321', fullName: 'Secret Othermember' });
    const headers = { 'X-WAHA-Webhook-Secret': process.env.WAHA_WEBHOOK_SECRET };
    let seq = 0;
    const inbound = async (body, { ageSeconds = 0 } = {}) => {
      seq += 1;
      const id = `false_923001234567@c.us_auto-${seq}`;
      const received = await request('/integrations/waha/webhook', {
        method: 'POST',
        extraHeaders: headers,
        body: {
          event: 'message',
          session: `gymsmart-${owner.gym._id}`,
          payload: { from: '923001234567@c.us', fromMe: false, id: { _serialized: id }, body, timestamp: Math.floor(Date.now() / 1000) - ageSeconds },
        },
      });
      assert.equal(received.data.queued, true, JSON.stringify(received.data));
      await processPendingChatwootSync();
      return id;
    };
    const status = async (id) =>
      (await ChatwootMessage.findOne({ gym: owner.gym._id, providerMessageId: id, direction: 'incoming' })).autoReplyStatus;

    // Off by default: nothing is sent.
    const offId = await inbound('Hello?');
    await afterQuiet();
    assert.equal(sends.length, 0);
    assert.equal(await status(offId), '', 'left untouched while the feature is off');
    await ChatwootMessage.updateOne({ providerMessageId: offId }, { $set: { autoReplyStatus: 'skipped' } });

    const enable = await request('/settings/gym', { method: 'PATCH', token: owner.token, body: { whatsappAutoReply: true } });
    assert.equal(enable.response.status, 200);
    assert.equal(enable.data.whatsappAutoReply, true);

    // Two quick messages: nothing during the quiet period, then ONE combined reply.
    const hi = await inbound('Hi');
    const question = await inbound('What time do you open?');
    assert.equal(sends.length, 0, 'the worker cycle waits while the member may still be typing');
    await afterQuiet();
    assert.equal(sends.length, 1);
    assert.equal(sends[0].chatId, '923001234567@c.us');
    assert.equal(sends[0].text, aiResponse.reply);
    assert.equal(await status(hi), 'sent');
    assert.equal(await status(question), 'sent');
    const prompt = prompts.at(-1);
    assert.match(prompt, /answer them together in one reply/);
    assert.match(prompt, /Hi\nWhat time do you open\?/);
    assert.match(prompt, /Monthly Gold: PKR 4500 for 30 days/);
    assert.match(prompt, /First name: Ali/);
    assert.doesNotMatch(prompt, /Secret|Othermember|0300 765 4321/, 'other members never reach the AI');
    const posted = chatwootCalls.filter((c) => c.method === 'POST' && c.path.endsWith('/conversations/72/messages') && c.body?.message_type === 'outgoing' && !c.body.private);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].body.content_attributes.gymsmart_ai, true);
    assert.match(posted[0].token, /gymsmart-ai-agent-token/, 'AI replies are posted as the AI agent');
    const memberSync = chatwootCalls.find((c) => c.method === 'POST' && c.path.endsWith('/conversations'));
    assert.doesNotMatch(memberSync.token, /gymsmart-ai-agent-token/, 'everything else uses the main token');
    assert.match(posted[0].body.source_id, /^gymsmart-ai:/);
    const aiRecord = await ChatwootMessage.findOne({ gym: owner.gym._id, aiGenerated: true });
    assert.equal(aiRecord.whatsappStatus, 'sent');
    assert.equal(aiRecord.syncStatus, 'synced');
    await afterQuiet();
    assert.equal(sends.length, 1, 'already answered messages are never answered again');

    // Handoff: the member still gets a holding reply and staff get a private note.
    aiResponse = { reply: 'A staff member will reply to you shortly.', handoff: true, reason: 'member asked for a refund' };
    const refund = await inbound('I want a refund');
    await afterQuiet();
    assert.equal(await status(refund), 'sent');
    assert.equal(sends.length, 2);
    const handoffNote = chatwootCalls.find((c) => c.body?.private === true && /handed this conversation to staff/.test(c.body.content));
    assert.match(handoffNote.body.content, /member asked for a refund/);
    assert.match(handoffNote.token, /gymsmart-ai-agent-token/);

    // Stale messages (e.g. replayed after an outage) are never answered.
    const stale = await inbound('Are you open?', { ageSeconds: 3600 });
    await afterQuiet();
    assert.equal(await status(stale), 'skipped');
    assert.equal(sends.length, 2);

    // A Gemini failure sends nothing and never breaks the member's message sync.
    aiFails = true;
    const aiDown = await inbound('Is the pool open?');
    await afterQuiet();
    assert.equal((await ChatwootMessage.findOne({ providerMessageId: aiDown })).syncStatus, 'synced');
    assert.equal(await status(aiDown), 'failed');
    assert.equal(sends.length, 2);
    aiFails = false;

    // Staff reply manually (forwarded to WhatsApp): the AI stays silent in this conversation, with no time limit.
    await ChatwootMessage.create({
      gym: owner.gym._id,
      member: member._id,
      accountId: '123',
      conversationId: '72',
      externalId: 'chatwoot:staff-1',
      direction: 'outgoing',
      private: false,
      content: 'Hi Ali, this is the front desk.',
      whatsappStatus: 'sent',
      sentAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
    });
    const afterStaff = await inbound('Thanks!');
    await afterQuiet();
    assert.equal(await status(afterStaff), 'skipped');
    assert.equal(sends.length, 2);

    // Assigning the conversation to the AI agent hands it back, even after a manual staff reply.
    conversationAssignee[72] = 3;
    aiResponse = { reply: 'Our evening batch starts at 6 PM.', handoff: false };
    const backToAi = await inbound('When is the evening batch?');
    await afterQuiet();
    assert.equal(await status(backToAi), 'sent');
    assert.equal(sends.length, 3);

    // Assigned to a person: the AI stays silent.
    conversationAssignee[72] = 2;
    const toPerson = await inbound('Hello?');
    await afterQuiet();
    assert.equal(await status(toPerson), 'skipped');
    assert.equal(sends.length, 3);

    // A person replying while the AI is assigned takes the conversation over (reassigned to them).
    conversationAssignee[72] = 3;
    const staffEvent = {
      event: 'message_created',
      id: 7001,
      account: { id: 123 },
      inbox: { id: 77 },
      message_type: 1,
      private: false,
      content: 'Front desk here, I will help you.',
      sender: { id: 2, type: 'user', name: 'Front desk' },
      created_at: Math.floor(Date.now() / 1000),
      conversation: { id: 72, inbox_id: 77, contact_id: 71, status: 'open', meta: { assignee: { id: 3 } } },
    };
    const staffHook = await request('/integrations/chatwoot/webhook', {
      method: 'POST',
      body: staffEvent,
      extraHeaders: signedChatwootHeaders(staffEvent, 'takeover-1', undefined, {}, webhookSecret),
    });
    assert.equal(staffHook.data.whatsapp, 'sent', JSON.stringify(staffHook.data));
    assert.equal(sends.length, 4);
    const reassign = chatwootCalls.find((c) => c.method === 'POST' && c.path.endsWith('/conversations/72/assignments'));
    assert.equal(reassign.body.assignee_id, 2);
    conversationAssignee[72] = 2;

    // Staff resolve the conversation in Chatwoot: the next message opens a new conversation the AI answers.
    conversationStatus[72] = 'resolved';
    aiResponse = { reply: 'Yes, the gym is open on Sunday from 10 AM.', handoff: false };
    const afterResolve = await inbound('Are you open on Sunday?');
    await afterQuiet();
    assert.equal(await status(afterResolve), 'sent');
    assert.equal(sends.length, 5);
    const newConversation = (await ChatwootMessage.findOne({ providerMessageId: afterResolve })).conversationId;
    assert.notEqual(newConversation, '72');
    assert.ok(await ChatwootMessage.exists({ aiGenerated: true, conversationId: newConversation }));

    // Turning it off stops replies.
    await request('/settings/gym', { method: 'PATCH', token: owner.token, body: { whatsappAutoReply: false } });
    await inbound('One more question');
    await afterQuiet();
    assert.equal(sends.length, 5);
  } finally {
    setGeminiModelFactory(null);
    if (previousBinding === undefined) delete process.env.WAHA_SESSION_GYM_ID;
    else process.env.WAHA_SESSION_GYM_ID = previousBinding;
    restoreWaha();
    restoreChatwoot();
    await waha.close();
    await chatwoot.close();
  }
});

// ---- Deployment: a hosted copy (BACKGROUND_WORKERS=false) next to the gym's local server ----

test('worker plan: local default runs every worker; hosted mode runs only the daily routine', async () => {
  const { startBackgroundWorkers } = await import('../src/workers.js');
  const { backgroundWorkersEnabled, dnsServersFromEnv, productionConfigProblems } = await import('../src/config/env.js');
  const run = (env) => {
    const called = [];
    const starters = Object.fromEntries(['dailyJobs', 'n8nDelivery', 'chatwootSync', 'renewalRecovery', 'customerMessages', 'emailReplies', 'automations'].map((n) => [n, () => called.push(n)]));
    const names = startBackgroundWorkers({ env, starters });
    assert.deepEqual(names, called);
    return called;
  };
  // Unset (every existing local .env) behaves exactly as before.
  assert.deepEqual(run({}), ['dailyJobs', 'n8nDelivery', 'chatwootSync', 'renewalRecovery', 'customerMessages', 'emailReplies', 'automations']);
  for (const on of ['true', 'TRUE', '1', 'on', 'yes', ' true ']) assert.equal(run({ BACKGROUND_WORKERS: on }).length, 7, on);
  for (const off of ['false', 'False', '0', 'off', 'no']) assert.deepEqual(run({ BACKGROUND_WORKERS: off }), ['dailyJobs'], off);
  // A typo never turns messaging on by accident, and production refuses to start on it.
  assert.deepEqual(run({ BACKGROUND_WORKERS: 'flase' }), ['dailyJobs']);
  assert.equal(backgroundWorkersEnabled({ BACKGROUND_WORKERS: 'flase' }), false);
  const base = { JWT_SECRET: 'x'.repeat(40), MONGODB_URI: 'mongodb://db', CLIENT_ORIGIN: 'https://app.example' };
  assert.deepEqual(productionConfigProblems({ ...base, BACKGROUND_WORKERS: 'false' }), []);
  assert.deepEqual(productionConfigProblems(base), []);
  assert.deepEqual(productionConfigProblems({ ...base, BACKGROUND_WORKERS: 'flase' }), ['BACKGROUND_WORKERS must be true or false']);

  // DNS: unset keeps the previous Google DNS behaviour; "system" leaves the host resolver alone.
  assert.deepEqual(dnsServersFromEnv({}), ['8.8.8.8', '8.8.4.4']);
  assert.equal(dnsServersFromEnv({ DNS_SERVERS: 'system' }), null);
  assert.equal(dnsServersFromEnv({ DNS_SERVERS: 'SYSTEM' }), null);
  assert.deepEqual(dnsServersFromEnv({ DNS_SERVERS: '1.1.1.1, 9.9.9.9' }), ['1.1.1.1', '9.9.9.9']);
});

test('hosted mode stores approvals without sending; the local server then delivers each exactly once', async () => {
  let requests = 0;
  const webhook = createServer(async (req, res) => {
    for await (const _chunk of req);
    requests += 1;
    res.statusCode = 204;
    res.end();
  });
  webhook.listen(0, '127.0.0.1');
  await once(webhook, 'listening');
  const restore = setN8nConfig({ url: `http://127.0.0.1:${webhook.address().port}/renewals` });
  const previous = process.env.BACKGROUND_WORKERS;
  try {
    // --- Hosted copy ---
    process.env.BACKGROUND_WORKERS = 'false';
    const owner = await registerOwner();
    const health = await request('/health');
    assert.equal(health.data.messaging, 'handled-locally');
    const draft = await createDraft(owner);
    const approval = await request(`/renewals/follow-ups/${draft._id}/approve`, { method: 'POST', token: owner.token, body: {} });
    assert.equal(approval.response.status, 200, JSON.stringify(approval.data));
    const outboxId = approval.data.outbound._id;
    let outbox = await OutboundMessage.findById(outboxId);
    assert.equal(outbox.status, 'queued');
    assert.equal(requests, 0, 'the hosted copy never contacts n8n');

    const dashboard = await request('/renewals', { token: owner.token });
    assert.equal(dashboard.data.messagingOnThisServer, false);

    const member = await createMember(owner.token);
    const sync = await request(`/integrations/chatwoot/members/${member._id}/sync`, { method: 'POST', token: owner.token });
    assert.equal(sync.response.status, 503);
    assert.match(sync.data.message, /gym's own server/);

    // --- Local server comes back: two delivery cycles race, one dispatch happens ---
    process.env.BACKGROUND_WORKERS = 'true';
    assert.equal((await request('/health')).data.messaging, 'local');
    assert.equal((await request('/renewals', { token: owner.token })).data.messagingOnThisServer, true);
    const results = await Promise.all([deliverPendingN8nEvents(), deliverPendingN8nEvents()]);
    assert.equal(results.reduce((sum, r) => sum + r.acknowledged, 0), 1, JSON.stringify(results));
    assert.equal(requests, 1, 'delivered exactly once');
    outbox = await OutboundMessage.findById(outboxId);
    assert.equal(outbox.n8nDispatchStatus, 'acknowledged');
    assert.equal(await deliverPendingN8nEvents().then((r) => r.attempted), 0, 'nothing left to send');
  } finally {
    if (previous === undefined) delete process.env.BACKGROUND_WORKERS;
    else process.env.BACKGROUND_WORKERS = previous;
    restore();
    webhook.close();
    await once(webhook, 'close');
  }
});

test('daily routine is safe when the local and hosted servers run it at the same moment', async () => {
  const { runDailyJobs } = await import('../src/services/dailyJobs.js');
  const owner = await registerOwner();
  const plan = await createPlan(owner.token);
  // A member expiring in two days gets one reminder draft, however many servers run the routine.
  await request('/members', {
    method: 'POST',
    token: owner.token,
    body: { fullName: 'Twin Run', phone: '0300-7778881', planId: plan._id, membershipStartDate: gymDateKey(addGymDays(new Date(), -28)), amountPaid: plan.pricePkr, method: 'cash' },
  });
  await Gym.updateOne({ _id: owner.user.gym?._id || owner.user.gym }, { $set: { lastDailyRunKey: '' } });
  const [a, b] = await Promise.all([runDailyJobs(), runDailyJobs()]);
  assert.equal(a.gyms + b.gyms, (await Gym.countDocuments()), 'each gym ran once in total');
  const gymId = owner.user.gym?._id || owner.user.gym;
  const drafts = await FollowUp.countDocuments({ gym: gymId });
  const again = await runDailyJobs();
  assert.equal(again.gyms, 0, 'already done today');
  assert.equal(await FollowUp.countDocuments({ gym: gymId }), drafts, 'no duplicate drafts');
});
