import bcrypt from 'bcryptjs';
import {
  ChatwootContact,
  ChatwootConversation,
  ChatwootMessage,
  ChatwootInboundSyncJob,
  ChatwootSyncJob,
  CustomerMessage,
  Gym,
  Member,
  Membership,
  MembershipPlan,
  Payment,
  Attendance,
  FollowUp,
  OutboundMessage,
  RenewalRequest,
} from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { escapeRegex, parsePagination } from '../middleware/validate.js';
import { assertPhoneAvailable } from '../utils/memberPhone.js';
import { startOfGymDay } from '../utils/dates.js';
import { logActivity } from '../services/activity.js';
import { deleteMemberTrainingRecords, releaseArchivedMember } from '../services/trainers.js';
import { buildMembershipBalances } from '../services/paymentLedger.js';
import {
  cancelMembership,
  checkInEligibility,
  createMembershipForMember,
  endFreeze,
  freezeMembership,
  nextMemberCode,
  refreshMemberMemberships,
  resolveMembershipTerms,
  syncExpiredMemberships,
} from '../services/membershipService.js';
import { notify } from '../services/notifications.js';
import { deleteChatwootContactsForMember } from '../services/chatwoot.js';
import {
  listCustomerMessages,
  notifyCustomer,
  portalAccessMessage,
  renewalConfirmationMessage,
  welcomeMessage,
} from '../services/customerMessages.js';

const GYM_CONTACT_FIELDS = 'name phone whatsappNumber address city openingHours';

// Staff can untick "notify the member" in the form; otherwise members are always told.
function shouldNotify(body = {}) {
  return body.notifyMember !== false && body.sendWelcome !== false;
}

// Complimentary / discount / credit options for a new membership (validated in the service).
function specialTerms(body = {}) {
  return {
    complimentary: body.complimentary === true,
    complimentaryReason: body.complimentaryReason,
    discountPkr: body.discountPkr,
    discountReason: body.discountReason,
    activateOnCredit: body.activateOnCredit === true,
    creditReason: body.creditReason,
  };
}

export const listMembers = asyncHandler(async (req, res) => {
  await syncExpiredMemberships(req.gymId);
  const {
    q = '',
    status,
    planId,
  } = req.query;
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 10 });

  const filter = { gym: req.gymId, membershipStatus: { $ne: 'archived' } };
  if (status === 'archived') {
    filter.membershipStatus = 'archived';
  } else if (status && status !== 'all') {
    filter.membershipStatus = status;
  }
  if (planId) filter.currentPlan = planId;
  if (q) {
    const safeQ = escapeRegex(q);
    filter.$or = [
      { fullName: { $regex: safeQ, $options: 'i' } },
      { phone: { $regex: safeQ, $options: 'i' } },
      { email: { $regex: safeQ, $options: 'i' } },
      { memberCode: { $regex: safeQ, $options: 'i' } },
    ];
  }

  const [items, total] = await Promise.all([
    Member.find(filter)
      .populate('currentPlan', 'name durationDays pricePkr')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    Member.countDocuments(filter),
  ]);

  const membershipIds = items.map((member) => member.currentMembership).filter(Boolean);
  if (membershipIds.length) {
    const [memberships, payments] = await Promise.all([
      Membership.find({ gym: req.gymId, _id: { $in: membershipIds } }),
      Payment.find({ gym: req.gymId, membership: { $in: membershipIds } }).select(
        'membership amountPaid voidedAt'
      ),
    ]);
    const balances = buildMembershipBalances(memberships, payments);
    const statusByMembership = new Map(
      balances.map((balance) => [balance.membershipId.toString(), balance.status])
    );
    for (const member of items) {
      const currentId = member.currentMembership?.toString();
      if (currentId && statusByMembership.has(currentId)) {
        member.paymentStatus = statusByMembership.get(currentId);
      }
    }
  }

  res.json({
    items,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
  });
});

