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
const TEST_DB_NAME = 'gymsmart_features_test';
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
const { FollowUp, Gym, GymInquiry, Notification, OutboundMessage, User } = await import('../src/models/index.js');
const { runDailyJobs, runDailyJobsForGym } = await import('../src/services/dailyJobs.js');

async function rawRequest(path, token) {
  const response = await fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return { response, text: await response.text() };
}

test('changing a password signs out other sessions but keeps the current one', async () => {
  const owner = await registerOwnerFull();
  const oldToken = owner.token;
  const changed = await request('/settings/password', {
    method: 'POST',
    token: oldToken,
    body: { currentPassword: 'Password123!', newPassword: 'NewPassword456!' },
  });
  assert.equal(changed.response.status, 200);
  assert.ok(changed.data.token);
  assert.equal((await request('/auth/me', { token: oldToken })).response.status, 401);
  assert.equal((await request('/auth/me', { token: changed.data.token })).response.status, 200);

  // An owner resetting a staff password ends that staff member's sessions too.
  const staffToken = await createStaff(changed.data.token, { members: true });
  const staffUser = await User.findOne({ role: 'staff', gym: owner.gym._id });
  await request(`/staff/${staffUser._id}`, { method: 'PATCH', token: changed.data.token, body: { password: 'Another789!' } });
  assert.equal((await request('/members', { token: staffToken })).response.status, 401);

  // Tokens issued before token versions existed (no tv claim) still work for unchanged accounts.
  const jwt = (await import('jsonwebtoken')).default;
  const fresh = await registerOwnerFull();
  const legacy = jwt.sign({ sub: fresh.user._id || fresh.user.id, gym: fresh.gym._id, role: 'owner' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  assert.equal((await request('/auth/me', { token: legacy })).response.status, 200);
});

test('daily job: drafts reminders for 3/7-day expiries once, respects notification preferences, and needs approval', async () => {
  const owner = await registerOwnerFull();
  const token = owner.token;
  const plan = await createPlan(token, { durationDays: 30 });
  const soon = await addMember(token, { fullName: 'Soon Expiring', planId: plan._id, amountPaid: 3000, method: 'cash', membershipStartDate: dayKey(addGymDays(new Date(), -28)) });
  const week = await addMember(token, { fullName: 'Week Expiring', planId: plan._id, amountPaid: 3000, method: 'cash', membershipStartDate: dayKey(addGymDays(new Date(), -24)) });
  await addMember(token, { fullName: 'Far Expiry', planId: plan._id, amountPaid: 3000, method: 'cash' });
  await addMember(token, { fullName: 'Owes money', planId: plan._id, amountPaid: 1000, method: 'cash' });

  const first = await runDailyJobs();
  assert.equal(first.gyms >= 1, true);
  const drafts = await FollowUp.find({ gym: owner.gym._id }).sort({ createdAt: 1 });
  assert.deepEqual(drafts.map((d) => d.member.toString()).sort(), [soon.data._id, week.data._id].sort());
  assert.ok(drafts.every((d) => d.status === 'draft' && d.autoKey), 'drafts only — nothing is sent');
  assert.match(drafts[0].generatedMessage, /expires on/);
  assert.equal(await OutboundMessage.countDocuments({ gym: owner.gym._id }), 0);

  // Running again (same day, or the manual button) never duplicates.
  assert.equal((await runDailyJobs()).gyms, 0);
  const manual = await request('/renewals/run-expiry-check', { method: 'POST', token });
  assert.equal(manual.response.status, 200);
  assert.equal(manual.data.created, 0);
  assert.equal(await FollowUp.countDocuments({ gym: owner.gym._id }), 2);

  const notes = await request('/notifications', { token });
  const types = notes.data.items.map((n) => n.type).sort();
  assert.ok(types.includes('expiry') && types.includes('payment'));
  assert.equal(types.includes('attendance'), false, 'attendance digest is off by default');

  // Turning payment alerts off stops payment notifications.
  await Notification.deleteMany({ gym: owner.gym._id });
  await request('/settings/gym', { method: 'PATCH', token, body: { notificationPrefs: { paymentAlerts: false, attendanceDigest: true } } });
  await runDailyJobsForGym(owner.gym._id);
  const after = (await request('/notifications', { token })).data.items.map((n) => n.type);
  assert.equal(after.includes('payment'), false);
  assert.ok(after.includes('attendance'));
  assert.equal((await request('/settings/gym', { method: 'PATCH', token, body: { notificationPrefs: { bogus: true } } })).response.status, 400);

  // Staff only see notifications for permissions they hold; read state is per user.
  const staff = await createStaff(token, { attendance: true });
  const staffView = (await request('/notifications', { token: staff })).data.items;
  assert.ok(staffView.every((n) => ['', 'attendance'].includes(n.permission)));
  await request('/notifications/read-all', { method: 'POST', token: staff });
  assert.equal((await request('/notifications', { token: staff })).data.unread, 0);
  assert.ok((await request('/notifications', { token })).data.unread > 0);
});

test('finance report separates membership and POS revenue, excludes voids, includes expenses, and exports CSV', async () => {
  const owner = await registerOwnerFull();
  const token = owner.token;
  const plan = await createPlan(token);
  await addMember(token, { planId: plan._id, amountPaid: 3000, method: 'cash' });
  await addMember(token, { planId: plan._id, amountPaid: 2000, method: 'jazzcash' });
  const voidMe = await addMember(token, { planId: plan._id, amountPaid: 3000, method: 'bank_transfer' });
  const voidPayment = await Payment.findOne({ member: voidMe.data._id });
  await request(`/payments/${voidPayment._id}/void`, { method: 'POST', token, body: { reason: 'Wrong member' } });

  const product = await request('/pos/products', { method: 'POST', token, body: { name: 'Water', category: 'drinks', pricePkr: 100, stockQty: 10 } });
  const sale = await request('/pos/sales', { method: 'POST', token, body: { items: [{ productId: product.data._id, quantity: 3 }], paymentMethod: 'cash' } });
  assert.equal(sale.response.status, 201, JSON.stringify(sale.data));

  const staff = await createStaff(token, { payments: true });
  assert.equal((await request('/expenses', { method: 'POST', token: staff, body: { category: 'rent', amountPkr: 1500, description: 'Shop rent' } })).response.status, 201);
  const bad = await request('/expenses', { method: 'POST', token, body: { category: 'party', amountPkr: 10 } });
  assert.equal(bad.response.status, 400);
  const elec = await request('/expenses', { method: 'POST', token, body: { category: 'electricity', amountPkr: 700 } });
  assert.equal((await request(`/expenses/${elec.data._id}/void`, { method: 'POST', token: staff, body: { reason: 'dup' } })).response.status, 403);
  assert.equal((await request(`/expenses/${elec.data._id}/void`, { method: 'POST', token, body: { reason: 'Duplicate bill' } })).response.status, 200);

  const report = await request('/reports/finance', { token });
  assert.equal(report.response.status, 200, JSON.stringify(report.data));
  assert.equal(report.data.membership.collected, 5000);
  assert.equal(report.data.pos.revenue, 300);
  assert.equal(report.data.revenue, 5300);
  assert.equal(report.data.expenses.total, 1500);
  assert.equal(report.data.expenses.byCategory.rent, 1500);
  assert.equal(report.data.net, 3800);
  assert.equal(report.data.byGroup.cash, 3300);
  assert.equal(report.data.byGroup.digital, 2000);
  assert.equal(report.data.byGroup.bank, 0);
  assert.equal(report.data.daily.at(-1).membership, 5000);
  assert.equal((await request('/reports/finance?from=2026-13-01', { token })).response.status, 400);
  assert.equal((await request('/reports/finance', { token: staff })).response.status, 403, 'reports permission needed');

  const csv = await rawRequest('/exports/finance.csv', token);
  assert.equal(csv.response.status, 200);
  assert.match(csv.response.headers.get('content-type'), /text\/csv/);
  assert.match(csv.text, /TOTAL,5000,300,5300,1500,3800/);
  const payments = await rawRequest('/exports/payments.csv', token);
  assert.match(payments.text, /RCP-\d{6}/);
  assert.match(payments.text, /,void,Wrong member,/);
});

test('CSV exports respect permissions and gym isolation and neutralise formulas', async () => {
  const gymA = await registerOwnerFull();
  const gymB = await registerOwnerFull();
  await addMember(gymA.token, { fullName: '=HYPERLINK("http://evil")' });
  await addMember(gymB.token, { fullName: 'Other Gym Person' });
  const csv = await rawRequest('/exports/members.csv', gymA.token);
  assert.equal(csv.response.status, 200);
  assert.match(csv.text, /'=HYPERLINK/);
  assert.equal(csv.text.includes('Other Gym Person'), false);
  const staff = await createStaff(gymA.token, { attendance: true, members: false, renewals: false });
  assert.equal((await rawRequest('/exports/members.csv', staff)).response.status, 403);
  assert.equal((await rawRequest('/exports/attendance.csv', staff)).response.status, 200);
  assert.equal((await rawRequest('/exports/payments.csv', staff)).response.status, 403);
});

test('inquiries track follow-ups and convert to a member exactly once without duplicate phones', async () => {
  const owner = await registerOwnerFull();
  const token = owner.token;
  const plan = await createPlan(token);
  await Gym.updateOne({ _id: owner.gym._id }, { $set: { publicEnabled: true } });
  const slug = (await Gym.findById(owner.gym._id)).slug;
  const submitted = await request(`/public/gyms/${slug}/inquiries`, {
    method: 'POST',
    body: { name: 'Hamza Lead', phone: '0333-1112223', email: 'hamza@example.test', message: 'I want to join next week' },
  });
  assert.equal(submitted.response.status, 201, JSON.stringify(submitted.data));
  const inquiryId = submitted.data._id || (await GymInquiry.findOne({ gym: owner.gym._id }))._id;

  const followUp = await request(`/inquiries/${inquiryId}`, { method: 'PATCH', token, body: { status: 'contacted', followUpDate: dayKey(addGymDays(new Date(), 2)), notes: 'Call after 6pm' } });
  assert.equal(followUp.response.status, 200, JSON.stringify(followUp.data));
  assert.equal(followUp.data.notes, 'Call after 6pm');
  assert.ok(followUp.data.followUpDate);

  const converted = await Promise.all([
    request(`/inquiries/${inquiryId}/convert`, { method: 'POST', token, body: { planId: plan._id, amountPaid: 3000, method: 'cash' } }),
    request(`/inquiries/${inquiryId}/convert`, { method: 'POST', token, body: { planId: plan._id, amountPaid: 3000, method: 'cash' } }),
  ]);
  assert.deepEqual(converted.map((r) => r.response.status).sort(), [201, 409]);
  const ok = converted.find((r) => r.response.status === 201).data;
  assert.equal(ok.member.fullName, 'Hamza Lead');
  assert.equal(ok.member.membershipStatus, 'active');
  assert.equal(ok.inquiry.status, 'converted');
  assert.equal(await Member.countDocuments({ gym: owner.gym._id, fullName: 'Hamza Lead' }), 1);

  // A second inquiry from the same phone cannot create a duplicate member.
  const again = await request(`/public/gyms/${slug}/inquiries`, { method: 'POST', body: { name: 'Hamza Again', phone: '03331112223', email: 'hamza2@example.test', message: 'Me again please' } });
  const againId = again.data._id || (await GymInquiry.findOne({ gym: owner.gym._id, name: 'Hamza Again' }))._id;
  const dup = await request(`/inquiries/${againId}/convert`, { method: 'POST', token, body: {} });
  assert.equal(dup.response.status, 409);
  assert.notEqual((await GymInquiry.findById(againId)).status, 'converted', 'released after a failed conversion');

  // The public form requires a valid email; phone is optional.
  for (const body of [
    { name: 'No Email', phone: '0333-0000001', message: 'Hi' },
    { name: 'Bad Email', email: 'not-an-email', message: 'Hi' },
    { name: 'Bad Phone', email: 'ok@example.test', phone: 'call me', message: 'Hi' },
    { name: 'No Message', email: 'ok@example.test' },
  ]) {
    const rejected = await request(`/public/gyms/${slug}/inquiries`, { method: 'POST', body });
    assert.equal(rejected.response.status, 400, body.name);
  }
  const emailOnly = await request(`/public/gyms/${slug}/inquiries`, {
    method: 'POST',
    body: { name: 'Email Only', email: 'Email.Only@Example.test', message: 'Ladies timings?' },
  });
  assert.equal(emailOnly.response.status, 201, JSON.stringify(emailOnly.data));
  const stored = await GymInquiry.findOne({ gym: owner.gym._id, name: 'Email Only' });
  assert.equal(stored.email, 'email.only@example.test');
  assert.equal(stored.phone, '');

  // Converting an inquiry without a phone needs one from staff; the number entered is used.
  const noPhone = await request(`/inquiries/${stored._id}/convert`, { method: 'POST', token, body: {} });
  assert.equal(noPhone.response.status, 400);
  assert.equal((await GymInquiry.findById(stored._id)).status, 'new', 'released after the refusal');
  const withPhone = await request(`/inquiries/${stored._id}/convert`, { method: 'POST', token, body: { phone: '0345-5556667' } });
  assert.equal(withPhone.response.status, 201, JSON.stringify(withPhone.data));
  assert.equal(withPhone.data.member.phone, '0345-5556667');
  assert.equal(withPhone.data.member.email, 'email.only@example.test');
});

test('assistant searches real members, respects permissions, and never sees other gyms', async () => {
  const { setGeminiModelFactory: setFactory } = await import('../src/services/gemini.js');
  const prompts = [];
  setFactory(() => ({ generateContent: async (p) => { prompts.push(String(p)); return { response: { text: () => 'Answer from facts.' } }; } }));
  const owner = await registerOwnerFull();
  const other = await registerOwnerFull();
  const plan = await createPlan(owner.token);
  const ali = await addMember(owner.token, { fullName: 'Ali Raza', planId: plan._id, amountPaid: 3000, method: 'cash' });
  await addMember(other.token, { fullName: 'Ali Imposter' });

  const byName = await request('/ai/chat', { method: 'POST', token: owner.token, body: { message: 'Find Ali Raza' } });
  assert.equal(byName.response.status, 200, JSON.stringify(byName.data));
  assert.equal(byName.data.tool, 'search_members');
  assert.equal(byName.data.facts.count, 1);
  assert.equal(byName.data.facts.members[0].code, ali.data.memberCode);
  assert.equal(byName.data.facts.members[0].status, 'active');
  assert.doesNotMatch(prompts.at(-1), /Imposter/);

  const byCode = await request('/ai/chat', { method: 'POST', token: owner.token, body: { message: `details of ${ali.data.memberCode.toLowerCase()}` } });
  assert.equal(byCode.data.facts.members[0].name, 'Ali Raza');
  const none = await request('/ai/chat', { method: 'POST', token: owner.token, body: { message: 'find Zebunnisa' } });
  assert.equal(none.data.facts.count, 0);

  const inactive = await request('/ai/chat', { method: 'POST', token: owner.token, body: { message: 'Which members are inactive?' } });
  assert.equal(inactive.data.tool, 'get_inactive_members');
  const finance = await request('/ai/chat', { method: 'POST', token: owner.token, body: { message: 'show expenses and profit this month' } });
  assert.equal(finance.data.tool, 'get_finance_summary');
  assert.equal(finance.data.facts.membershipCollectedPkr, 3000);

  const aiOnly = await createStaff(owner.token, { ai: true, members: false });
  assert.equal((await request('/ai/chat', { method: 'POST', token: aiOnly, body: { message: 'find Ali' } })).response.status, 403);
  assert.equal((await request('/ai/chat', { method: 'POST', token: aiOnly, body: { message: 'show profit' } })).response.status, 403);
  const withMembers = await createStaff(owner.token, { ai: true, members: true });
  const staffSearch = await request('/ai/chat', { method: 'POST', token: withMembers, body: { message: 'find Ali' } });
  assert.equal(staffSearch.response.status, 200);
  assert.equal('paymentStatus' in staffSearch.data.facts.members[0], false, 'no finance fields without permission');
  setFactory(null);
});

test('insights return calculated retention lists separately from AI recommendations', async () => {
  const token = await registerOwner();
  const plan = await createPlan(token);
  const absent = await addMember(token, { fullName: 'Long Absent', planId: plan._id, amountPaid: 3000, method: 'cash', membershipStartDate: dayKey(addGymDays(new Date(), -20)) });
  await addMember(token, { fullName: 'New Joiner', planId: plan._id, amountPaid: 3000, method: 'cash' });
  await addMember(token, { fullName: 'Partial Payer', planId: plan._id, amountPaid: 500, method: 'cash' });
  const insights = await request('/ai/insights', { token });
  assert.equal(insights.response.status, 200, JSON.stringify(insights.data));
  assert.equal(insights.data.recommendations, null, 'no Gemini in tests: no AI section');
  assert.equal(insights.data.retention.counts.inactive14, 1);
  assert.equal(insights.data.retention.inactive14[0].code, absent.data.memberCode);
  assert.equal(insights.data.retention.unpaid[0].outstanding, 2500);
  assert.ok(insights.data.retention.actions.some((a) => /14\+ days/.test(a)));
});

test('a stuck queued reminder that never reached WhatsApp can be cancelled with a reason; history is kept', async () => {
  const owner = await registerOwnerFull();
  const token = owner.token;
  const plan = await createPlan(token);
  const member = await addMember(token, { planId: plan._id, amountPaid: 3000, method: 'cash' });
  const followUp = await FollowUp.create({ gym: owner.gym._id, member: member.data._id, generatedMessage: 'Renew please', editedMessage: 'Renew please', status: 'queued' });
  const outbound = await OutboundMessage.create({
    gym: owner.gym._id,
    followUp: followUp._id,
    member: member.data._id,
    messageContent: 'Renew please',
    idempotencyKey: randomUUID(),
    n8nEventCreatedAt: new Date(),
    status: 'queued',
  });
  assert.equal((await request(`/renewals/outbox/${outbound._id}/cancel`, { method: 'POST', token, body: {} })).response.status, 400);
  const cancelled = await request(`/renewals/outbox/${outbound._id}/cancel`, { method: 'POST', token, body: { reason: 'Stuck since December test' } });
  assert.equal(cancelled.response.status, 200, JSON.stringify(cancelled.data));
  assert.equal(cancelled.data.status, 'cancelled');
  assert.equal(cancelled.data.operatorHistory.at(-1).action, 'cancelled');
  assert.equal((await FollowUp.findById(followUp._id)).status, 'cancelled');
  assert.equal((await request(`/renewals/outbox/${outbound._id}/cancel`, { method: 'POST', token, body: { reason: 'again' } })).response.status, 409);

  const sentFollowUp = await FollowUp.create({ gym: owner.gym._id, member: member.data._id, generatedMessage: 'x', status: 'sent' });
  const sent = await OutboundMessage.create({ gym: owner.gym._id, followUp: sentFollowUp._id, member: member.data._id, messageContent: 'x', idempotencyKey: randomUUID(), n8nEventCreatedAt: new Date(), status: 'sent', providerMessageId: 'true_1@c.us_X', sentAt: new Date() });
  assert.equal((await request(`/renewals/outbox/${sent._id}/cancel`, { method: 'POST', token, body: { reason: 'nope' } })).response.status, 409);
});

test('member portal hides staff-only notes and a password change signs out other portal sessions', async () => {
  const owner = await registerOwnerFull();
  const token = owner.token;
  const plan = await createPlan(token, { pricePkr: 3000 });
  const created = await addMember(token, {
    fullName: 'Portal Privacy',
    planId: plan._id,
    amountPaid: 1000,
    method: 'cash',
    discountPkr: 500,
    discountReason: 'Owner friend discount',
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  const member = created.data;
  const extra = await request('/payments', { method: 'POST', token, body: { memberId: member._id, amountPaid: 200, method: 'cash', notes: 'Paid at front desk' } });
  assert.equal(extra.response.status, 201, JSON.stringify(extra.data));
  const voided = await request(`/payments/${extra.data._id || extra.data.payment?._id}/void`, { method: 'POST', token, body: { reason: 'Staff typo internal' } });
  assert.equal(voided.response.status, 200, JSON.stringify(voided.data));
  assert.equal(await Payment.countDocuments({ gym: owner.gym._id, voidReason: 'Staff typo internal' }), 1);
  assert.equal(await Membership.countDocuments({ gym: owner.gym._id, discountReason: 'Owner friend discount' }), 1);
  await request(`/members/${member._id}/portal-access`, { method: 'POST', token, body: { portalEnabled: true, password: 'MemberPass123!' } });
  const slug = (await Gym.findById(owner.gym._id)).slug;
  const login = await request('/portal/login', { method: 'POST', body: { gymSlug: slug, identifier: member.memberCode, password: 'MemberPass123!' } });
  assert.equal(login.response.status, 200);
  const memberToken = login.data.token;

  for (const path of ['/portal/me', '/portal/payments', '/portal/renewals']) {
    const res = await request(path, { token: memberToken });
    assert.equal(res.response.status, 200, path);
    const text = JSON.stringify(res.data);
    assert.doesNotMatch(text, /Owner friend discount|Staff typo internal|recordedBy|authorizedBy|voidedBy/, path);
  }
  const payments = await request('/portal/payments', { token: memberToken });
  assert.ok(JSON.stringify(payments.data).includes('Paid at front desk'), 'payment notes remain visible as before');

  // A second device's session ends after a password change; the device that changed it gets a fresh token.
  const second = await request('/portal/login', { method: 'POST', body: { gymSlug: slug, identifier: member.memberCode, password: 'MemberPass123!' } });
  const changed = await request('/portal/password', { method: 'POST', token: memberToken, body: { currentPassword: 'MemberPass123!', newPassword: 'NewMemberPass456!' } });
  assert.equal(changed.response.status, 200, JSON.stringify(changed.data));
  assert.equal((await request('/portal/me', { token: second.data.token })).response.status, 401);
  assert.equal((await request('/portal/me', { token: changed.data.token })).response.status, 200);
});

test('a new gym does not publish the owner login email; a contact email set in Settings is shown', async () => {
  const owner = await registerOwnerFull();
  const gym = await Gym.findById(owner.gym._id);
  assert.equal(gym.email, '');
  await Gym.updateOne({ _id: gym._id }, { $set: { publicEnabled: true } });
  const ownerEmail = (await User.findOne({ gym: gym._id, role: 'owner' })).email;
  const before = await request(`/public/gyms/${gym.slug}`);
  assert.equal(before.response.status, 200, JSON.stringify(before.data));
  assert.equal(JSON.stringify(before.data).includes(ownerEmail), false);

  const set = await request('/settings/gym', { method: 'PATCH', token: owner.token, body: { email: 'frontdesk@gym.test' } });
  assert.equal(set.response.status, 200, JSON.stringify(set.data));
  const after = await request(`/public/gyms/${gym.slug}`);
  assert.ok(JSON.stringify(after.data).includes('frontdesk@gym.test'));
});

test('member portal explains frozen, unpaid and not-yet-started memberships and returns receipt details', async () => {
  const owner = await registerOwnerFull();
  const token = owner.token;
  const plan = await createPlan(token, { pricePkr: 3000, durationDays: 30 });
  const slug = (await Gym.findById(owner.gym._id)).slug;
  async function portalFor(fields) {
    const created = await addMember(token, { planId: plan._id, method: 'cash', ...fields });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    await request(`/members/${created.data._id}/portal-access`, { method: 'POST', token, body: { portalEnabled: true, password: 'MemberPass123!' } });
    const login = await request('/portal/login', { method: 'POST', body: { gymSlug: slug, identifier: created.data.memberCode, password: 'MemberPass123!' } });
    assert.equal(login.response.status, 200);
    return { member: created.data, memberToken: login.data.token };
  }

  const unpaid = await portalFor({ amountPaid: 0 });
  const unpaidMe = await request('/portal/me', { token: unpaid.memberToken });
  assert.equal(unpaidMe.data.expiryAlert.level, 'pending');
  assert.match(unpaidMe.data.expiryAlert.message, /awaiting payment of PKR 3,000/);

  const later = await portalFor({ amountPaid: 3000, membershipStartDate: dayKey(addGymDays(new Date(), 5)) });
  const laterMe = await request('/portal/me', { token: later.memberToken });
  assert.equal(laterMe.data.expiryAlert.level, 'scheduled');
  assert.match(laterMe.data.expiryAlert.message, /starts on/);

  const frozen = await portalFor({ amountPaid: 3000 });
  const freeze = await request(`/members/${frozen.member._id}/freeze`, {
    method: 'POST',
    token,
    body: { startDate: dayKey(new Date()), endDate: dayKey(addGymDays(new Date(), 3)), reason: 'Private medical reason' },
  });
  assert.equal(freeze.response.status, 201, JSON.stringify(freeze.data));
  const frozenMe = await request('/portal/me', { token: frozen.memberToken });
  assert.equal(frozenMe.data.expiryAlert.level, 'frozen');
  assert.match(frozenMe.data.expiryAlert.message, /frozen from .* now ends on/);
  assert.equal(JSON.stringify(frozenMe.data).includes('Private medical reason'), false, 'freeze reason stays staff-only');
  const freezes = frozenMe.data.membershipBalances[0].membership.freezes;
  assert.equal(freezes.length, 1);
  assert.equal(freezes[0].days, 4);

  // Receipt details: receipt number and the membership's period and balance, no staff-only fields.
  const receipt = frozenMe.data.payments[0];
  assert.match(receipt.receiptNo, /^RCP-\d{6}$/);
  assert.ok(receipt.membership.startDate && receipt.membership.endDate);
  assert.equal(receipt.membership.paidTotalMinor, 300000);
  assert.equal('recordedBy' in receipt, false);
  const portalPayments = await request('/portal/payments', { token: frozen.memberToken });
  assert.equal(portalPayments.data.payments[0].membership.paidTotalMinor, 300000);

  // An active member with nothing special keeps the normal message.
  const normal = await portalFor({ amountPaid: 3000 });
  assert.equal((await request('/portal/me', { token: normal.memberToken })).data.expiryAlert.level, 'ok');
});
