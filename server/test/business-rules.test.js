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
const TEST_DB_NAME = 'gymsmart_business_rules_test';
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

async function registerOwnerFull() {
  const suffix = randomUUID().slice(0, 8);
  const { response, data } = await request('/auth/register', {
    method: 'POST',
    body: {
      gymName: `Rules Gym ${suffix}`,
      ownerName: 'Owner',
      email: `owner-${suffix}@gym.test`,
      password: 'Password123!',
    },
  });
  assert.equal(response.status, 201);
  return data;
}

async function registerOwner() {
  return (await registerOwnerFull()).token;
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


const { Membership, Member, Payment, Attendance, RenewalRequest } = await import('../src/models/index.js');
const { addGymDays, gymDateKey, startOfGymDay } = await import('../src/utils/dates.js');
const { syncExpiredMemberships } = await import('../src/services/membershipService.js');

let phoneSeq = 0;
function phone() {
  phoneSeq += 1;
  return `0301${String(1000000 + phoneSeq + Math.floor(Math.random() * 800000)).slice(-7)}`;
}

async function createPlan(token, overrides = {}) {
  const { response, data } = await request('/plans', {
    method: 'POST',
    token,
    body: { name: 'Monthly', durationDays: 30, pricePkr: 3000, ...overrides },
  });
  assert.equal(response.status, 201, JSON.stringify(data));
  return data;
}

async function addMember(token, body = {}) {
  const res = await request('/members', {
    method: 'POST',
    token,
    body: { fullName: 'Rules Member', phone: phone(), ...body },
  });
  return res;
}

async function memberState(id) {
  const member = await Member.findById(id).lean();
  const memberships = await Membership.find({ member: id }).sort({ startDate: 1 }).lean();
  return { member, memberships };
}

const dayKey = (date) => gymDateKey(date);

test('E1/E7: an early renewal keeps the remaining days and is scheduled, not activated early', async () => {
  const token = await registerOwner();
  const plan = await createPlan(token);
  const created = await addMember(token, { planId: plan._id, amountPaid: 3000, method: 'cash' });
  assert.equal(created.response.status, 201);
  const first = (await memberState(created.data._id)).memberships[0];
  assert.equal(first.status, 'active');
  assert.equal(dayKey(first.endDate), dayKey(addGymDays(startOfGymDay(), 30)));

  const renewed = await request(`/members/${created.data._id}/renew`, {
    method: 'POST',
    token,
    body: { planId: plan._id, amountPaid: 3000, method: 'cash' },
  });
  assert.equal(renewed.response.status, 200, JSON.stringify(renewed.data));
  assert.equal(renewed.data.membership.status, 'scheduled');
  assert.equal(dayKey(renewed.data.membership.startDate), dayKey(first.endDate), 'continues from the current end');

  const { member, memberships } = await memberState(created.data._id);
  assert.equal(memberships[0].status, 'active', 'the current membership is not cut short');
  assert.equal(member.membershipStatus, 'active');
  assert.equal(dayKey(member.membershipExpiryDate), dayKey(addGymDays(first.endDate, 30)));

  // Explicit dates that cut into the current membership are refused with a clear message.
  const overlap = await request(`/members/${created.data._id}/renew`, {
    method: 'POST',
    token,
    body: { planId: plan._id, startDate: dayKey(new Date()), amountPaid: 3000, method: 'cash' },
  });
  assert.equal(overlap.response.status, 409);
  assert.match(overlap.data.message, /overlaps/);

  // When the time comes, the scheduled membership becomes active automatically.
  await Membership.updateOne({ _id: memberships[0]._id }, { $set: { startDate: addGymDays(startOfGymDay(), -31), endDate: addGymDays(startOfGymDay(), -1) } });
  await Membership.updateOne({ _id: memberships[1]._id }, { $set: { startDate: addGymDays(startOfGymDay(), -1) } });
  await syncExpiredMemberships(member.gym);
  const after = await memberState(created.data._id);
  assert.deepEqual(after.memberships.map((m) => m.status), ['expired', 'active']);
  assert.equal(after.member.membershipStatus, 'active');
  assert.equal(after.member.currentMembership.toString(), memberships[1]._id.toString());
});

test('E7: a new membership with a future start is scheduled and cannot check in yet', async () => {
  const token = await registerOwner();
  const plan = await createPlan(token);
  const created = await addMember(token, {
    planId: plan._id,
    amountPaid: 3000,
    method: 'cash',
    membershipStartDate: dayKey(addGymDays(new Date(), 5)),
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.data.membershipStatus, 'scheduled');
  const checkIn = await request('/attendance/check-in', { method: 'POST', token, body: { memberId: created.data._id } });
  assert.equal(checkIn.response.status, 403);
  assert.equal(checkIn.data.status, 'scheduled');
});

test('E4: unpaid memberships wait for payment; partial activation follows the gym policy', async () => {
  const token = await registerOwner();
  const plan = await createPlan(token);

  const unpaid = await addMember(token, { planId: plan._id, amountPaid: 0 });
  assert.equal(unpaid.data.membershipStatus, 'pending_payment');
  assert.equal(unpaid.data.paymentStatus, 'pending');
  const blocked = await request('/attendance/check-in', { method: 'POST', token, body: { memberId: unpaid.data._id } });
  assert.equal(blocked.response.status, 403);
  assert.equal(blocked.data.status, 'pending_payment');

  // Paying in full activates it.
  const paid = await request('/payments', {
    method: 'POST',
    token,
    body: { memberId: unpaid.data._id, amountPaid: 3000, method: 'cash', idempotencyKey: randomUUID() },
  });
  assert.equal(paid.response.status, 201, JSON.stringify(paid.data));
  assert.equal(paid.data.membershipStatus, 'active');
  assert.match(paid.data.receiptNo, /^RCP-\d{6}$/);
  assert.equal((await Member.findById(unpaid.data._id)).membershipStatus, 'active');

  // Default policy: a partial payment activates, and the balance stays outstanding.
  const partial = await addMember(token, { planId: plan._id, amountPaid: 1000, method: 'cash' });
  assert.equal(partial.data.membershipStatus, 'active');
  assert.equal(partial.data.paymentStatus, 'partial');

  // With partial activation off, a partial payment keeps it pending until fully paid.
  const policy = await request('/settings/gym', { method: 'PATCH', token, body: { allowPartialActivation: false } });
  assert.equal(policy.response.status, 200);
  const strict = await addMember(token, { planId: plan._id, amountPaid: 1000, method: 'cash' });
  assert.equal(strict.data.membershipStatus, 'pending_payment');
  const rest = await request('/payments', {
    method: 'POST',
    token,
    body: { memberId: strict.data._id, amountPaid: 2000, method: 'cash', idempotencyKey: randomUUID() },
  });
  assert.equal(rest.data.membershipStatus, 'active');
  assert.equal(rest.data.balance.remainingBalance, 0);

  // A second renewal cannot be issued while one is still awaiting payment.
  const pendingRenewal = await addMember(token, { planId: plan._id, amountPaid: 0 });
  const again = await request(`/members/${pendingRenewal.data._id}/renew`, {
    method: 'POST',
    token,
    body: { planId: plan._id, amountPaid: 0 },
  });
  assert.equal(again.response.status, 409);
  assert.match(again.data.message, /awaiting payment/);

  // Never marked paid: the unpaid membership is listed as outstanding.
  const outstanding = await request('/payments/outstanding', { token });
  assert.ok(outstanding.data.items.some((i) => i.member._id === pendingRenewal.data._id && i.remainingBalance === 3000));
});

test('E6: complimentary, discounted and credit memberships need the owner and a reason', async () => {
  const owner = await registerOwnerFull();
  const token = owner.token;
  const plan = await createPlan(token);
  const staff = await createStaff(token, { members: true, renewals: true, payments: true });

  const staffComp = await addMember(staff, { planId: plan._id, complimentary: true, complimentaryReason: 'Gym partner' });
  assert.equal(staffComp.response.status, 403);
  const noReason = await addMember(token, { planId: plan._id, complimentary: true });
  assert.equal(noReason.response.status, 400);

  const comp = await addMember(token, { planId: plan._id, complimentary: true, complimentaryReason: 'Gym partner' });
  assert.equal(comp.response.status, 201, JSON.stringify(comp.data));
  assert.equal(comp.data.membershipStatus, 'active');
  assert.equal(comp.data.paymentStatus, 'paid');
  const compMembership = await Membership.findById(comp.data.currentMembership);
  assert.equal(compMembership.complimentary, true);
  assert.equal(compMembership.complimentaryReason, 'Gym partner');
  assert.equal(compMembership.authorizedBy.toString(), owner.user._id || owner.user.id);
  assert.equal(compMembership.pricePkr, 0);
  assert.equal(compMembership.listPricePkr, 3000);

  const discounted = await addMember(token, { planId: plan._id, discountPkr: 500, discountReason: 'Student', amountPaid: 2500, method: 'cash' });
  assert.equal(discounted.response.status, 201, JSON.stringify(discounted.data));
  assert.equal(discounted.data.paymentStatus, 'paid');
  assert.equal((await Membership.findById(discounted.data.currentMembership)).pricePkr, 2500);
  const staffDiscount = await addMember(staff, { planId: plan._id, discountPkr: 500, discountReason: 'Student' });
  assert.equal(staffDiscount.response.status, 403);

  const credit = await addMember(token, { planId: plan._id, activateOnCredit: true, creditReason: 'Pays on Friday' });
  assert.equal(credit.data.membershipStatus, 'active');
  assert.equal(credit.data.paymentStatus, 'pending');

  const outstanding = await request('/payments/outstanding', { token });
  const ids = outstanding.data.items.map((i) => i.member._id);
  assert.equal(ids.includes(comp.data._id), false, 'complimentary is never debt');
  assert.ok(ids.includes(credit.data._id), 'credit stays outstanding');
});

test('E2: members with payment records cannot be deleted; archiving keeps payment history', async () => {
  const token = await registerOwner();
  const plan = await createPlan(token);
  const paid = await addMember(token, { planId: plan._id, amountPaid: 3000, method: 'cash' });
  const del = await request(`/members/${paid.data._id}`, { method: 'DELETE', token });
  assert.equal(del.response.status, 409);
  assert.match(del.data.message, /Archive/);
  assert.equal(await Payment.countDocuments({ member: paid.data._id }), 1);

  // Even after a refund the record remains evidence.
  const payment = await Payment.findOne({ member: paid.data._id });
  await request(`/payments/${payment._id}/refund`, { method: 'POST', token, body: { reason: 'Moved city', refundMethod: 'cash' } });
  assert.equal((await request(`/members/${paid.data._id}`, { method: 'DELETE', token })).response.status, 409);

  const archived = await request(`/members/${paid.data._id}/archive`, { method: 'POST', token });
  assert.equal(archived.response.status, 200);
  assert.equal(await Payment.countDocuments({ member: paid.data._id }), 1);

  const noMoney = await addMember(token, { fullName: 'Entered by mistake' });
  assert.equal((await request(`/members/${noMoney.data._id}`, { method: 'DELETE', token })).response.status, 200);
});

test('E2b: the owner can delete a member with payments after confirming; staff cannot; the phone is free again', async () => {
  const token = await registerOwner();
  const plan = await createPlan(token);
  const number = phone();
  const paid = await addMember(token, { fullName: 'Delete Me', phone: number, planId: plan._id, amountPaid: 3000, method: 'cash' });
  assert.equal(paid.response.status, 201);

  const staff = await createStaff(token, { members: true });
  const byStaff = await request(`/members/${paid.data._id}?includePayments=true`, { method: 'DELETE', token: staff });
  assert.equal(byStaff.response.status, 409, 'staff can never delete payment history');

  const unconfirmed = await request(`/members/${paid.data._id}`, { method: 'DELETE', token });
  assert.equal(unconfirmed.response.status, 409);
  assert.match(unconfirmed.data.message, /Confirm deleting/);

  const confirmed = await request(`/members/${paid.data._id}?includePayments=true`, { method: 'DELETE', token });
  assert.equal(confirmed.response.status, 200);
  assert.equal(confirmed.data.deletedPayments, 1);
  assert.equal(await Payment.countDocuments({ member: paid.data._id }), 0);
  assert.equal(await Membership.countDocuments({ member: paid.data._id }), 0);
  assert.equal(await Member.countDocuments({ _id: paid.data._id }), 0);

  // The same person can be added again with the same phone number.
  const again = await addMember(token, { fullName: 'Delete Me', phone: number });
  assert.equal(again.response.status, 201);
});

test('E3: concurrent approvals of one renewal request create exactly one membership; one pending request per member', async () => {
  const owner = await registerOwnerFull();
  const token = owner.token;
  const plan = await createPlan(token);
  const created = await addMember(token, { planId: plan._id, amountPaid: 3000, method: 'cash', portalPassword: 'MemberPass123!' });
  const login = await request('/portal/login', {
    method: 'POST',
    body: { gymSlug: owner.gym.slug, identifier: created.data.memberCode, password: 'MemberPass123!' },
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.data));
  const memberToken = login.data.token;

  const submissions = await Promise.all(
    [1, 2, 3].map(() => request('/portal/renewals', { method: 'POST', token: memberToken, body: { planId: plan._id } }))
  );
  assert.deepEqual(submissions.map((r) => r.response.status).sort(), [201, 409, 409]);
  assert.equal(await RenewalRequest.countDocuments({ member: created.data._id }), 1);
  const requestId = submissions.find((r) => r.response.status === 201).data._id;

  const staff = await createStaff(token, { renewals: true });
  const approvals = await Promise.all([
    request(`/renewals/requests/${requestId}/approve`, { method: 'POST', token, body: { amountPaid: 3000, method: 'cash' } }),
    request(`/renewals/requests/${requestId}/approve`, { method: 'POST', token: staff, body: { amountPaid: 3000, method: 'cash' } }),
    request(`/renewals/requests/${requestId}/approve`, { method: 'POST', token, body: { amountPaid: 3000, method: 'cash' } }),
  ]);
  assert.deepEqual(approvals.map((r) => r.response.status).sort(), [200, 409, 409]);
  assert.equal(await Membership.countDocuments({ member: created.data._id }), 2, 'original + exactly one renewal');
  assert.equal(await Payment.countDocuments({ member: created.data._id }), 2);
  assert.equal((await RenewalRequest.findById(requestId)).status, 'approved');
  // The approved renewal continues after the current membership.
  const { memberships } = await memberState(created.data._id);
  assert.equal(memberships[1].status, 'scheduled');
});

test('E3: a failed approval releases the request so it can be approved again', async () => {
  const owner = await registerOwnerFull();
  const token = owner.token;
  const plan = await createPlan(token);
  const created = await addMember(token, { planId: plan._id, amountPaid: 3000, method: 'cash', portalPassword: 'MemberPass123!' });
  const login = await request('/portal/login', {
    method: 'POST',
    body: { gymSlug: owner.gym.slug, identifier: created.data.memberCode, password: 'MemberPass123!' },
  });
  const sub = await request('/portal/renewals', { method: 'POST', token: login.data.token, body: { planId: plan._id } });
  const tooMuch = await request(`/renewals/requests/${sub.data._id}/approve`, { method: 'POST', token, body: { amountPaid: 999999, method: 'cash' } });
  assert.equal(tooMuch.response.status, 400);
  assert.equal((await RenewalRequest.findById(sub.data._id)).status, 'pending');
  const ok = await request(`/renewals/requests/${sub.data._id}/approve`, { method: 'POST', token, body: { amountPaid: 3000, method: 'cash' } });
  assert.equal(ok.response.status, 200);
});

test('E5: check-in is restricted for inactive memberships; overrides need permission and a reason', async () => {
  const token = await registerOwner();
  const plan = await createPlan(token);
  const staff = await createStaff(token, { attendance: true });
  const member = await addMember(token, {
    planId: plan._id,
    amountPaid: 3000,
    method: 'cash',
    membershipStartDate: dayKey(addGymDays(new Date(), -40)),
  });
  assert.equal(member.data.membershipStatus, 'expired');

  const denied = await request('/attendance/check-in', { method: 'POST', token: staff, body: { memberId: member.data._id } });
  assert.equal(denied.response.status, 403);
  assert.equal(denied.data.code, 'membership_inactive');
  assert.equal(denied.data.status, 'expired');
  assert.equal(denied.data.canOverride, false);

  const staffOverride = await request('/attendance/check-in', { method: 'POST', token: staff, body: { memberId: member.data._id, override: true, overrideReason: 'Paying tomorrow' } });
  assert.equal(staffOverride.response.status, 403);
  const noReason = await request('/attendance/check-in', { method: 'POST', token, body: { memberId: member.data._id, override: true } });
  assert.equal(noReason.response.status, 400);
  const overridden = await request('/attendance/check-in', { method: 'POST', token, body: { memberId: member.data._id, override: true, overrideReason: 'Paying tomorrow' } });
  assert.equal(overridden.response.status, 201, JSON.stringify(overridden.data));
  const record = await Attendance.findById(overridden.data._id);
  assert.equal(record.override, true);
  assert.equal(record.overrideReason, 'Paying tomorrow');
  assert.equal(record.overrideStatus, 'expired');

  // The owner may let staff override.
  await request('/settings/gym', { method: 'PATCH', token, body: { staffCanOverrideCheckIn: true } });
  const other = await addMember(token, { planId: plan._id, amountPaid: 0 });
  const staffAllowed = await request('/attendance/check-in', { method: 'POST', token: staff, body: { memberId: other.data._id, override: true, overrideReason: 'Owner approved' } });
  assert.equal(staffAllowed.response.status, 201);

  // Renewal restores eligibility.
  const renew = await request(`/members/${member.data._id}/renew`, { method: 'POST', token, body: { planId: plan._id, amountPaid: 3000, method: 'cash' } });
  assert.equal(renew.data.membership.status, 'active');
  const eligibility = await request(`/members/${member.data._id}/eligibility`, { token });
  assert.equal(eligibility.data.allowed, true);
});

test('E6: payments are voided or refunded, never deleted; balances, status and reports follow', async () => {
  const token = await registerOwner();
  const plan = await createPlan(token);
  const staff = await createStaff(token, { payments: true });
  const created = await addMember(token, { planId: plan._id, amountPaid: 3000, method: 'cash' });
  const payment = await Payment.findOne({ member: created.data._id });
  assert.match(payment.receiptNo, /^RCP-\d{6}$/);

  assert.equal((await request(`/payments/${payment._id}/void`, { method: 'POST', token: staff, body: { reason: 'Typo' } })).response.status, 403);
  assert.equal((await request(`/payments/${payment._id}/void`, { method: 'POST', token, body: {} })).response.status, 400);

  const before = await request('/payments/monthly-report', { token });
  assert.equal(before.data.collected, 3000);
  const voided = await request(`/payments/${payment._id}/void`, { method: 'POST', token, body: { reason: 'Entered twice' } });
  assert.equal(voided.response.status, 200, JSON.stringify(voided.data));
  assert.equal(voided.data.voidType, 'void');
  assert.equal((await request(`/payments/${payment._id}/void`, { method: 'POST', token, body: { reason: 'again' } })).response.status, 409);

  const kept = await Payment.findById(payment._id);
  assert.ok(kept, 'the original record is kept');
  assert.equal(kept.amountPaid, 3000, 'and not overwritten');
  assert.equal((await request('/payments/monthly-report', { token })).data.collected, 0);
  const { member, memberships } = await memberState(created.data._id);
  assert.equal(memberships[0].paidTotalMinor, 0);
  assert.equal(member.membershipStatus, 'pending_payment', 'no valid payment left');

  const repay = await request('/payments', { method: 'POST', token, body: { memberId: created.data._id, amountPaid: 3000, method: 'cash', idempotencyKey: randomUUID() } });
  assert.equal(repay.data.membershipStatus, 'active');
  assert.notEqual(repay.data.receiptNo, payment.receiptNo, 'receipt numbers are unique');
  const refunded = await request(`/payments/${repay.data._id}/refund`, { method: 'POST', token, body: { reason: 'Medical', refundMethod: 'bank_transfer' } });
  assert.equal(refunded.data.voidType, 'refund');
  assert.equal(refunded.data.refundMethod, 'bank_transfer');
  const list = await request('/payments?status=voided', { token });
  assert.equal(list.data.total, 2);
});

test('freeze extends the membership (and a scheduled renewal), blocks check-in, and can be cancelled', async () => {
  const token = await registerOwner();
  const plan = await createPlan(token);
  const created = await addMember(token, { planId: plan._id, amountPaid: 3000, method: 'cash' });
  await request(`/members/${created.data._id}/renew`, { method: 'POST', token, body: { planId: plan._id, amountPaid: 3000, method: 'cash' } });
  const before = await memberState(created.data._id);

  const missingReason = await request(`/members/${created.data._id}/freeze`, { method: 'POST', token, body: { endDate: dayKey(addGymDays(new Date(), 9)) } });
  assert.equal(missingReason.response.status, 400);
  const frozen = await request(`/members/${created.data._id}/freeze`, {
    method: 'POST',
    token,
    body: { startDate: dayKey(new Date()), endDate: dayKey(addGymDays(new Date(), 9)), reason: 'Travelling' },
  });
  assert.equal(frozen.response.status, 201, JSON.stringify(frozen.data));
  const after = await memberState(created.data._id);
  assert.equal(dayKey(after.memberships[0].endDate), dayKey(addGymDays(before.memberships[0].endDate, 10)));
  assert.equal(dayKey(after.memberships[1].startDate), dayKey(addGymDays(before.memberships[1].startDate, 10)));
  assert.equal(after.memberships[0].freezes[0].days, 10);

  const overlap = await request(`/members/${created.data._id}/freeze`, {
    method: 'POST',
    token,
    body: { startDate: dayKey(addGymDays(new Date(), 5)), endDate: dayKey(addGymDays(new Date(), 6)), reason: 'Again' },
  });
  assert.equal(overlap.response.status, 409);
  const checkIn = await request('/attendance/check-in', { method: 'POST', token, body: { memberId: created.data._id } });
  assert.equal(checkIn.data.status, 'frozen');

  // Ending it on its first day gives every day back.
  const ended = await request(
    `/members/${created.data._id}/memberships/${after.memberships[0]._id}/freezes/${after.memberships[0].freezes[0]._id}/end`,
    { method: 'POST', token }
  );
  assert.equal(ended.response.status, 200, JSON.stringify(ended.data));
  const restored = await memberState(created.data._id);
  assert.equal(dayKey(restored.memberships[0].endDate), dayKey(before.memberships[0].endDate));
  assert.equal(dayKey(restored.memberships[1].startDate), dayKey(before.memberships[1].startDate));
  assert.ok(restored.memberships[0].freezes[0].cancelledAt, 'history kept');
  assert.equal((await request('/attendance/check-in', { method: 'POST', token, body: { memberId: created.data._id } })).response.status, 201);
});

test('an unpaid renewal can be cancelled with a reason; a paid one cannot', async () => {
  const token = await registerOwner();
  const plan = await createPlan(token);
  const created = await addMember(token, { planId: plan._id, amountPaid: 0 });
  const membershipId = created.data.currentMembership;
  assert.equal((await request(`/members/${created.data._id}/memberships/${membershipId}/cancel`, { method: 'POST', token, body: {} })).response.status, 400);
  const cancelled = await request(`/members/${created.data._id}/memberships/${membershipId}/cancel`, { method: 'POST', token, body: { reason: 'Changed mind' } });
  assert.equal(cancelled.response.status, 200);
  assert.equal(cancelled.data.status, 'cancelled');
  assert.equal((await request('/payments/outstanding', { token })).data.items.length, 0);

  const paid = await addMember(token, { planId: plan._id, amountPaid: 1000, method: 'cash', membershipStartDate: dayKey(addGymDays(new Date(), 3)) });
  const refused = await request(`/members/${paid.data._id}/memberships/${paid.data.currentMembership}/cancel`, { method: 'POST', token, body: { reason: 'x y z' } });
  assert.equal(refused.response.status, 409);
});

test('plan validation returns clear 400 errors instead of raw server errors', async () => {
  const token = await registerOwner();
  for (const body of [
    { name: 'Neg', durationDays: 30, pricePkr: -1 },
    { name: 'Zero days', durationDays: 0, pricePkr: 100 },
    { name: 'Fraction', durationDays: 1.5, pricePkr: 100 },
    { name: '', durationDays: 30, pricePkr: 100 },
    { name: 'Text price', durationDays: 30, pricePkr: 'abc' },
  ]) {
    const res = await request('/plans', { method: 'POST', token, body });
    assert.equal(res.response.status, 400, JSON.stringify(body));
    assert.ok(res.data.message.length > 10);
  }
  const plan = await createPlan(token);
  assert.equal((await request(`/plans/${plan._id}`, { method: 'PATCH', token, body: { pricePkr: -5 } })).response.status, 400);
});

test('a part payment shows the membership\'s current status: it leaves the Partial tab once the rest is paid', async () => {
  const token = await registerOwner();
  const plan = await createPlan(token);
  const member = await addMember(token, { planId: plan._id, amountPaid: 1500, method: 'cash' });
  const inTab = async (status) => (await request(`/payments?status=${status}`, { token })).data.items.filter((p) => p.member._id === member.data._id);

  let partialTab = await inTab('partial');
  assert.equal(partialTab.length, 1);
  assert.equal(partialTab[0].currentStatus, 'partial');
  assert.equal((await inTab('paid')).length, 0);

  const rest = await request('/payments', {
    method: 'POST',
    token,
    body: { memberId: member.data._id, amountPaid: plan.pricePkr - 1500, method: 'cash', idempotencyKey: randomUUID() },
  });
  assert.equal(rest.response.status, 201, JSON.stringify(rest.data));

  assert.equal((await inTab('partial')).length, 0, 'no longer listed as partial');
  const paidTab = await inTab('paid');
  assert.equal(paidTab.length, 2);
  assert.ok(paidTab.every((p) => p.currentStatus === 'paid'));
  const all = await inTab('all');
  assert.deepEqual(all.map((p) => p.currentStatus), ['paid', 'paid']);
  // The record of what each payment was at the time is kept.
  assert.deepEqual(all.map((p) => p.status).sort(), ['paid', 'partial']);

  // Voiding the second payment puts the first back to partial automatically.
  const second = all.find((p) => p.status === 'paid');
  const voided = await request(`/payments/${second._id}/void`, { method: 'POST', token, body: { reason: 'Entered by mistake' } });
  assert.equal(voided.response.status, 200, JSON.stringify(voided.data));
  partialTab = await inTab('partial');
  assert.equal(partialTab.length, 1);
  assert.equal(partialTab[0].currentStatus, 'partial');
});

test('Pending tab lists memberships with nothing paid yet, and they leave it once paid', async () => {
  const token = await registerOwner();
  const plan = await createPlan(token);
  const unpaid = await addMember(token, { planId: plan._id, amountPaid: 0 });
  const partly = await addMember(token, { planId: plan._id, amountPaid: 1000, method: 'cash' });

  let pending = await request('/payments?status=pending', { token });
  assert.equal(pending.response.status, 200);
  const row = pending.data.items.find((i) => i.member._id === unpaid.data._id);
  assert.ok(row, 'the unpaid member is listed');
  assert.equal(row.kind, 'unpaid');
  assert.equal(row.amountPaid, 0);
  assert.equal(row.amountDue, plan.pricePkr);
  assert.equal(row.membershipStatus, 'pending_payment');
  assert.ok(!pending.data.items.some((i) => i.member._id === partly.data._id), 'part-paid members are under Partial');

  // Search works on the Pending tab too.
  const found = await request(`/payments?status=pending&q=${encodeURIComponent(unpaid.data.memberCode)}`, { token });
  assert.deepEqual(found.data.items.map((i) => i.member._id), [unpaid.data._id]);

  // Recording a payment against the listed membership moves it out of Pending.
  const paid = await request('/payments', {
    method: 'POST',
    token,
    body: { membershipId: row.membershipId, amountPaid: 1000, method: 'cash', idempotencyKey: randomUUID() },
  });
  assert.equal(paid.response.status, 201, JSON.stringify(paid.data));
  pending = await request('/payments?status=pending', { token });
  assert.ok(!pending.data.items.some((i) => i.member._id === unpaid.data._id));
  const partial = await request('/payments?status=partial', { token });
  assert.ok(partial.data.items.some((i) => i.member._id === unpaid.data._id));
});
