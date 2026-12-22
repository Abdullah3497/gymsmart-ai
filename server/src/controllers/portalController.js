import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import {
  Attendance,
  Gym,
  Member,
  Membership,
  MembershipPlan,
  Payment,
  RenewalRequest,
} from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { sanitizeMember, signMemberToken } from '../middleware/auth.js';
import { escapeRegex } from '../middleware/validate.js';
import { assertPhoneAvailable } from '../utils/memberPhone.js';
import { activeFreeze, syncExpiredMemberships } from '../services/membershipService.js';
import { notify } from '../services/notifications.js';
import { buildMembershipBalances, PAYMENT_METHODS } from '../services/paymentLedger.js';
import { startOfGymDay } from '../utils/dates.js';
import { memberTrainingForPortal } from '../services/trainers.js';

// Staff-only fields (reasons, who authorised or recorded something, internal notes) never go to members.
const PORTAL_MEMBERSHIP_FIELDS =
  '-authorizedBy -cancelledBy -cancelReason -creditReason -complimentaryReason -discountReason -freezes.createdBy -freezes.reason';
const PORTAL_PAYMENT_FIELDS = '-recordedBy -voidedBy -voidReason -idempotencyKey';

function publicGymForPortal(gym) {
  return {
    _id: gym._id,
    name: gym.name,
    slug: gym.slug,
    phone: gym.phone || '',
    whatsappNumber: gym.whatsappNumber || gym.phone || '',
    email: gym.email || '',
    address: gym.address || '',
    city: gym.city || '',
    openingHours: gym.openingHours || '',
    logoUrl: gym.logoUrl || '',
    paymentMethods: gym.paymentMethods?.length ? gym.paymentMethods : PAYMENT_METHODS,
  };
}

