import mongoose from 'mongoose';
import { Gym, GymInquiry, MembershipPlan, Trainer } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { startOfGymDay } from '../utils/dates.js';
import { createMemberFromInput } from './memberController.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logActivity } from '../services/activity.js';
import { generateText, isGeminiConfigured, geminiUnavailableMessage } from '../services/gemini.js';
import { publicGallery } from './galleryController.js';
import { alertNewInquiry } from '../services/inquiryAlerts.js';
import { autoRespondToInquiry, inquiryChatId, inquiryThread, replyToInquiry } from '../services/inquiryResponder.js';
import { moveLeadChatToMember } from '../services/chatwoot.js';
import { cleanEmailAddress } from '../services/mailer.js';

const PUBLIC_GYM_SELECT =
  'name slug tagline description phone whatsappNumber email address city openingHours logoUrl facilities services publicEnabled';

function formatWhatsAppLinkNumber(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith('03') && digits.length === 11) return `92${digits.slice(1)}`;
  if (digits.length === 10 && digits.startsWith('3')) return `92${digits}`;
  return digits;
}

function serializePublicGym(gym) {
  return {
    _id: gym._id,
    name: gym.name,
    slug: gym.slug,
    tagline: gym.tagline || '',
    description: gym.description || '',
    phone: gym.phone || '',
    whatsappNumber: gym.whatsappNumber || gym.phone || '',
    whatsappDigits: formatWhatsAppLinkNumber(gym.whatsappNumber || gym.phone || ''),
    email: gym.email || '',
    address: gym.address || '',
    city: gym.city || '',
    openingHours: gym.openingHours || '',
    logoUrl: gym.logoUrl || '',
    facilities: gym.facilities || [],
    services: gym.services || [],
  };
}

async function findPublicGym(identifier) {
  const normalized = String(identifier || '').trim().toLowerCase();
  if (!normalized) return null;
  let gym = await Gym.findOne({ slug: normalized, publicEnabled: { $ne: false } }).select(PUBLIC_GYM_SELECT);
  if (!gym && mongoose.isValidObjectId(identifier)) {
    gym = await Gym.findOne({ _id: identifier, publicEnabled: { $ne: false } }).select(PUBLIC_GYM_SELECT);
  }
  return gym;
}

export const listPublicGyms = asyncHandler(async (_req, res) => {
  const gyms = await Gym.find({ publicEnabled: { $ne: false } })
    .select('name slug tagline city address openingHours logoUrl phone whatsappNumber')
    .sort({ createdAt: -1 })
    .limit(50);
  res.json(
    gyms
      .filter((g) => g.slug)
      .map((g) => ({
        _id: g._id,
        name: g.name,
        slug: g.slug,
        tagline: g.tagline || '',
        city: g.city || '',
        address: g.address || '',
        openingHours: g.openingHours || '',
        logoUrl: g.logoUrl || '',
      }))
  );
});

// Only trainers the gym approved for its public page, and only public fields (no phone or email).
function publicTrainers(gymId) {
  return Trainer.find({ gym: gymId, archivedAt: null, status: 'active', showOnPublicPage: true })
    .select('name photoUrl specialization qualifications experienceYears bio')
    .sort({ name: 1 })
    .limit(50)
    .lean();
}

export const getPublicGym = asyncHandler(async (req, res) => {
  const gym = await findPublicGym(req.params.slug);
  if (!gym) throw new AppError('Gym storefront not found', 404);

  const [plans, trainers, gallery] = await Promise.all([
    MembershipPlan.find({ gym: gym._id, isActive: true })
      .select('name durationDays pricePkr description benefits')
      .sort({ pricePkr: 1 }),
    publicTrainers(gym._id),
    publicGallery(gym._id),
  ]);

  res.json({
    gym: serializePublicGym(gym),
    plans,
    trainers,
    gallery,
  });
});