export const getMember = asyncHandler(async (req, res) => {
  const member = await Member.findOne({ _id: req.params.id, gym: req.gymId })
    .populate('currentPlan')
    .populate('currentMembership');
  if (!member) throw new AppError('Member not found', 404);

  const [memberships, payments, attendance] = await Promise.all([
    Membership.find({ gym: req.gymId, member: member._id })
      .populate('plan', 'name durationDays pricePkr')
      .sort({ startDate: -1 }),
    Payment.find({ gym: req.gymId, member: member._id }).sort({ paidAt: -1 }),
    Attendance.find({ gym: req.gymId, member: member._id }).sort({ checkInAt: -1 }).limit(30),
  ]);

  const membershipBalances = buildMembershipBalances(memberships, payments);
  const currentMembershipId =
    member.currentMembership?._id?.toString() || member.currentMembership?.toString();
  const currentBalance = membershipBalances.find(
    (balance) => balance.membershipId.toString() === currentMembershipId
  );
  if (currentBalance) member.paymentStatus = currentBalance.status;

  res.json({ member, memberships, payments, attendance, membershipBalances });
});

export const createMember = asyncHandler(async (req, res) => {
  const populated = await createMemberFromInput(req, req.body || {});
  res.status(201).json({ ...populated.toJSON(), welcome: populated.$locals.welcome || null, portal: populated.$locals.portal || null });
});

/** Create a member (and optionally their first membership) for the signed-in workspace user. */
export async function createMemberFromInput(req, body) {
  const {
    fullName,
    phone,
    email,
    joiningDate,
    planId,
    membershipStartDate,
    amountPaid,
    method,
    photoUrl,
    portalPassword,
  } = body;
  if (!fullName || !phone) throw new AppError('Full name and phone are required', 400);
  if (portalPassword !== undefined && portalPassword !== '' && String(portalPassword).length < 8) {
    throw new AppError('Portal password must be at least 8 characters', 400);
  }

  const gym = await Gym.findById(req.gymId);
  const allowedMethods = gym?.paymentMethods?.length ? gym.paymentMethods : undefined;
  if (planId) {
    // Validate plan, payment and any owner-only terms before creating anything.
    await resolveMembershipTerms({
      gymId: req.gymId,
      planId,
      actor: req.user,
      amountPaid: amountPaid === undefined ? 0 : amountPaid,
      method: method || 'cash',
      allowedMethods,
      ...specialTerms(body),
    });
  }

  await assertPhoneAvailable(req.gymId, phone);
  const memberCode = await nextMemberCode(gym);

  const member = await Member.create({
    gym: req.gymId,
    memberCode,
    fullName,
    phone,
    email: email || '',
    joiningDate: startOfGymDay(joiningDate || new Date()),
    photoUrl: photoUrl || '',
    membershipStatus: 'expired',
    paymentStatus: 'pending',
    portalEnabled: Boolean(portalPassword),
    portalPasswordHash: portalPassword ? await bcrypt.hash(String(portalPassword), 10) : '',
  });

  let first = null;
  if (planId) {
    first = await createMembershipForMember({
      gymId: req.gymId,
      member,
      planId,
      startDate: membershipStartDate || joiningDate || new Date(),
      amountPaid: amountPaid === undefined ? 0 : amountPaid,
      method: method || 'cash',
      allowedMethods,
      actor: req.user,
      ...specialTerms(body),
    });
  }

  await logActivity(req.gymId, req.user._id, 'Added member', 'Member', member._id, {
    fullName,
    memberCode,
  });

  // Put the new member in Chatwoot with the AI agent assigned (the gym computer does it).
  await Member.updateOne(
    { _id: member._id, gym: req.gymId },
    { $set: { 'chatwootOnboarding.status': 'pending', 'chatwootOnboarding.nextAttemptAt': new Date() } }
  );

  // Tell the new member they have joined (WhatsApp from the gym computer, email straight away).
  let welcome = null;
  if (shouldNotify(body)) {
    const gymInfo = await Gym.findById(req.gymId).select(GYM_CONTACT_FIELDS).lean();
    const { subject, text } = welcomeMessage({ gym: gymInfo, member, membership: first?.membership, plan: first?.plan });
    welcome = await notifyCustomer({
      gymId: req.gymId,
      kind: 'welcome',
      memberId: member._id,
      email: member.email,
      phone: member.phone,
      subject,
      text,
      userId: req.user._id,
      dedupeKey: `welcome:${member._id}`,
    });
  }

  // Portal sign-in details when the member was given a portal password.
  let portal = null;
  if (portalPassword && shouldNotify(body)) portal = await sendPortalAccess(req, member, String(portalPassword));

  const created = await Member.findById(member._id).populate('currentPlan');
  if (welcome) created.$locals.welcome = welcome;
  if (portal) created.$locals.portal = portal;
  return created;
}