const portalDate = (d) =>
  new Date(d).toLocaleDateString('en-PK', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Karachi' });

/**
 * The banner at the top of the member portal. Explains frozen, unpaid and not-yet-started
 * memberships (and why check-in is blocked), then falls back to the expiry countdown.
 */
export function buildPortalAlert(member, memberships = [], currentBalance = null, today = startOfGymDay()) {
  const open = memberships.filter((m) => m.status !== 'cancelled');
  const active = open.find((m) => m.status === 'active');
  const freeze = active && activeFreeze(active, today);
  if (freeze) {
    return {
      level: 'frozen',
      daysRemaining: null,
      message: `Your membership is frozen from ${portalDate(freeze.startDate)} to ${portalDate(freeze.endDate)}. Check-in is paused, and your membership now ends on ${portalDate(member.membershipExpiryDate || active.endDate)}.`,
    };
  }
  if (!active && member.membershipStatus === 'pending_payment') {
    const due = currentBalance?.remainingBalance;
    return {
      level: 'pending',
      daysRemaining: null,
      message: `Your membership is awaiting payment${due ? ` of PKR ${Number(due).toLocaleString('en-PK')}` : ''}. It starts once paid at the front desk; check-in is not available until then.`,
    };
  }
  const scheduled = open
    .filter((m) => m.status === 'scheduled')
    .sort((a, b) => a.startDate - b.startDate)[0];
  if (!active && scheduled) {
    return {
      level: 'scheduled',
      daysRemaining: null,
      message: `Your membership starts on ${portalDate(scheduled.startDate)}. You can check in from that day.`,
    };
  }
  const base = buildExpiryAlert(member);
  if (active && base.level === 'ok') {
    const upcoming = (active.freezes || [])
      .filter((f) => !f.cancelledAt && f.startDate > today)
      .sort((a, b) => a.startDate - b.startDate)[0];
    const notes = [];
    if (scheduled) notes.push(`Your renewal is paid and starts on ${portalDate(scheduled.startDate)}.`);
    if (upcoming) notes.push(`A freeze is planned from ${portalDate(upcoming.startDate)} to ${portalDate(upcoming.endDate)}.`);
    if (notes.length) return { ...base, message: `${base.message} ${notes.join(' ')}` };
  }
  return base;
}

function buildExpiryAlert(member) {
  if (!member.membershipExpiryDate) {
    return {
      level: 'expired',
      daysRemaining: null,
      message: 'You do not have an active membership yet. Submit a renewal request below.',
    };
  }
  const today = startOfGymDay();
  const expiryDay = startOfGymDay(member.membershipExpiryDate);
  const diffDays = Math.round((expiryDay.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
  if (diffDays < 0 || member.membershipStatus === 'expired') {
    return {
      level: 'expired',
      daysRemaining: diffDays,
      message: `Your membership expired ${Math.abs(diffDays)} day${Math.abs(diffDays) === 1 ? '' : 's'} ago. Renew to keep your access active.`,
    };
  }
  if (diffDays === 0) {
    return {
      level: 'today',
      daysRemaining: 0,
      message: 'Your membership expires today. Submit a renewal request to avoid interruption.',
    };
  }
  if (diffDays <= 7) {
    return {
      level: 'soon',
      daysRemaining: diffDays,
      message: `Your membership expires in ${diffDays} day${diffDays === 1 ? '' : 's'}.`,
    };
  }
  return {
    level: 'ok',
    daysRemaining: diffDays,
    message: 'Your membership is active.',
  };
}

export const portalLogin = asyncHandler(async (req, res) => {
  const { gymSlug, identifier, password } = req.body || {};
  const cleanIdentifier = String(identifier || '').trim();
  if (!gymSlug || !cleanIdentifier || !password) {
    throw new AppError('Gym, member ID/email/phone, and password are required', 400);
  }

  const slug = String(gymSlug).trim().toLowerCase();
  let gym = await Gym.findOne({ slug });
  if (!gym && mongoose.isValidObjectId(gymSlug)) {
    gym = await Gym.findById(gymSlug);
  }
  if (!gym) throw new AppError('Gym not found', 404);

  const normalizedDigits = cleanIdentifier.replace(/\D/g, '');
  const phoneRegex =
    normalizedDigits.length >= 7
      ? new RegExp(normalizedDigits.slice(-10).split('').join('\\D*'))
      : null;

  const orConditions = [
    { memberCode: new RegExp(`^${escapeRegex(cleanIdentifier)}$`, 'i') },
    { email: cleanIdentifier.toLowerCase() },
    { phone: cleanIdentifier },
  ];
  if (phoneRegex) orConditions.push({ phone: { $regex: phoneRegex } });

  const candidates = await Member.find({
    gym: gym._id,
    $or: orConditions,
  })
    .select('+portalPasswordHash')
    .limit(5);

  const member = candidates.find((c) => c.portalEnabled && c.portalPasswordHash);
  if (!member) {
    if (candidates.length > 0) {
      throw new AppError('Member portal access is not enabled for this account. Contact gym reception.', 403);
    }
    throw new AppError('Invalid credentials', 401);
  }
  if (member.membershipStatus === 'archived') {
    throw new AppError('This membership profile is archived', 403);
  }

  const ok = await bcrypt.compare(String(password), member.portalPasswordHash);
  if (!ok) throw new AppError('Invalid credentials', 401);

  member.portalLastLoginAt = new Date();
  await member.save();

  const token = signMemberToken(member);
  res.json({
    token,
    member: sanitizeMember(member),
    gym: publicGymForPortal(gym),
  });
});

export const portalMe = asyncHandler(async (req, res) => {
  await syncExpiredMemberships(req.gymId);
  const [member, gym, memberships, payments, attendance, renewalRequests, plans, training] = await Promise.all([
    Member.findOne({ _id: req.member._id, gym: req.gymId })
      .populate('currentPlan', 'name durationDays pricePkr description benefits')
      .populate({ path: 'currentMembership', select: PORTAL_MEMBERSHIP_FIELDS }),
    Gym.findById(req.gymId),
    Membership.find({ gym: req.gymId, member: req.member._id })
      .select(PORTAL_MEMBERSHIP_FIELDS)
      .populate('plan', 'name durationDays pricePkr benefits')
      .sort({ startDate: -1 }),
    Payment.find({ gym: req.gymId, member: req.member._id })
      .select(PORTAL_PAYMENT_FIELDS)
      .populate('plan', 'name')
      .populate('membership', 'pricePkr startDate endDate paidTotalMinor discountPkr complimentary')
      .sort({ paidAt: -1 }),
    Attendance.find({ gym: req.gymId, member: req.member._id }).sort({ checkInAt: -1 }).limit(30),
    RenewalRequest.find({ gym: req.gymId, member: req.member._id })
      .populate('plan', 'name durationDays pricePkr')
      .sort({ createdAt: -1 })
      .limit(20),
    MembershipPlan.find({ gym: req.gymId, isActive: true })
      .select('name durationDays pricePkr description benefits')
      .sort({ pricePkr: 1 }),
    memberTrainingForPortal(req.gymId, req.member._id),
  ]);

  if (!member || member.membershipStatus === 'archived') {
    throw new AppError('Member profile not found', 404);
  }

  const membershipBalances = buildMembershipBalances(memberships, payments);
  const outstandingTotal = membershipBalances.reduce((sum, b) => sum + b.remainingBalance, 0);
  const currentId = member.currentMembership?._id?.toString() || member.currentMembership?.toString();
  const currentBalance = membershipBalances.find((b) => b.membershipId.toString() === currentId) || null;
  if (currentBalance) member.paymentStatus = currentBalance.status;

  res.json({
    member: sanitizeMember(member),
    gym: publicGymForPortal(gym),
    expiryAlert: buildPortalAlert(member, memberships, currentBalance),
    currentBalance,
    outstandingTotal,
    membershipBalances,
    memberships,
    payments,
    attendance,
    renewalRequests,
    plans,
    training,
  });
});

export const portalUpdateProfile = asyncHandler(async (req, res) => {
  const { phone, email, photoUrl, emergencyContact } = req.body || {};
  const member = await Member.findOne({ _id: req.member._id, gym: req.gymId });
  if (!member || member.membershipStatus === 'archived') {
    throw new AppError('Member not found', 404);
  }

  if (phone !== undefined) {
    const cleanPhone = String(phone).trim();
    if (!cleanPhone || cleanPhone.length > 40) throw new AppError('Valid phone number is required', 400);
    if (cleanPhone !== member.phone) {
      await assertPhoneAvailable(req.gymId, cleanPhone, { excludeMemberId: member._id, revealCode: false });
    }
    member.phone = cleanPhone;
  }
  if (email !== undefined) {
    member.email = String(email).trim().toLowerCase().slice(0, 160);
  }
  if (photoUrl !== undefined) {
    const cleanUrl = String(photoUrl).trim();
    if (cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
      throw new AppError('Photo URL must start with http:// or https://', 400);
    }
    member.photoUrl = cleanUrl.slice(0, 500);
  }
  if (emergencyContact !== undefined) {
    member.emergencyContact = String(emergencyContact).trim().slice(0, 120);
  }

  await member.save();
  res.json(sanitizeMember(member));
});

export const portalChangePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword) {
    throw new AppError('Current and new password are required', 400);
  }
  if (String(newPassword).length < 8) {
    throw new AppError('New password must be at least 8 characters', 400);
  }
  const member = await Member.findOne({ _id: req.member._id, gym: req.gymId }).select('+portalPasswordHash');
  if (!member || !member.portalPasswordHash) throw new AppError('Member portal access not found', 404);

  const ok = await bcrypt.compare(String(currentPassword), member.portalPasswordHash);
  if (!ok) throw new AppError('Current password is incorrect', 400);

  member.portalPasswordHash = await bcrypt.hash(String(newPassword), 10);
  member.portalTokenVersion = (member.portalTokenVersion || 0) + 1; // sign out other sessions
  await member.save();
  // This device stays signed in with a fresh token.
  res.json({ message: 'Portal password updated', token: signMemberToken(member) });
});

