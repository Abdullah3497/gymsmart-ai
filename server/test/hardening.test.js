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
const TEST_DB_NAME = 'gymsmart_hardening_test';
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
  delete process.env.GEMINI_TIMEOUT_MS;
});

after(async () => {
  if (server) {
    server.close();
    await once(server, 'close');
  }
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

async function request(path, { method = 'GET', token, body, rawBody } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined || rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const data = await response.json();
  return { response, data };
}

async function registerOwner() {
  const suffix = randomUUID().slice(0, 8);
  const { response, data } = await request('/auth/register', {
    method: 'POST',
    body: {
      gymName: `Hardening Gym ${suffix}`,
      ownerName: 'Owner',
      email: `owner-${suffix}@gym.test`,
      password: 'Password123!',
    },
  });
  assert.equal(response.status, 201);
  return data.token;
}

async function createStaff(ownerToken, permissions) {
  const email = `staff-${randomUUID().slice(0, 8)}@gym.test`;
  const created = await request('/staff', {
    method: 'POST',
    token: ownerToken,
    body: { name: 'Staff', email, password: 'Password123!', permissions },
  });
  assert.equal(created.response.status, 201);
  const login = await request('/auth/login', {
    method: 'POST',
    body: { email, password: 'Password123!' },
  });
  assert.equal(login.response.status, 200);
  return login.data.token;
}

function fakeModel(generateContent) {
  return () => ({ generateContent });
}

const okModel = fakeModel(async () => ({ response: { text: () => 'Verified answer.' } }));

test('invalid identifiers, dates, and malformed JSON return 4xx instead of 500', async () => {
  const token = await registerOwner();

  const badId = await request('/members/not-an-object-id', { token });
  assert.equal(badId.response.status, 400);

  const badPlanFilter = await request('/members?planId=nope', { token });
  assert.equal(badPlanFilter.response.status, 400);

  const badDate = await request('/members', {
    method: 'POST',
    token,
    body: { fullName: 'Date Test', phone: '03001234567', joiningDate: '2026-02-31' },
  });
  assert.equal(badDate.response.status, 400);
  assert.equal(badDate.data.message, 'Invalid date');

  const malformed = await request('/members', { method: 'POST', token, rawBody: '{"fullName":' });
  assert.equal(malformed.response.status, 400);
  assert.equal(malformed.data.message, 'Malformed JSON request body');
});

test('query-string operator objects are not passed to MongoDB and list limits are capped', async () => {
  const token = await registerOwner();
  for (let i = 0; i < 3; i += 1) {
    const created = await request('/members', {
      method: 'POST',
      token,
      body: { fullName: `Member ${i}`, phone: `0300123456${i}` },
    });
    assert.equal(created.response.status, 201);
  }

  // With the extended parser this became { $ne: 'x' } and matched every member.
  const injected = await request('/members?status[$ne]=x', { token });
  assert.equal(injected.response.status, 200);
  assert.equal(injected.data.total, 3, 'unknown literal key is ignored, normal listing applies');
  const injectedStatus = await request('/members?status=%7B%22%24ne%22%3A%22x%22%7D', { token });
  assert.equal(injectedStatus.data.total, 0, 'a JSON-looking string is only a literal status value');

  const huge = await request('/members?limit=1000000&page=abc', { token });
  assert.equal(huge.response.status, 200);
  assert.equal(huge.data.page, 1);
  assert.equal(huge.data.items.length, 3);
  assert.equal(huge.data.pages, 1);
});

test('concurrent member creation always yields unique member codes', async () => {
  const token = await registerOwner();
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      request('/members', {
        method: 'POST',
        token,
        body: { fullName: `Parallel ${i}`, phone: `0301000000${i}` },
      })
    )
  );
  for (const result of results) assert.equal(result.response.status, 201);
  const codes = results.map((r) => r.data.memberCode);
  assert.equal(new Set(codes).size, codes.length);
});