export const updateMember = asyncHandler(async (req, res) => {
  const member = await Member.findOne({ _id: req.params.id, gym: req.gymId });
  if (!member) throw new AppError('Member not found', 404);

  const { fullName, phone, email, joiningDate, photoUrl } = req.body;
  if (fullName !== undefined) member.fullName = fullName;
  if (phone !== undefined && phone !== member.phone) {
    await assertPhoneAvailable(req.gymId, phone, { excludeMemberId: member._id });
    member.phone = phone;
  }
  if (email !== undefined) member.email = email;
  if (joiningDate !== undefined) member.joiningDate = startOfGymDay(joiningDate);
  if (photoUrl !== undefined) member.photoUrl = photoUrl;
  await member.save();
  await logActivity(req.gymId, req.user._id, 'Updated member', 'Member', member._id);
  res.json(member);
});

export const archiveMember = asyncHandler(async (req, res) => {
  const member = await Member.findOne({ _id: req.params.id, gym: req.gymId });
  if (!member) throw new AppError('Member not found', 404);
  member.membershipStatus = 'archived';
  await member.save();
  const now = new Date();
  await Promise.all([
    FollowUp.updateMany(
      {
        gym: req.gymId,
        member: member._id,
        status: { $in: ['draft', 'approved', 'queued'] },
      },
      {
        $set: {
          status: 'rejected',
          rejectedBy: req.user._id,
          rejectedAt: now,
          lastError: 'member_archived',
        },
      }
    ),
    OutboundMessage.updateMany(
      {
        gym: req.gymId,
        member: member._id,
        status: { $in: ['queued', 'processing'] },
      },
      {
        $set: {
          status: 'failed',
          failedAt: now,
          lastError: 'member_archived',
          n8nDispatchStatus: 'dead_letter',
          n8nDeadLetteredAt: now,
          n8nNextAttemptAt: null,
          n8nLastError: 'member_archived',
        },
      }
    ),
  ]);
  // Archived members keep their training history, but lose their trainer and future sessions.
  await releaseArchivedMember(req.gymId, member._id, req.user._id);
  await logActivity(req.gymId, req.user._id, 'Archived member', 'Member', member._id);
  res.json({ message: 'Member archived', member });
});

export const deleteMember = asyncHandler(async (req, res) => {
  const member = await Member.findOne({ _id: req.params.id, gym: req.gymId });
  if (!member) throw new AppError('Member not found', 404);
  // Financial evidence is never destroyed: members with any payment (including voided or refunded
  // ones) or a membership that had money on it can only be archived.
  const [hasPayments, hasPaidMembership] = await Promise.all([
    Payment.exists({ gym: req.gymId, member: member._id }),
    Membership.exists({ gym: req.gymId, member: member._id, paidTotalMinor: { $gt: 0 } }),
  ]);
  // Only the owner may delete a member with payment records, and only when asking for it explicitly
  // (?includePayments=true): their payments are deleted too and leave the reports.
  const includePayments = req.query.includePayments === 'true';
  if ((hasPayments || hasPaidMembership) && !(includePayments && req.user.role === 'owner')) {
    throw new AppError(
      req.user.role === 'owner'
        ? 'This member has payment records. Confirm deleting the member together with their payment history. Archive the member instead to keep it.'
        : 'This member has payment records and cannot be deleted. Archive the member instead; their payment history is kept.',
      409
    );
  }
  const deletedPayments = hasPayments ? await Payment.countDocuments({ gym: req.gymId, member: member._id }) : 0;
  // Remove the member's Chatwoot contact too (reachable from the gym computer), so adding them again
  // starts a clean contact. Never blocks the delete.
  await deleteChatwootContactsForMember({ gymId: req.gymId, memberId: member._id });
  await Promise.all([
    Payment.deleteMany({ gym: req.gymId, member: member._id }),
    CustomerMessage.deleteMany({ gym: req.gymId, member: member._id }),
    Membership.deleteMany({ gym: req.gymId, member: member._id }),
    Attendance.deleteMany({ gym: req.gymId, member: member._id }),
    FollowUp.deleteMany({ gym: req.gymId, member: member._id }),
    OutboundMessage.deleteMany({ gym: req.gymId, member: member._id }),
    ChatwootContact.deleteMany({ gym: req.gymId, member: member._id }),
    ChatwootConversation.deleteMany({ gym: req.gymId, member: member._id }),
    ChatwootMessage.deleteMany({ gym: req.gymId, member: member._id }),
    ChatwootSyncJob.deleteMany({ gym: req.gymId, member: member._id }),
    ChatwootInboundSyncJob.deleteMany({ gym: req.gymId, member: member._id }),
    RenewalRequest.deleteMany({ gym: req.gymId, member: member._id }),
    deleteMemberTrainingRecords(req.gymId, member._id),
  ]);
  await member.deleteOne();
  await logActivity(req.gymId, req.user._id, 'Deleted member', 'Member', req.params.id, {
    fullName: member.fullName,
    memberCode: member.memberCode,
    ...(deletedPayments ? { deletedPayments } : {}),
  });
  res.json({ message: 'Member deleted', deletedPayments });
});