export const portalPlans = asyncHandler(async (req, res) => {
  const plans = await MembershipPlan.find({ gym: req.gymId, isActive: true })
    .select('name durationDays pricePkr description benefits')
    .sort({ pricePkr: 1 });
  res.json(plans);
});

export const portalAttendance = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const filter = { gym: req.gymId, member: req.member._id };
  const [items, total] = await Promise.all([
    Attendance.find(filter)
      .sort({ checkInAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Attendance.countDocuments(filter),
  ]);
  res.json({ items, total, page, pages: Math.ceil(total / limit) || 1 });
});

export const portalPayments = asyncHandler(async (req, res) => {
  const [memberships, payments] = await Promise.all([
    Membership.find({ gym: req.gymId, member: req.member._id })
      .select(PORTAL_MEMBERSHIP_FIELDS)
      .populate('plan', 'name durationDays pricePkr')
      .sort({ startDate: -1 }),
    Payment.find({ gym: req.gymId, member: req.member._id })
      .select(PORTAL_PAYMENT_FIELDS)
      .populate('plan', 'name')
      .populate('membership', 'pricePkr startDate endDate paidTotalMinor discountPkr complimentary')
      .sort({ paidAt: -1 }),
  ]);
  const membershipBalances = buildMembershipBalances(memberships, payments);
  const outstandingTotal = membershipBalances.reduce((sum, b) => sum + b.remainingBalance, 0);
  res.json({ payments, membershipBalances, outstandingTotal });
});