export const publicChat = asyncHandler(async (req, res) => {
  const gym = await findPublicGym(req.params.slug);
  if (!gym) throw new AppError('Gym storefront not found', 404);

  const message = String(req.body?.message || '').trim();
  if (!message) throw new AppError('Please enter a question', 400);
  if (message.length > 500) throw new AppError('Question must be 500 characters or fewer', 400);

  const [plans, trainers] = await Promise.all([
    MembershipPlan.find({ gym: gym._id, isActive: true })
      .select('name durationDays pricePkr description benefits')
      .sort({ pricePkr: 1 }),
    publicTrainers(gym._id),
  ]);

  const publicFacts = {
    trainers: trainers.map((t) => ({
      name: t.name,
      specialization: t.specialization || '',
      qualifications: t.qualifications || '',
      experienceYears: t.experienceYears || 0,
    })),
    gym: serializePublicGym(gym),
    plans: plans.map((plan) => ({
      name: plan.name,
      durationDays: plan.durationDays,
      pricePkr: plan.pricePkr,
      description: plan.description || '',
      benefits: plan.benefits || [],
    })),
  };

  if (!isGeminiConfigured()) {
    return res.status(503).json({
      message: geminiUnavailableMessage(),
      suggestions: ['What membership plans do you offer?', 'What are your opening times?', 'How can I join?'],
    });
  }

  const prompt = `You are a public gym website assistant.
Answer only from the verified public facts JSON below.
Never mention or infer members, payments, balances, attendance, staff, owner details, analytics, or private records.
If a requested detail is not present, say that it is unavailable and suggest the contact information below or submitting an inquiry.
Do not invent prices, facilities, timings, policies, or location details.
Keep the answer concise and useful. Use PKR for prices.

Verified public facts:
${JSON.stringify(publicFacts)}

Visitor question:
${message}`;

  try {
    const answer = await generateText(prompt);
    return res.json({
      answer,
      suggestions: [
        'What are the membership fees?',
        'What facilities do you have?',
        'How can I join?',
        'Where are you located?',
      ],
    });
  } catch (error) {
    return res.status(503).json({
      message: error?.message || 'The assistant is temporarily unavailable. Please try again or submit an inquiry.',
      suggestions: ['How can I join?', 'What membership plans do you offer?', 'What are your opening times?'],
    });
  }
});