export const renewMember = asyncHandler(async (req, res) => {
  const member = await Member.findOne({ _id: req.params.id, gym: req.gymId });
  if (!member) throw new AppError('Member not found', 404);
  if (member.membershipStatus === 'archived') {
    throw new AppError('Archived members cannot be renewed', 400);
  }

  const { planId, startDate, amountPaid, method } = req.body;
  if (!planId) throw new AppError('A membership plan is required to renew', 400);

  const gym = await Gym.findById(req.gymId).select('paymentMethods');
  const allowedMethods = gym?.paymentMethods?.length ? gym.paymentMethods : undefined;
  // Without a start date the renewal continues from the current membership's end (no lost days).
  const result = await createMembershipForMember({
    gymId: req.gymId,
    member,
    planId,
    startDate: startDate || undefined,
    amountPaid: amountPaid === undefined ? 0 : amountPaid,
    method: method || 'cash',
    allowedMethods,
    actor: req.user,
    ...specialTerms(req.body),
  });

  await logActivity(req.gymId, req.user._id, 'Renewed membership', 'Member', member._id, {
    status: result.membership.status,
    complimentary: result.membership.complimentary || undefined,
    discountPkr: result.membership.discountPkr || undefined,
    onCredit: result.membership.activatedOnCredit || undefined,
  });
  let notification = null;
  if (shouldNotify(req.body)) {
    const gymInfo = await Gym.findById(req.gymId).select(GYM_CONTACT_FIELDS).lean();
    const { subject, text } = renewalConfirmationMessage({ gym: gymInfo, member, membership: result.membership, plan: result.plan });
    notification = await notifyCustomer({
      gymId: req.gymId,
      kind: 'renewal_confirmation',
      memberId: member._id,
      email: member.email,
      phone: member.phone,
      subject,
      text,
      userId: req.user._id,
      dedupeKey: `renewal_confirmation:${result.membership._id}`,
    });
  }
  res.json({ member, ...result, notification });
});

export const setPortalAccess = asyncHandler(async (req, res) => {
  const member = await Member.findOne({ _id: req.params.id, gym: req.gymId }).select('+portalPasswordHash');
  if (!member) throw new AppError('Member not found', 404);
  if (member.membershipStatus === 'archived') {
    throw new AppError('Archived members cannot access the portal', 400);
  }

  const { portalEnabled, password } = req.body || {};
  if (password !== undefined && password !== '') {
    if (String(password).length < 8) {
      throw new AppError('Portal password must be at least 8 characters', 400);
    }
    member.portalPasswordHash = await bcrypt.hash(String(password), 10);
    member.portalTokenVersion = (member.portalTokenVersion || 0) + 1;
  }
  if (portalEnabled !== undefined) {
    if (portalEnabled && !member.portalPasswordHash) {
      throw new AppError('Set a portal password (at least 8 characters) to enable member portal access', 400);
    }
    member.portalEnabled = Boolean(portalEnabled);
  }

  await member.save();
  await logActivity(req.gymId, req.user._id, 'Updated member portal access', 'Member', member._id, {
    portalEnabled: member.portalEnabled,
  });
  // Send the sign-in details when a password was set and the portal is on (unless turned off).
  const notification =
    member.portalEnabled && password !== undefined && password !== '' && req.body?.sendCredentials !== false
      ? await sendPortalAccess(req, member, String(password))
      : null;
  res.json({
    ok: true,
    portalEnabled: member.portalEnabled,
    hasPassword: Boolean(member.portalPasswordHash),
    notification,
  });
});

