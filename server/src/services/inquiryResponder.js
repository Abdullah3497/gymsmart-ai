import { ChatwootMessage, CustomerMessage, Gym, GymInquiry, MembershipPlan } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { formatPkr, notifyCustomer } from './customerMessages.js';
import { generateJson, isGeminiConfigured } from './gemini.js';
import { normalizePakistaniWhatsAppNumber } from './waha.js';

/**
 * Answers to public-page inquiries: an automatic answer as soon as the visitor sends the form
 * (AI-written from the gym's public facts, or a fixed template when AI is unavailable), and staff
 * replies typed on the Inquiries page. Both go to the visitor's email and, if given, WhatsApp.
 */

const GYM_FIELDS = 'name phone whatsappNumber email address city openingHours facilities services paymentMethods';

function clean(value, max = 300) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function inquiryChatId(phone) {
  return normalizePakistaniWhatsAppNumber(String(phone || '')) || '';
}

function contactLines(gym) {
  const lines = [];
  const phone = gym.whatsappNumber || gym.phone;
  if (phone) lines.push(`WhatsApp/phone: ${phone}`);
  if (gym.address || gym.city) lines.push(`Address: ${[gym.address, gym.city].filter(Boolean).join(', ')}`);
  if (gym.openingHours) lines.push(`Opening hours: ${gym.openingHours}`);
  return lines;
}

export function buildInquiryAnswerPrompt({ gym, plans, inquiry, planName }) {
  const planLines = plans.length
    ? plans.map((p) => `- ${clean(p.name, 80)}: PKR ${p.pricePkr} for ${p.durationDays} days${p.description ? ` (${clean(p.description, 160)})` : ''}`).join('\n')
    : '- (no plans listed)';
  return `You answer website inquiries for the gym "${clean(gym.name, 100)}" in Pakistan.
Write a short, friendly reply to the visitor's inquiry below, on behalf of the gym.

Verified gym facts (use only these):
- Opening hours: ${clean(gym.openingHours) || 'not provided'}
- Address: ${clean([gym.address, gym.city].filter(Boolean).join(', ')) || 'not provided'}
- Phone/WhatsApp: ${clean(gym.whatsappNumber || gym.phone) || 'not provided'}
- Facilities: ${(gym.facilities || []).map((f) => clean(f, 60)).join(', ') || 'not provided'}
- Services: ${(gym.services || []).map((s) => clean(s.title, 60)).join(', ') || 'not provided'}
- Payment methods: ${(gym.paymentMethods || []).join(', ') || 'not provided'}
Membership plans:
${planLines}

Visitor: ${clean(inquiry.name, 80)}${planName ? `\nInterested in: ${clean(planName, 80)}` : ''}
Inquiry:
"""${clean(inquiry.message, 1000)}"""

Rules:
- Reply in the visitor's language (English, Urdu or Roman Urdu). At most 5 short sentences, plain text, no markdown.
- Answer their question using only the facts above. Never invent prices, offers, discounts, dates or policies.
- If the facts do not answer something, say a staff member will get back to them about it.
- Invite them to visit the gym or reply to this message to join.
- Do not greet with "Dear Sir/Madam"; start with "Hi <first name>,".

Return JSON: {"reply": "<the reply text>"}`;
}

export function templateInquiryAnswer({ gym, inquiry, planName, plans }) {
  const first = clean(inquiry.name, 60).split(' ')[0] || 'there';
  const lines = [`Hi ${first},`, '', `Thank you for contacting ${gym.name}. We have received your inquiry and a staff member will reply to you soon.`];
  const chosen = planName ? plans.find((p) => p.name === planName) : null;
  if (chosen) lines.push('', `You asked about ${chosen.name}: ${formatPkr(chosen.pricePkr)} for ${chosen.durationDays} days.`);
  else if (plans.length) {
    lines.push('', 'Our membership plans:', ...plans.slice(0, 5).map((p) => `- ${p.name}: ${formatPkr(p.pricePkr)} (${p.durationDays} days)`));
  }
  return lines.join('\n');
}

function withFooter(body, gym, inquiry) {
  const contact = contactLines(gym);
  return [
    body.trim(),
    '',
    ...(contact.length ? [...contact, ''] : []),
    `Your inquiry: "${clean(inquiry.message, 300)}"`,
    '',
    `— ${gym.name}`,
  ].join('\n');
}

/** Draft the automatic answer: AI when available, otherwise a template. Never throws. */
export async function draftInquiryAnswer({ gym, inquiry, plans, planName, generate = generateJson }) {
  if (isGeminiConfigured()) {
    try {
      const result = await generate(buildInquiryAnswerPrompt({ gym, plans, inquiry, planName }));
      const reply = typeof result?.reply === 'string' ? result.reply.trim().slice(0, 1500) : '';
      if (reply) return { text: reply, author: 'ai' };
    } catch {
      // Quota, timeout or bad output: fall back to the template so the visitor always hears back.
    }
  }
  return { text: templateInquiryAnswer({ gym, inquiry, planName, plans }), author: 'template' };
}

/**
 * Send the automatic answer to a new inquiry (once). Email from either copy; WhatsApp is queued
 * for the gym computer. Never throws; the inquiry is already saved. Returns the channel outcomes.
 */