export const submitInquiry = asyncHandler(async (req, res) => {
  const gym = await findPublicGym(req.params.slug);
  if (!gym) throw new AppError('Gym storefront not found', 404);

  const { name, phone, email = '', message, interestedPlan } = req.body || {};
  const cleanName = String(name || '').trim();
  const cleanPhone = String(phone || '').trim();
  const cleanMessage = String(message || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();

  if (!cleanName || !cleanEmail || !cleanMessage) {
    throw new AppError('Name, email, and message are required', 400);
  }
  if (cleanName.length > 120 || cleanPhone.length > 40 || cleanEmail.length > 160 || cleanMessage.length > 1000) {
    throw new AppError('Inquiry fields exceed maximum length', 400);
  }
  if (!cleanEmailAddress(cleanEmail)) throw new AppError('Enter a valid email address', 400);
  if (cleanPhone && !/^[+0-9()\s.-]{7,40}$/.test(cleanPhone)) throw new AppError('Enter a valid phone number, or leave it empty', 400);

  let planId = null;
  if (interestedPlan) {
    if (!mongoose.isValidObjectId(interestedPlan)) {
      throw new AppError('Selected plan is invalid', 400);
    }
    const plan = await MembershipPlan.findOne({ _id: interestedPlan, gym: gym._id, isActive: true }).select('_id');
    if (!plan) throw new AppError('Selected plan not found for this gym', 404);
    planId = plan._id;
  }

  const inquiry = await GymInquiry.create({
    gym: gym._id,
    name: cleanName,
    phone: cleanPhone,
    email: cleanEmail,
    interestedPlan: planId,
    message: cleanMessage,
    status: 'new',
    source: 'web',
    whatsappChatId: inquiryChatId(cleanPhone),
  });

  // Serverless hosting (Vercel) may freeze the function as soon as it responds, so alert first there.
  // Elsewhere alert after responding, so the visitor never waits on WhatsApp. It never throws.
  const serverless = Boolean(process.env.VERCEL);
  // The visitor also gets an automatic answer (email now; WhatsApp from the gym computer).
  if (serverless) {
    await Promise.all([alertNewInquiry({ gymId: gym._id, inquiry }), autoRespondToInquiry({ gymId: gym._id, inquiry })]);
  }
  res.status(201).json({
    ok: true,
    inquiry: {
      _id: inquiry._id,
      name: inquiry.name,
      status: inquiry.status,
      createdAt: inquiry.createdAt,
    },
  });
  if (!serverless) {
    alertNewInquiry({ gymId: gym._id, inquiry });
    autoRespondToInquiry({ gymId: gym._id, inquiry });
  }
});

export const listInquiries = asyncHandler(async (req, res) => {
  const { status } = req.query;
  const filter = { gym: req.gymId };
  if (status && status !== 'all') filter.status = status;

  const items = await GymInquiry.find(filter)
    .populate('interestedPlan', 'name pricePkr durationDays')
    .populate('convertedMember', 'fullName memberCode')
    .sort({ createdAt: -1 })
    .limit(100);
  res.json(items);
});

export const updateInquiryStatus = asyncHandler(async (req, res) => {
  const { status, followUpDate, notes } = req.body || {};
  const set = {};
  if (status !== undefined) {
    if (!['new', 'contacted', 'converted', 'closed'].includes(status)) {
      throw new AppError('Invalid inquiry status', 400);
    }
    if (status === 'converted') throw new AppError('Use “Convert to member” to convert an inquiry', 400);
    set.status = status;
  }
  if (followUpDate !== undefined) {
    if (followUpDate === null || followUpDate === '') set.followUpDate = null;
    else {
      try {
        set.followUpDate = startOfGymDay(followUpDate);
      } catch {
        throw new AppError('Follow-up date is invalid', 400);
      }
    }
  }
  if (notes !== undefined) {
    if (typeof notes !== 'string' || notes.length > 1000) throw new AppError('Notes must be up to 1000 characters', 400);
    set.notes = notes.trim();
  }
  if (!Object.keys(set).length) throw new AppError('Nothing to update', 400);
  const inquiry = await GymInquiry.findOneAndUpdate(
    { _id: req.params.id, gym: req.gymId, status: { $ne: 'converted' } },
    { $set: set },
    { returnDocument: 'after' }
  ).populate('interestedPlan', 'name pricePkr durationDays');
  if (!inquiry) throw new AppError('Inquiry not found or already converted', 404);
  await logActivity(req.gymId, req.user._id, 'Updated inquiry', 'GymInquiry', inquiry._id, set.status ? { status: set.status } : {});
  res.json(inquiry);
});

/** Turn an inquiry into a member (claimed atomically so it is converted only once). */
export const convertInquiry = asyncHandler(async (req, res) => {
  const inquiry = await GymInquiry.findOneAndUpdate(
    { _id: req.params.id, gym: req.gymId, status: { $nin: ['converted', 'converting'] }, convertedMember: null },
    { $set: { status: 'converting' } },
    { returnDocument: 'before' }
  );
  if (!inquiry) {
    const exists = await GymInquiry.exists({ _id: req.params.id, gym: req.gymId });
    throw new AppError(exists ? 'This inquiry was already converted' : 'Inquiry not found', exists ? 409 : 404);
  }
  let member;
  try {
    const body = req.body || {};
    member = await createMemberFromInput(req, {
      ...body,
      fullName: body.fullName || inquiry.name,
      phone: body.phone || inquiry.phone,
      email: body.email ?? inquiry.email,
      planId: body.planId || undefined,
    });
  } catch (error) {
    await GymInquiry.updateOne({ _id: inquiry._id, gym: req.gymId, status: 'converting' }, { $set: { status: inquiry.status } });
    throw error;
  }
  const updated = await GymInquiry.findOneAndUpdate(
    { _id: inquiry._id, gym: req.gymId },
    { $set: { status: 'converted', convertedMember: member._id } },
    { returnDocument: 'after' }
  );
  // A WhatsApp lead's chat history (and its Chatwoot conversation) now belongs to the new member.
  await moveLeadChatToMember({ gymId: req.gymId, inquiryId: inquiry._id, memberId: member._id });
  await logActivity(req.gymId, req.user._id, 'Converted inquiry to member', 'GymInquiry', inquiry._id, {
    member: member.fullName,
    memberCode: member.memberCode,
  });
  res.status(201).json({ inquiry: updated, member, welcome: member.$locals.welcome || null });
});

/** Staff reply to an inquiry, sent to the visitor by email and/or WhatsApp. */
export const replyInquiry = asyncHandler(async (req, res) => {
  const result = await replyToInquiry({
    gymId: req.gymId,
    inquiryId: req.params.id,
    text: req.body?.message,
    channels: req.body?.channels,
    user: req.user,
  });
  await logActivity(req.gymId, req.user._id, 'Replied to inquiry', 'GymInquiry', req.params.id, result);
  const thread = await inquiryThread({ gymId: req.gymId, inquiryId: req.params.id });
  res.status(201).json({ result, ...thread });
});

/** An inquiry's conversation: the visitor's messages, automatic answers and staff replies. */
export const getInquiryThread = asyncHandler(async (req, res) => {
  res.json(await inquiryThread({ gymId: req.gymId, inquiryId: req.params.id }));
});