/**
 * Email (and, for members added since automations existed, WhatsApp) the member's portal sign-in
 * details. Older records have placeholder phone numbers, so they get email only.
 */
async function sendPortalAccess(req, member, password) {
  const gym = await Gym.findById(req.gymId).select('name slug').lean();
  const fresh = await Member.findById(member._id).select('chatwootOnboarding portalTokenVersion').lean();
  const { subject, text } = portalAccessMessage({ gym, member });
  const isNew = Boolean(fresh?.chatwootOnboarding?.status);
  return notifyCustomer({
    gymId: req.gymId,
    kind: 'portal_access',
    memberId: member._id,
    email: member.email,
    phone: member.phone,
    subject,
    text,
    secret: password,
    userId: req.user._id,
    channels: isNew ? ['email', 'whatsapp'] : ['email'],
    dedupeKey: `portal_access:${member._id}:${fresh?.portalTokenVersion || 0}:${Date.now()}`,
  });
}

export const cancelMemberMembership = asyncHandler(async (req, res) => {
  const member = await Member.findOne({ _id: req.params.id, gym: req.gymId });
  if (!member) throw new AppError('Member not found', 404);
  const membership = await cancelMembership({
    gymId: req.gymId,
    membershipId: req.params.membershipId,
    actor: req.user,
    reason: req.body?.reason,
  });
  if (membership.member.toString() !== member._id.toString()) throw new AppError('Membership not found', 404);
  await logActivity(req.gymId, req.user._id, 'Cancelled membership', 'Membership', membership._id, {
    member: member.fullName,
    reason: membership.cancelReason,
  });
  res.json(membership);
});

export const freezeMemberMembership = asyncHandler(async (req, res) => {
  const member = await Member.findOne({ _id: req.params.id, gym: req.gymId });
  if (!member || member.membershipStatus === 'archived') throw new AppError('Member not found', 404);
  const { startDate, endDate, reason } = req.body || {};
  const membership = await freezeMembership({
    gymId: req.gymId,
    memberId: member._id,
    startDate,
    endDate,
    reason,
    actor: req.user,
  });
  const freeze = membership.freezes.at(-1);
  await logActivity(req.gymId, req.user._id, 'Froze membership', 'Membership', membership._id, {
    member: member.fullName,
    days: freeze.days,
    reason: freeze.reason,
  });
  res.status(201).json(membership);
});

export const endMemberFreeze = asyncHandler(async (req, res) => {
  const member = await Member.findOne({ _id: req.params.id, gym: req.gymId });
  if (!member) throw new AppError('Member not found', 404);
  const membership = await endFreeze({
    gymId: req.gymId,
    memberId: member._id,
    membershipId: req.params.membershipId,
    freezeId: req.params.freezeId,
  });
  await logActivity(req.gymId, req.user._id, 'Ended membership freeze', 'Membership', membership._id, {
    member: member.fullName,
  });
  res.json(membership);
});

export const memberEligibility = asyncHandler(async (req, res) => {
  const member = await Member.findOne({ _id: req.params.id, gym: req.gymId });
  if (!member) throw new AppError('Member not found', 404);
  const result = await checkInEligibility(req.gymId, member);
  res.json({ allowed: result.allowed, status: result.status, message: result.message || '', warnings: result.warnings || [] });
});

/** Notifications sent to this member (welcome, receipts, renewal confirmations), newest last. */
export const getMemberMessages = asyncHandler(async (req, res) => {
  const member = await Member.findOne({ _id: req.params.id, gym: req.gymId }).select('_id');
  if (!member) throw new AppError('Member not found', 404);
  res.json(await listCustomerMessages({ gymId: req.gymId, memberId: member._id }));
});
