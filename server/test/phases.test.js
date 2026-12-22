import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { after, before, beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  FollowUp,
  Gym,
  Member,
  Membership,
  OutboundMessage,
  PosSale,
  Product,
} from '../src/models/index.js';
import { transitionOutboundMessage } from '../src/services/renewalDispatch.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'gymsmart-test-only-secret-not-for-production';
process.env.GEMINI_API_KEY = '';
process.env.WAHA_WEBHOOK_SECRET = 'test-waha-webhook-secret-long-enough-32chars';
process.env.CHATWOOT_CREDENTIAL_ENCRYPTION_KEY = randomUUID().replace(/-/g, '').repeat(2);

const { app } = await import('../src/index.js');
const TEST_DB_NAME = 'gymsmart_phases_test';
let mongo;
let server;
let baseUrl;

before(async () => {
  mongo = await MongoMemoryServer.create({ instance: { dbName: TEST_DB_NAME } });
  await mongoose.connect(mongo.getUri(TEST_DB_NAME), { dbName: TEST_DB_NAME });
  await Promise.all(Object.values(mongoose.connection.models).map((m) => m.init()));
  server = app.listen(0);
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});

beforeEach(async () => {
  await Promise.all(
    Object.values(mongoose.connection.collections).map((c) => c.deleteMany({}))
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

async function registerOwner(gymName = 'Alpha Gym Lahore') {
  const suffix = randomUUID().slice(0, 8);
  const { response, data } = await request('/auth/register', {
    method: 'POST',
    body: {
      gymName: `${gymName} ${suffix}`,
      ownerName: 'Owner Test',
      email: `owner-${suffix}@gym.test`,
      password: 'Password123!',
      phone: '03001234567',
      city: 'Lahore',
    },
  });
  assert.equal(response.status, 201);
  return data;
}

async function createStaff(owner, permissions = {}) {
  const suffix = randomUUID().slice(0, 8);
  const email = `staff-${suffix}@gym.test`;
  const res = await request('/staff', {
    method: 'POST',
    token: owner.token,
    body: { name: 'Staff Member', email, password: 'Password123!', permissions },
  });
  assert.equal(res.response.status, 201);
  const login = await request('/auth/login', {
    method: 'POST',
    body: { email, password: 'Password123!' },
  });
  assert.equal(login.response.status, 200);
  return login.data;
}

async function createPlan(token, overrides = {}) {
  const res = await request('/plans', {
    method: 'POST',
    token,
    body: {
      name: `Plan ${randomUUID().slice(0, 4)}`,
      durationDays: 30,
      pricePkr: 4000,
      description: 'Monthly access',
      benefits: ['Floor access', 'Cardio zone'],
      ...overrides,
    },
  });
  assert.equal(res.response.status, 201);
  return res.data;
}

async function createMember(token, overrides = {}) {
  const res = await request('/members', {
    method: 'POST',
    token,
    body: {
      fullName: 'Bilal Tariq',
      phone: '0301-9876543',
      email: `member-${randomUUID().slice(0, 6)}@test.pk`,
      ...overrides,
    },
  });
  assert.equal(res.response.status, 201);
  return res.data;
}

test('Phase 1: public storefront hides private data, enforces tenant isolation, and handles inquiries', async () => {
  const gymA = await registerOwner('FitZone');
  const gymB = await registerOwner('IronHub');

  await request('/settings/gym', {
    method: 'PATCH',
    token: gymA.token,
    body: {
      tagline: 'Stronger every day',
      facilities: ['Squat Racks', 'AC Floor'],
      services: [{ title: 'Personal Training', description: '1-on-1 coaching' }],
    },
  });

  const planA = await createPlan(gymA.token, { name: 'Gold Monthly', pricePkr: 5000 });
  const planB = await createPlan(gymB.token, { name: 'Iron Monthly', pricePkr: 4500 });
  const privateMember = await createMember(gymA.token, {
    fullName: 'Secret Private Member',
    planId: planA._id,
    amountPaid: 5000,
  });

  const listRes = await request('/public/gyms');
  assert.equal(listRes.response.status, 200);
  assert.ok(listRes.data.some((g) => g.slug === gymA.gym.slug));

  const storefront = await request(`/public/gyms/${gymA.gym.slug}`);
  assert.equal(storefront.response.status, 200);
  assert.equal(storefront.data.gym.name, gymA.gym.name);
  assert.deepEqual(storefront.data.gym.facilities, ['Squat Racks', 'AC Floor']);
  assert.equal(storefront.data.plans.length, 1);
  assert.deepEqual(storefront.data.plans[0].benefits, ['Floor access', 'Cardio zone']);
  assert.equal(JSON.stringify(storefront.data).includes(privateMember.fullName), false);
  assert.equal(JSON.stringify(storefront.data).includes(planB.name), false);

  // Cross-tenant plan in inquiry must be rejected
  const crossPlanInq = await request(`/public/gyms/${gymA.gym.slug}/inquiries`, {
    method: 'POST',
    body: {
      name: 'Visitor One',
      phone: '0321-1112233',
      email: 'visitor@example.com',
      interestedPlan: planB._id,
      message: 'Interested in membership',
    },
  });
  assert.equal(crossPlanInq.response.status, 404);

  const inq = await request(`/public/gyms/${gymA.gym.slug}/inquiries`, {
    method: 'POST',
    body: {
      name: 'Visitor One',
      phone: '0321-1112233',
      email: 'visitor@example.com',
      interestedPlan: planA._id,
      message: 'Evening timings?',
    },
  });
  assert.equal(inq.response.status, 201);

  const gymBInquiries = await request('/inquiries', { token: gymB.token });
  assert.equal(gymBInquiries.response.status, 200);
  assert.equal(gymBInquiries.data.length, 0);

  const gymAInquiries = await request('/inquiries', { token: gymA.token });
  assert.equal(gymAInquiries.data.length, 1);
  assert.equal(gymAInquiries.data[0].status, 'new');

  const updated = await request(`/inquiries/${gymAInquiries.data[0]._id}`, {
    method: 'PATCH',
    token: gymA.token,
    body: { status: 'contacted' },
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.data.status, 'contacted');

  // Disabling storefront hides it from public view
  await request('/settings/gym', {
    method: 'PATCH',
    token: gymA.token,
    body: { publicEnabled: false },
  });
  const hidden = await request(`/public/gyms/${gymA.gym.slug}`);
  assert.equal(hidden.response.status, 404);
});

test('Public chatbot validates input and fails safely when Gemini is unavailable', async () => {
  const gym = await registerOwner('Chatbot Gym');
  await request('/settings/gym', {
    method: 'PATCH',
    token: gym.token,
    body: { tagline: 'Verified public gym', facilities: ['Cardio Floor'] },
  });

  const missing = await request(`/public/gyms/${gym.gym.slug}/chat`, {
    method: 'POST',
    body: { message: '   ' },
  });
  assert.equal(missing.response.status, 400);

  const unavailable = await request(`/public/gyms/${gym.gym.slug}/chat`, {
    method: 'POST',
    body: { message: 'What are your membership plans?' },
  });
  assert.equal(unavailable.response.status, 503);
  assert.match(unavailable.data.message, /Gemini API is not configured/i);
  assert.ok(Array.isArray(unavailable.data.suggestions));
});

test('Phase 2: member portal login, role separation, read-only guards, profile edit, and renewal request workflow', async () => {
  const gymA = await registerOwner('Portal Gym A');
  const gymB = await registerOwner('Portal Gym B');
  const planA1 = await createPlan(gymA.token, { name: 'Starter', pricePkr: 3500 });
  const planA2 = await createPlan(gymA.token, { name: 'Pro', pricePkr: 6000 });
  const planB = await createPlan(gymB.token, { name: 'Other Gym Plan', pricePkr: 4000 });

  const member = await createMember(gymA.token, {
    fullName: 'Saad Khan',
    phone: '0300-5551234',
    planId: planA1._id,
    amountPaid: 2000,
  });

  await request('/attendance/check-in', {
    method: 'POST',
    token: gymA.token,
    body: { memberId: member._id },
  });

  // Portal login disabled before provisioning
  const deniedBefore = await request('/portal/login', {
    method: 'POST',
    body: { gymSlug: gymA.gym.slug, identifier: member.memberCode, password: 'MemberPass123!' },
  });
  assert.equal(deniedBefore.response.status, 403);

  const enable = await request(`/members/${member._id}/portal-access`, {
    method: 'POST',
    token: gymA.token,
    body: { portalEnabled: true, password: 'MemberPass123!' },
  });
  assert.equal(enable.response.status, 200);
  assert.equal(enable.data.portalEnabled, true);

  const login = await request('/portal/login', {
    method: 'POST',
    body: { gymSlug: gymA.gym.slug, identifier: member.memberCode, password: 'MemberPass123!' },
  });
  assert.equal(login.response.status, 200);
  const memberToken = login.data.token;
  const otherMember = await createMember(gymA.token, { fullName: 'Unaffected Other Member' });

  // Member token MUST be blocked from all owner/staff endpoints
  for (const route of ['/dashboard', '/members', '/payments', '/staff', '/pos/products', '/auth/me']) {
    const blocked = await request(route, { token: memberToken });
    assert.equal(blocked.response.status, 403, `Expected 403 on ${route} for member token`);
  }
  // Owner token MUST be blocked from portal endpoints
  const ownerBlocked = await request('/portal/me', { token: gymA.token });
  assert.equal(ownerBlocked.response.status, 403);

  const me = await request('/portal/me', { token: memberToken });
  assert.equal(me.response.status, 200);
  assert.equal(me.data.member._id, member._id);
  assert.equal(me.data.outstandingTotal, 1500);
  assert.equal(me.data.attendance.length, 1);
  assert.equal(me.data.payments.length, 1);
  const parameterTampering = await request(`/portal/me?memberId=${otherMember._id}`, { token: memberToken });
  assert.equal(parameterTampering.response.status, 200);
  assert.equal(parameterTampering.data.member._id, member._id);
  assert.equal(JSON.stringify(parameterTampering.data).includes(otherMember.fullName), false);

  // Permitted profile update ignores status/payment/code tampering
  const profilePatch = await request('/portal/profile', {
    method: 'PATCH',
    token: memberToken,
    body: {
      phone: '0300-9990000',
      emergencyContact: '0321-0009999',
      membershipStatus: 'active',
      paymentStatus: 'paid',
      memberCode: 'HACKED',
    },
  });
  assert.equal(profilePatch.response.status, 200);
  assert.equal(profilePatch.data.phone, '0300-9990000');
  assert.equal(profilePatch.data.emergencyContact, '0321-0009999');
  assert.equal(profilePatch.data.memberCode, member.memberCode);
  assert.equal(profilePatch.data.paymentStatus, 'partial');

  // Cannot request another gym's plan
  const crossPlanReq = await request('/portal/renewals', {
    method: 'POST',
    token: memberToken,
    body: { planId: planB._id },
  });
  assert.equal(crossPlanReq.response.status, 404);

  const renewalReq = await request('/portal/renewals', {
    method: 'POST',
    token: memberToken,
    body: { planId: planA2._id, paymentMethod: 'jazzcash', notes: 'Will pay at desk' },
  });
  assert.equal(renewalReq.response.status, 201);
  assert.equal(renewalReq.data.status, 'pending');

  // Duplicate pending request rejected
  const dupReq = await request('/portal/renewals', {
    method: 'POST',
    token: memberToken,
    body: { planId: planA2._id },
  });
  assert.equal(dupReq.response.status, 409);

  // Owner approves renewal request
  const approved = await request(`/renewals/requests/${renewalReq.data._id}/approve`, {
    method: 'POST',
    token: gymA.token,
    body: { amountPaid: 6000, method: 'jazzcash', reviewNotes: 'Verified JazzCash' },
  });
  assert.equal(approved.response.status, 200);
  assert.equal(approved.data.request.status, 'approved');
  assert.equal(approved.data.membership.pricePkr, 6000);
  assert.equal(approved.data.payment.amountPaid, 6000);

  // Archiving blocks portal access immediately
  await request(`/members/${member._id}/archive`, { method: 'POST', token: gymA.token });
  const afterArchive = await request('/portal/me', { token: memberToken });
  assert.equal(afterArchive.response.status, 401);
});

test('new members can be provisioned for portal login while being added', async () => {
  const gym = await registerOwner('Portal Setup Gym');
  const shortPassword = await request('/members', {
    method: 'POST',
    token: gym.token,
    body: { fullName: 'Short Password Member', phone: '0300-555-0101', portalPassword: 'short' },
  });
  assert.equal(shortPassword.response.status, 400);

  const member = await createMember(gym.token, { portalPassword: 'MemberPass123!' });

  assert.equal(member.portalEnabled, true);
  assert.equal(Object.hasOwn(member, 'portalPasswordHash'), false);

  const login = await request('/portal/login', {
    method: 'POST',
    body: {
      gymSlug: gym.gym.slug,
      identifier: member.memberCode,
      password: 'MemberPass123!',
    },
  });
  assert.equal(login.response.status, 200);
  assert.equal(login.data.member._id, member._id);
});

test('Phase 3: WAHA message.ack delivery status, archived member exclusion, and communication logs', async () => {
  const gym = await registerOwner('Comm Gym');
  const otherGym = await registerOwner('Other Comm Gym');
  const plan = await createPlan(gym.token);
  const member = await createMember(gym.token, { planId: plan._id });
  const archivedMember = await createMember(gym.token, { fullName: 'Archived Person', phone: '0301-9876544', planId: plan._id });

  const draft = await FollowUp.create({
    gym: gym.gym._id,
    member: member._id,
    membership: member.currentMembership,
    language: 'en',
    generatedMessage: 'Renew soon',
    editedMessage: 'Renew soon',
    status: 'draft',
  });
  const approved = await request(`/renewals/follow-ups/${draft._id}/approve`, {
    method: 'POST',
    token: gym.token,
    body: {},
  });
  assert.equal(approved.response.status, 200);
  const outboxId = approved.data.outbound._id;

  await transitionOutboundMessage({
    outboundId: outboxId,
    gymId: gym.gym._id,
    nextStatus: 'sending',
  });
  await transitionOutboundMessage({
    outboundId: outboxId,
    gymId: gym.gym._id,
    nextStatus: 'sent',
    providerMessageId: 'waha-ack-msg-101',
  });

  // Wrong gym session ack should be ignored
  const wrongGymAck = await request('/integrations/waha/webhook', {
    method: 'POST',
    extraHeaders: { 'X-WAHA-Webhook-Secret': process.env.WAHA_WEBHOOK_SECRET },
    body: {
      event: 'message.ack',
      session: `gymsmart-${otherGym.gym._id}`,
      payload: { id: 'waha-ack-msg-101', ack: 3, ackName: 'READ' },
    },
  });
  assert.equal(wrongGymAck.response.status, 200);
  assert.equal(wrongGymAck.data.ignored, true);

  // Correct gym ack updates to delivered idempotently
  const ack = await request('/integrations/waha/webhook', {
    method: 'POST',
    extraHeaders: { 'X-WAHA-Webhook-Secret': process.env.WAHA_WEBHOOK_SECRET },
    body: {
      event: 'message.ack',
      session: `gymsmart-${gym.gym._id}`,
      payload: { id: 'waha-ack-msg-101', ack: 3, ackName: 'READ' },
    },
  });
  assert.equal(ack.response.status, 200);
  assert.equal(ack.data.delivered, true);
  assert.equal((await OutboundMessage.findById(outboxId)).status, 'delivered');

  const dupAck = await request('/integrations/waha/webhook', {
    method: 'POST',
    extraHeaders: { 'X-WAHA-Webhook-Secret': process.env.WAHA_WEBHOOK_SECRET },
    body: {
      event: 'message.ack',
      session: `gymsmart-${gym.gym._id}`,
      payload: { id: 'waha-ack-msg-101', ack: 3, ackName: 'READ' },
    },
  });
  assert.equal(dupAck.response.status, 200);
  assert.equal(dupAck.data.duplicate, true);

  // Communication logs endpoint
  const logs = await request('/integrations/messages', { token: gym.token });
  assert.equal(logs.response.status, 200);
  assert.equal(logs.data.outbound.items.length, 1);
  assert.equal(logs.data.outbound.items[0].status, 'delivered');

  // Archived member draft cancellation and approval guard
  const archivedDraft = await FollowUp.create({
    gym: gym.gym._id,
    member: archivedMember._id,
    membership: archivedMember.currentMembership,
    language: 'en',
    generatedMessage: 'Should not send',
    editedMessage: 'Should not send',
    status: 'draft',
  });
  await request(`/members/${archivedMember._id}/archive`, { method: 'POST', token: gym.token });
  assert.equal((await FollowUp.findById(archivedDraft._id)).status, 'rejected');

  const secondDraft = await FollowUp.create({
    gym: gym.gym._id,
    member: archivedMember._id,
    language: 'en',
    generatedMessage: 'Blocked',
    editedMessage: 'Blocked',
    status: 'draft',
  });
  const approveBlocked = await request(`/renewals/follow-ups/${secondDraft._id}/approve`, {
    method: 'POST',
    token: gym.token,
    body: {},
  });
  assert.equal(approveBlocked.response.status, 409);
});

test('Phase 4: configurable payment methods, POS inventory & receipts, and staff activity logs', async () => {
  const gymA = await registerOwner('POS Gym A');
  const gymB = await registerOwner('POS Gym B');

  // Configure custom payment methods
  const settings = await request('/settings/gym', {
    method: 'PATCH',
    token: gymA.token,
    body: { paymentMethods: ['cash', 'sadapay', 'nayapay'] },
  });
  assert.equal(settings.response.status, 200);
  assert.deepEqual(settings.data.paymentMethods, ['cash', 'sadapay', 'nayapay']);

  const plan = await createPlan(gymA.token, { pricePkr: 4000 });
  const member = await createMember(gymA.token, {
    planId: plan._id,
    amountPaid: 1500,
    method: 'sadapay',
  });
  assert.equal(member.paymentStatus, 'partial');

  // Invalid method rejected, configured method accepted
  const badPay = await request('/payments', {
    method: 'POST',
    token: gymA.token,
    body: { membershipId: member.currentMembership, amountPaid: 500, method: 'crypto' },
  });
  assert.equal(badPay.response.status, 400);

  const okPay = await request('/payments', {
    method: 'POST',
    token: gymA.token,
    body: { membershipId: member.currentMembership, amountPaid: 2500, method: 'nayapay' },
  });
  assert.equal(okPay.response.status, 201);
  assert.equal(okPay.data.balance.remainingBalance, 0);
  assert.equal(okPay.data.balance.status, 'paid');

  // Staff permissions: POS & Activity Logs
  const noPosStaff = await createStaff(gymA, { pos: false, members: true });
  const posStaff = await createStaff(gymA, { pos: true, members: true });

  const deniedPos = await request('/pos/products', { token: noPosStaff.token });
  assert.equal(deniedPos.response.status, 403);

  const prod = await request('/pos/products', {
    method: 'POST',
    token: posStaff.token,
    body: { name: 'Whey Isolate', category: 'supplements', pricePkr: 500, stockQty: 3 },
  });
  assert.equal(prod.response.status, 201);

  // Oversell must fail with 409 and leave stock untouched
  const oversell = await request('/pos/sales', {
    method: 'POST',
    token: posStaff.token,
    body: {
      items: [{ productId: prod.data._id, quantity: 5 }],
      paymentMethod: 'cash',
    },
  });
  assert.equal(oversell.response.status, 409);
  assert.equal((await Product.findById(prod.data._id)).stockQty, 3);

  // Idempotent sale linked to member
  const idemKey = randomUUID();
  const sale = await request('/pos/sales', {
    method: 'POST',
    token: posStaff.token,
    body: {
      items: [{ productId: prod.data._id, quantity: 2 }],
      memberId: member._id,
      discountPkr: 100,
      paymentMethod: 'sadapay',
      idempotencyKey: idemKey,
    },
  });
  assert.equal(sale.response.status, 201);
  assert.equal(sale.data.sale.subtotalPkr, 1000);
  assert.equal(sale.data.sale.totalPkr, 900);
  assert.equal((await Product.findById(prod.data._id)).stockQty, 1);

  // Duplicate idempotencyKey returns existing sale without deducting stock again
  const dupSale = await request('/pos/sales', {
    method: 'POST',
    token: posStaff.token,
    body: {
      items: [{ productId: prod.data._id, quantity: 2 }],
      memberId: member._id,
      discountPkr: 100,
      paymentMethod: 'sadapay',
      idempotencyKey: idemKey,
    },
  });
  assert.equal(dupSale.response.status, 200);
  assert.equal(dupSale.data.duplicate, true);
  assert.equal((await Product.findById(prod.data._id)).stockQty, 1);

  // Cross-gym isolation on POS
  const gymBSales = await request('/pos/sales', { token: gymB.token });
  assert.equal(gymBSales.data.items.length, 0);
  const crossReceipt = await request(`/pos/sales/${sale.data.sale._id}`, { token: gymB.token });
  assert.equal(crossReceipt.response.status, 404);

  // Staff cannot read owner-only activity logs; owner can
  const staffLogsDenied = await request('/staff/activity', { token: posStaff.token });
  assert.equal(staffLogsDenied.response.status, 403);
  const ownerLogs = await request('/staff/activity', { token: gymA.token });
  assert.equal(ownerLogs.response.status, 200);
  assert.ok(ownerLogs.data.items.some((l) => l.action === 'Recorded POS sale'));
});