test('AI assistant does not reveal finances to staff without payments or reports permission', async () => {
  const ownerToken = await registerOwner();
  const aiOnlyStaff = await createStaff(ownerToken, { ai: true, payments: false, reports: false });
  const financeStaff = await createStaff(ownerToken, { ai: true, payments: true });
  setGeminiModelFactory(okModel);

  for (const question of ['What is revenue this month?', 'Show outstanding balances', 'compare revenue with last month']) {
    const denied = await request('/ai/chat', { method: 'POST', token: aiOnlyStaff, body: { message: question } });
    assert.equal(denied.response.status, 403, question);
    assert.equal(denied.data.facts, undefined);
  }

  const allowedNonFinance = await request('/ai/chat', {
    method: 'POST',
    token: aiOnlyStaff,
    body: { message: 'How many active members?' },
  });
  assert.equal(allowedNonFinance.response.status, 200);
  assert.equal(allowedNonFinance.data.tool, 'get_active_member_count');

  const financeAllowed = await request('/ai/chat', {
    method: 'POST',
    token: financeStaff,
    body: { message: 'What is revenue this month?' },
  });
  assert.equal(financeAllowed.response.status, 200);
  assert.equal(financeAllowed.data.tool, 'get_month_revenue');

  const ownerAllowed = await request('/ai/chat', {
    method: 'POST',
    token: ownerToken,
    body: { message: 'Show outstanding balances' },
  });
  assert.equal(ownerAllowed.response.status, 200);
});

test('AI chat validates message type and length', async () => {
  const token = await registerOwner();
  setGeminiModelFactory(okModel);
  assert.equal((await request('/ai/chat', { method: 'POST', token, body: { message: { a: 1 } } })).response.status, 400);
  assert.equal((await request('/ai/chat', { method: 'POST', token, body: { message: '   ' } })).response.status, 400);
  assert.equal(
    (await request('/ai/chat', { method: 'POST', token, body: { message: 'x'.repeat(1001) } })).response.status,
    400
  );
});

test('Gemini quota, invalid key, timeout, and outage fail with 503 while the app stays usable', async () => {
  const token = await registerOwner();
  const cases = [
    { error: Object.assign(new Error('[429 Too Many Requests] quota'), { status: 429 }), match: /quota/i },
    { error: Object.assign(new Error('[400 Bad Request] API key not valid. Please pass a valid API key.'), { status: 400 }), match: /API key/i },
    { error: Object.assign(new Error('[500 Internal Server Error]'), { status: 500 }), match: /temporarily unavailable/i },
  ];
  for (const { error, match } of cases) {
    setGeminiModelFactory(fakeModel(async () => { throw error; }));
    const chat = await request('/ai/chat', { method: 'POST', token, body: { message: 'How many active members?' } });
    assert.equal(chat.response.status, 503);
    assert.match(chat.data.message, match);
    assert.doesNotMatch(chat.data.message, /API key not valid. Please pass/, 'raw provider text is not exposed');
  }

  process.env.GEMINI_TIMEOUT_MS = '50';
  setGeminiModelFactory(fakeModel(() => new Promise(() => {})));
  const started = Date.now();
  const timedOut = await request('/ai/chat', { method: 'POST', token, body: { message: 'How many active members?' } });
  assert.equal(timedOut.response.status, 503);
  assert.match(timedOut.data.message, /too long/i);
  assert.ok(Date.now() - started < 5000);

  // Insights degrade gracefully: facts still returned, recommendations null, error explained.
  setGeminiModelFactory(fakeModel(async () => { throw Object.assign(new Error('quota'), { status: 429 }); }));
  const insights = await request('/ai/insights', { token });
  assert.equal(insights.response.status, 200);
  assert.equal(insights.data.recommendations, null);
  assert.match(insights.data.geminiError, /quota/i);
  assert.equal(insights.data.revenueTrend.length, 6);

  // Core features keep working while AI is down.
  assert.equal((await request('/members', { token })).response.status, 200);
  assert.equal((await request('/dashboard', { token })).response.status, 200);
});

test('public chatbot and reminder drafts return 503 (not 500) when Gemini fails', async () => {
  const token = await registerOwner();
  const me = await request('/auth/me', { token });
  const slug = me.data.gym.slug;
  const member = await request('/members', {
    method: 'POST',
    token,
    body: { fullName: 'Reminder Member', phone: '03001112233' },
  });
  setGeminiModelFactory(fakeModel(async () => { throw Object.assign(new Error('boom'), { status: 503 }); }));

  const publicChat = await request(`/public/gyms/${slug}/chat`, { method: 'POST', body: { message: 'What plans?' } });
  assert.equal(publicChat.response.status, 503);
  assert.ok(Array.isArray(publicChat.data.suggestions));

  const reminder = await request('/renewals/generate', {
    method: 'POST',
    token,
    body: { memberId: member.data._id },
  });
  assert.equal(reminder.response.status, 503);
});