export const portalListRenewals = asyncHandler(async (req, res) => {
  const [requests, memberships] = await Promise.all([
    RenewalRequest.find({ gym: req.gymId, member: req.member._id })
      .populate('plan', 'name durationDays pricePkr')
      .sort({ createdAt: -1 }),
    Membership.find({ gym: req.gymId, member: req.member._id })
      .select(PORTAL_MEMBERSHIP_FIELDS)
      .populate('plan', 'name durationDays pricePkr')
      .sort({ startDate: -1 }),
  ]);
  res.json({ requests, memberships });
});

export const portalCreateRenewalRequest = asyncHandler(async (req, res) => {
  const { planId, preferredStartDate, paymentMethod = 'cash', notes = '' } = req.body || {};
  if (!planId || !mongoose.isValidObjectId(planId)) {
    throw new AppError('A valid membership plan is required', 400);
  }
  const [plan, gym, existingPending] = await Promise.all([
    MembershipPlan.findOne({ _id: planId, gym: req.gymId, isActive: true }),
    Gym.findById(req.gymId).select('paymentMethods'),
    RenewalRequest.findOne({ gym: req.gymId, member: req.member._id, status: 'pending' }),
  ]);
  if (!plan) throw new AppError('Active membership plan not found', 404);
  if (existingPending) {
    throw new AppError('You already have a pending renewal request', 409);
  }

  const allowedMethods = gym?.paymentMethods?.length ? gym.paymentMethods : PAYMENT_METHODS;
  const normalizedMethod = String(paymentMethod || 'cash').trim().toLowerCase();
  if (!allowedMethods.includes(normalizedMethod)) {
    throw new AppError('Selected payment method is not supported by this gym', 400);
  }

  let startDate;
  try {
    startDate = startOfGymDay(preferredStartDate || new Date());
  } catch {
    throw new AppError('Preferred start date is invalid', 400);
  }
  if (startDate < startOfGymDay()) throw new AppError('Preferred start date cannot be in the past', 400);

  let request;
  try {
    request = await RenewalRequest.create({
      gym: req.gymId,
      member: req.member._id,
      plan: plan._id,
      preferredStartDate: startDate,
      paymentMethod: normalizedMethod,
      notes: String(notes || '').trim().slice(0, 500),
      status: 'pending',
    });
  } catch (error) {
    // The unique partial index rejects a second pending request sent at the same moment.
    if (error.code === 11000) throw new AppError('You already have a pending renewal request', 409);
    throw error;
  }
  notify({
    gymId: req.gymId,
    type: 'system',
    permission: 'renewals',
    title: `Renewal request from ${req.member.fullName}`,
    body: `${plan.name} · review it in Renewals`,
    link: '/app/renewals',
  });

  const populated = await request.populate('plan', 'name durationDays pricePkr');
  res.status(201).json(populated);
});

export const portalCancelRenewalRequest = asyncHandler(async (req, res) => {
  const deleted = await RenewalRequest.findOneAndDelete({
    _id: req.params.id,
    gym: req.gymId,
    member: req.member._id,
    status: 'pending',
  });
  if (!deleted) throw new AppError('Pending renewal request not found', 404);
  res.json({ ok: true });
});