export async function autoRespondToInquiry({ gymId, inquiry, generate }) {
  try {
    const claimed = await GymInquiry.findOneAndUpdate(
      { _id: inquiry._id, gym: gymId, 'autoResponse.status': { $in: ['', null] } },
      { $set: { 'autoResponse.status': 'sending', 'autoResponse.at': new Date() } },
      { returnDocument: 'after' }
    );
    if (!claimed) return { email: 'duplicate', whatsapp: 'duplicate' };
    if (!claimed.email && !inquiryChatId(claimed.phone)) {
      await GymInquiry.updateOne({ _id: claimed._id }, { $set: { 'autoResponse.status': 'skipped' } });
      return { email: 'off', whatsapp: 'off' };
    }
    const [gym, plans] = await Promise.all([
      Gym.findById(gymId).select(GYM_FIELDS).lean(),
      MembershipPlan.find({ gym: gymId, isActive: true }).select('name pricePkr durationDays description').sort({ pricePkr: 1 }).limit(20).lean(),
    ]);
    const planName = claimed.interestedPlan
      ? plans.find((p) => String(p._id) === String(claimed.interestedPlan))?.name || ''
      : '';
    const draft = await draftInquiryAnswer({ gym, inquiry: claimed, plans, planName, generate });
    const text = withFooter(draft.text, gym, claimed);
    const result = await notifyCustomer({
      gymId,
      kind: 'inquiry_ack',
      inquiryId: claimed._id,
      email: claimed.email,
      phone: claimed.phone,
      subject: `We received your inquiry – ${gym.name}`,
      text,
      author: draft.author,
      dedupeKey: `inquiry_ack:${claimed._id}`,
    });
    const ok = [result.email, result.whatsapp].some((s) => ['sent', 'queued'].includes(s));
    await GymInquiry.updateOne(
      { _id: claimed._id },
      { $set: { 'autoResponse.status': ok ? 'sent' : 'failed', 'autoResponse.author': draft.author, 'autoResponse.at': new Date() } }
    );
    return result;
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', event: 'inquiry_auto_response_error', errorCode: error?.message || 'error' }));
    return { email: 'error', whatsapp: 'error' };
  }
}

/** A staff reply typed on the Inquiries page, sent to the visitor by email and/or WhatsApp. */
export async function replyToInquiry({ gymId, inquiryId, text, user, channels }) {
  const body = String(text || '').trim();
  if (!body) throw new AppError('Write a reply first', 400);
  if (body.length > 2000) throw new AppError('Reply must be 2000 characters or fewer', 400);
  const inquiry = await GymInquiry.findOne({ _id: inquiryId, gym: gymId });
  if (!inquiry) throw new AppError('Inquiry not found', 404);
  const wanted = Array.isArray(channels) && channels.length ? channels.filter((c) => ['email', 'whatsapp'].includes(c)) : ['email', 'whatsapp'];
  const canEmail = wanted.includes('email') && Boolean(inquiry.email);
  const canWhatsapp = wanted.includes('whatsapp') && Boolean(inquiryChatId(inquiry.phone));
  if (!canEmail && !canWhatsapp) {
    throw new AppError('This inquiry has no email or WhatsApp number to reply to', 400);
  }
  const gym = await Gym.findById(gymId).select(GYM_FIELDS).lean();
  const first = clean(inquiry.name, 60).split(' ')[0] || 'there';
  const result = await notifyCustomer({
    gymId,
    kind: 'inquiry_reply',
    inquiryId: inquiry._id,
    email: canEmail ? inquiry.email : '',
    phone: canWhatsapp ? inquiry.phone : '',
    subject: `Re: your inquiry – ${gym.name}`,
    text: `Hi ${first},\n\n${body}\n\n— ${user?.name ? `${user.name}, ` : ''}${gym.name}`,
    author: 'staff',
    userId: user?._id || null,
  });
  const set = { lastContactedAt: new Date() };
  if (['new'].includes(inquiry.status)) set.status = 'contacted';
  await GymInquiry.updateOne({ _id: inquiry._id, gym: gymId }, { $set: set });
  return result;
}

/** The inquiry's conversation: the visitor's message, the automatic answer and staff replies. */
export async function inquiryThread({ gymId, inquiryId }) {
  const inquiry = await GymInquiry.findOne({ _id: inquiryId, gym: gymId }).lean();
  if (!inquiry) throw new AppError('Inquiry not found', 404);
  const owner = inquiry.convertedMember || inquiry._id;
  const [sent, chat] = await Promise.all([
    CustomerMessage.find({ gym: gymId, inquiry: inquiry._id })
      .select('kind channel recipient text author status lastError sentAt createdAt createdBy')
      .populate('createdBy', 'name')
      .lean(),
    // A WhatsApp lead's chat (messages to/from the gym's WhatsApp, also shown in Chatwoot).
    inquiry.whatsappChatId
      ? ChatwootMessage.find({ gym: gymId, member: owner, private: false })
          .select('direction content aiGenerated whatsappStatus sentAt createdAt')
          .sort({ sentAt: -1 })
          .limit(50)
          .lean()
      : [],
  ]);
  const messages = [
    ...sent.map((m) => ({ ...m, direction: 'outgoing' })),
    ...chat.map((m) => ({
      _id: m._id,
      kind: 'whatsapp_chat',
      channel: 'whatsapp',
      direction: m.direction,
      text: m.content,
      author: m.direction === 'incoming' ? 'visitor' : m.aiGenerated ? 'ai' : 'staff',
      status: m.direction === 'incoming' ? 'received' : m.whatsappStatus || 'sent',
      createdAt: m.sentAt || m.createdAt,
    })),
  ].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  return { inquiry, messages };
}