test('chart labels use the Pakistan calendar regardless of server timezone', async () => {
  const token = await registerOwner();
  const dashboard = await request('/dashboard', { token });
  assert.equal(dashboard.response.status, 200);
  const todayLabel = new Date().toLocaleString('en-PK', { weekday: 'short', timeZone: 'Asia/Karachi' });
  assert.equal(dashboard.data.attendanceChart.at(-1).day, todayLabel);
  const monthLabel = new Date().toLocaleString('en-PK', { month: 'short', timeZone: 'Asia/Karachi' });
  assert.equal(dashboard.data.revenueChart.at(-1).month, monthLabel);
  const labels = dashboard.data.revenueChart.map((m) => m.month);
  assert.equal(new Set(labels).size, 6, 'six distinct months');
});

test('Chatwoot-generated 24-char webhook secrets are accepted and verified exactly as Chatwoot signs them', async () => {
  const { createHmac } = await import('node:crypto');
  const token = await registerOwner();
  // Rails has_secure_token default: 24 base58 characters (what Chatwoot generates for webhooks).
  const base58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const chatwootSecret = Array.from({ length: 24 }, (_, i) => base58[(i * 7 + 3) % base58.length]).join('');
  const accountId = String(900000 + Math.floor(Math.random() * 99999));

  const tooShort = await request('/settings/integrations/chatwoot', {
    method: 'PATCH',
    token,
    body: {
      baseUrl: 'http://localhost:3999',
      accountId,
      inboxId: '7',
      apiToken: 'chatwoot-api-token-0123456789',
      webhookSecret: chatwootSecret.slice(0, 23),
    },
  });
  assert.equal(tooShort.response.status, 400);

  const saved = await request('/settings/integrations/chatwoot', {
    method: 'PATCH',
    token,
    body: {
      baseUrl: 'http://localhost:3999',
      accountId,
      inboxId: '7',
      apiToken: 'chatwoot-api-token-0123456789',
      webhookSecret: chatwootSecret,
    },
  });
  assert.equal(saved.response.status, 200);

  // Mirror chatwoot/lib/webhooks/trigger.rb: body = payload.to_json; signature over "#{ts}.#{body}".
  const body = JSON.stringify({
    event: 'message_created',
    id: 555,
    account: { id: Number(accountId) },
    inbox: { id: 7 },
    message_type: 'incoming',
    content: 'hello',
    conversation: { id: 42, inbox_id: 7, contact_inbox: { contact_id: 99 } },
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const sign = (secret) => `sha256=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
  const send = (signature) =>
    fetch(`${baseUrl}/integrations/chatwoot/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Chatwoot-Timestamp': ts,
        'X-Chatwoot-Signature': signature,
        'X-Chatwoot-Delivery': randomUUID(),
      },
      body,
    });

  const accepted = await send(sign(chatwootSecret));
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { ok: true, ignored: true }, 'verified; unmapped contact is ignored');

  const forged = await send(sign(`${chatwootSecret}x`));
  assert.equal(forged.status, 401);
});

test('deleting a member also removes their pending portal renewal requests', async () => {
  const { RenewalRequest } = await import('../src/models/index.js');
  const token = await registerOwner();
  const me = await request('/auth/me', { token });
  const plan = await request('/plans', { method: 'POST', token, body: { name: 'Monthly', durationDays: 30, pricePkr: 3000 } });
  const member = await request('/members', {
    method: 'POST',
    token,
    body: { fullName: 'Delete Me', phone: '03005551234', portalPassword: 'Member@12345' },
  });
  const login = await request('/portal/login', {
    method: 'POST',
    body: { gymSlug: me.data.gym.slug, identifier: member.data.memberCode, password: 'Member@12345' },
  });
  const renewal = await request('/portal/renewals', {
    method: 'POST',
    token: login.data.token,
    body: { planId: plan.data._id },
  });
  assert.equal(renewal.response.status, 201);
  assert.equal(await RenewalRequest.countDocuments({ member: member.data._id }), 1);

  assert.equal((await request(`/members/${member.data._id}`, { method: 'DELETE', token })).response.status, 200);
  assert.equal(await RenewalRequest.countDocuments({ member: member.data._id }), 0);
  const dashboard = await request('/renewals', { token });
  assert.equal(dashboard.data.counts.pendingRequests, 0);
});

test('each member of a gym must have a unique phone number in any format; other gyms may reuse it', async () => {
  const token = await registerOwner();
  const me = await request('/auth/me', { token });
  const first = await request('/members', {
    method: 'POST',
    token,
    body: { fullName: 'First Holder', phone: '0342-1234567', portalPassword: 'Member@12345' },
  });
  assert.equal(first.response.status, 201);

  // Same number written differently is still the same number.
  for (const phone of ['03421234567', '+92 342 1234567', '923421234567', '0092-342-1234567']) {
    const duplicate = await request('/members', { method: 'POST', token, body: { fullName: 'Duplicate', phone } });
    assert.equal(duplicate.response.status, 409, phone);
    assert.match(duplicate.data.message, new RegExp(first.data.memberCode));
  }

  // A failed duplicate does not consume a member code.
  const second = await request('/members', { method: 'POST', token, body: { fullName: 'Second', phone: '0342-7654321' } });
  assert.equal(second.response.status, 201);
  assert.equal(Number(second.data.memberCode.replace(/\D/g, '')), Number(first.data.memberCode.replace(/\D/g, '')) + 1);

  // Staff edits: cannot take another member's number; keeping or reformatting one's own is fine.
  const taken = await request(`/members/${second.data._id}`, { method: 'PATCH', token, body: { phone: '+923421234567' } });
  assert.equal(taken.response.status, 409);
  const own = await request(`/members/${first.data._id}`, { method: 'PATCH', token, body: { phone: '+92 342 1234567', fullName: 'First Holder' } });
  assert.equal(own.response.status, 200);

  // Member portal: same rule, without revealing which member holds the number.
  const login = await request('/portal/login', {
    method: 'POST',
    body: { gymSlug: me.data.gym.slug, identifier: first.data.memberCode, password: 'Member@12345' },
  });
  assert.equal(login.response.status, 200);
  const portalTaken = await request('/portal/profile', { method: 'PATCH', token: login.data.token, body: { phone: '0342-7654321' } });
  assert.equal(portalTaken.response.status, 409);
  assert.doesNotMatch(portalTaken.data.message, /GS-|\d{4}/);

  // Another gym can register the same number.
  const otherToken = await registerOwner();
  const otherGym = await request('/members', { method: 'POST', token: otherToken, body: { fullName: 'Elsewhere', phone: '0342-1234567' } });
  assert.equal(otherGym.response.status, 201);
});

test('assistant chats can be deleted one at a time or all at once, only by their own user', async () => {
  const { AIConversation } = await import('../src/models/index.js');
  const ownerToken = await registerOwner();
  const staffToken = await createStaff(ownerToken, { ai: true });
  const ownerMe = await request('/auth/me', { token: ownerToken });
  const staffMe = await request('/auth/me', { token: staffToken });
  const gym = ownerMe.data.gym._id;
  const make = (user, title) =>
    AIConversation.create({ gym, user, title, messages: [{ role: 'user', content: title }] });
  const [ownerA, ownerB, ownerC] = await Promise.all([
    make(ownerMe.data.user._id, 'Owner A'),
    make(ownerMe.data.user._id, 'Owner B'),
    make(ownerMe.data.user._id, 'Owner C'),
  ]);
  const staffChat = await make(staffMe.data.user._id, 'Staff chat');

  // Another user's chat is invisible: 404, and it still exists.
  const foreign = await request(`/ai/conversations/${ownerA._id}`, { method: 'DELETE', token: staffToken });
  assert.equal(foreign.response.status, 404);
  assert.ok(await AIConversation.findById(ownerA._id));

  const one = await request(`/ai/conversations/${ownerA._id}`, { method: 'DELETE', token: ownerToken });
  assert.equal(one.response.status, 200);
  assert.equal(await AIConversation.findById(ownerA._id), null);
  const again = await request(`/ai/conversations/${ownerA._id}`, { method: 'DELETE', token: ownerToken });
  assert.equal(again.response.status, 404);

  const cleared = await request('/ai/conversations', { method: 'DELETE', token: ownerToken });
  assert.equal(cleared.response.status, 200);
  assert.equal(cleared.data.deleted, 2);
  assert.equal(await AIConversation.countDocuments({ _id: { $in: [ownerB._id, ownerC._id] } }), 0);
  assert.ok(await AIConversation.findById(staffChat._id), "clearing never touches another user's chats");
  const list = await request('/ai/conversations', { token: ownerToken });
  assert.deepEqual(list.data, []);
});
