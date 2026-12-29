import { backgroundWorkersEnabled } from '../config/env.js';
import { CustomerMessage, Gym, Member } from '../models/index.js';
import { cleanEmailAddress, isMailConfigured, sendMail } from './mailer.js';
import { addMemberNoticeToChatwoot, onboardNewMembersInChatwoot } from './chatwoot.js';
import { decryptIntegrationSecret, encryptIntegrationSecret } from '../utils/integrationSecrets.js';

/** Shown in stored texts instead of a password; replaced with the real one only when sending. */
export const SECRET_MASK = '********';
function withSecret(text, secret) {
  return secret ? String(text).replace(SECRET_MASK, secret) : text;
}
import { normalizePakistaniWhatsAppNumber, sendWahaText } from './waha.js';

const NOTICE_LABELS = {
  welcome: 'Welcome message',
  payment_receipt: 'Payment receipt',
  renewal_confirmation: 'Renewal confirmation',
  renewal_request_approved: 'Renewal request approved',
  renewal_request_rejected: 'Renewal request declined',
  portal_access: 'Member portal sign-in',
};

/**
 * Notifications to members and inquiry visitors (welcome, receipts, renewal confirmations,
 * inquiry answers and replies). Email goes out immediately from whichever copy handles the request
 * (the hosted copy can send email). WhatsApp is queued in CustomerMessage and sent by the gym
 * computer's worker, the only copy that reaches WAHA, so the hosted site never needs to.
 */

const WORKER_INTERVAL_MS = 10000;
const MAX_WHATSAPP_ATTEMPTS = 3;
const RETRY_DELAY_MS = 60000;
// A WhatsApp send still "sending" after this long is marked failed: it may or may not have arrived,
// so it is never re-sent automatically (no duplicate messages to the customer).
const STALE_SENDING_MS = 5 * 60 * 1000;

let workerTimer;
let cycleRunning = false;

function logEvent(level, event, details = {}) {
  const line = JSON.stringify({ level, event, ...details });
  if (level === 'error') console.error(line);
  else console.info(line);
}

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function formatPkr(amount) {
  return `PKR ${Number(amount || 0).toLocaleString('en-PK')}`;
}

export function formatGymDate(value) {
  if (!value) return '';
  return new Date(value).toLocaleDateString('en-GB', {
    timeZone: 'Asia/Karachi',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function gymContactLine(gym) {
  const parts = [];
  const phone = gym.whatsappNumber || gym.phone;
  if (phone) parts.push(`WhatsApp/phone: ${phone}`);
  if (gym.address || gym.city) parts.push(`Address: ${[gym.address, gym.city].filter(Boolean).join(', ')}`);
  if (gym.openingHours) parts.push(`Hours: ${gym.openingHours}`);
  return parts.join('\n');
}

/** Plain text -> simple, safe HTML email (paragraphs and line breaks only). */
export function textToHtml(text, gymName) {
  const paragraphs = String(text)
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 12px">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#0f172a;max-width:560px">
${paragraphs}
<p style="margin:16px 0 0;color:#64748b;font-size:12px">${escapeHtml(gymName)} · sent by GymSmart AI</p>
</div>`;
}

// ---------------------------------------------------------------- message templates

// Memberships store the amount paid in paisa (paidTotalMinor).
function paidPkr(membership) {
  return Number(membership?.paidTotalMinor || 0) / 100;
}

export function welcomeMessage({ gym, member, membership, plan }) {
  const first = String(member.fullName || '').split(' ')[0] || 'there';
  const lines = [`Welcome to ${gym.name}, ${first}! 🎉`, '', `You are now a member. Your member code is ${member.memberCode}.`];
  if (membership && plan) {
    lines.push(
      '',
      `Plan: ${plan.name}`,
      `Start: ${formatGymDate(membership.startDate)}`,
      `Valid until: ${formatGymDate(membership.endDate)}`,
      `Fee: ${formatPkr(membership.pricePkr)}`
    );
    const paid = paidPkr(membership);
    const due = Math.max(0, Number(membership.pricePkr || 0) - paid);
    lines.push(due > 0 ? `Paid: ${formatPkr(paid)} · Remaining: ${formatPkr(due)}` : 'Payment: fully paid');
  }
  const contact = gymContactLine(gym);
  lines.push('', 'Show your member code at the front desk when you check in.', ...(contact ? ['', contact] : []), '', `See you at ${gym.name}!`);
  return { subject: `Welcome to ${gym.name}, ${first}!`, text: lines.join('\n') };
}

export function paymentReceiptMessage({ gym, member, payment, plan, balance }) {
  const first = String(member.fullName || '').split(' ')[0] || 'there';
  const lines = [
    `Hi ${first}, we received your payment. Thank you!`,
    '',
    `Receipt: ${payment.receiptNo || '-'}`,
    `Amount: ${formatPkr(payment.amountPaid)}`,
    `Method: ${String(payment.method || '').replace(/_/g, ' ')}`,
    `Date: ${formatGymDate(payment.paidAt || payment.createdAt || new Date())}`,
  ];
  if (plan?.name) lines.push(`Plan: ${plan.name}`);
  const remaining = Number(balance?.remainingBalance);
  if (Number.isFinite(remaining)) {
    lines.push(remaining > 0 ? `Remaining balance: ${formatPkr(remaining)}` : 'Your membership is now fully paid.');
  }
  lines.push('', `— ${gym.name}`);
  return { subject: `Payment receipt ${payment.receiptNo || ''} – ${gym.name}`.trim(), text: lines.join('\n') };
}

export function renewalConfirmationMessage({ gym, member, membership, plan }) {
  const first = String(member.fullName || '').split(' ')[0] || 'there';
  const due = Math.max(0, Number(membership.pricePkr || 0) - paidPkr(membership));
  const lines = [
    `Hi ${first}, your ${gym.name} membership has been renewed. ✅`,
    '',
    `Plan: ${plan?.name || '-'}`,
    `From: ${formatGymDate(membership.startDate)}`,
    `Valid until: ${formatGymDate(membership.endDate)}`,
    due > 0 ? `Remaining to pay: ${formatPkr(due)}` : 'Payment: fully paid',
    '',
    'Thank you for staying with us!',
  ];
  return { subject: `Membership renewed – valid until ${formatGymDate(membership.endDate)}`, text: lines.join('\n') };
}

export function renewalRequestMessage({ gym, member, approved, membership, plan, notes }) {
  const first = String(member.fullName || '').split(' ')[0] || 'there';
  const lines = approved
    ? [
        `Hi ${first}, your renewal request at ${gym.name} was approved. ✅`,
        '',
        `Plan: ${plan?.name || '-'}`,
        ...(membership ? [`From: ${formatGymDate(membership.startDate)}`, `Valid until: ${formatGymDate(membership.endDate)}`] : []),
      ]
    : [`Hi ${first}, your renewal request at ${gym.name} could not be approved this time.`];
  if (notes) lines.push('', `Note from the gym: ${notes}`);
  if (!approved) {
    const contact = gymContactLine(gym);
    lines.push('', 'Please contact the front desk if you have any questions.', ...(contact ? [contact] : []));
  }
  return {
    subject: approved ? `Renewal approved – ${gym.name}` : `About your renewal request – ${gym.name}`,
    text: lines.join('\n'),
  };
}

/** Where members sign in: PUBLIC_APP_URL, else the first non-local CLIENT_ORIGIN, else the live site. */
export function publicAppUrl(env = process.env) {
  const candidates = [env.PUBLIC_APP_URL, ...String(env.CLIENT_ORIGIN || '').split(',')]
    .map((v) => String(v || '').trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return candidates.find((u) => !/localhost|127\.0\.0\.1/.test(u)) || 'https://gymsmart-ai.vercel.app';
}

/** Member portal sign-in details. The password appears as SECRET_MASK and is filled in when sent. */
export function portalAccessMessage({ gym, member, env }) {
  const first = String(member.fullName || '').trim().split(/\s+/)[0] || 'there';
  const link = `${publicAppUrl(env)}/portal/login?gym=${encodeURIComponent(gym.slug || '')}`;
  return {
    subject: `Your member portal at ${gym.name}`,
    text: [
      `Hi ${first},`,
      '',
      `Your member portal at ${gym.name} is ready. There you can see your membership, payments and attendance, show your check-in QR code and request a renewal.`,
      '',
      `Sign in: ${link}`,
      `Member ID: ${member.memberCode} (your phone number or email also work)`,
      `Password: ${SECRET_MASK}`,
      '',
      'Please change your password after you sign in. Never share it with anyone.',
    ].join('\n'),
  };
}

// ---------------------------------------------------------------- sending

async function sendEmailNow(doc, gymName, secret = '') {
  try {
    const text = withSecret(doc.text, secret);
    await sendMail({
      to: doc.recipient,
      subject: doc.subject || gymName,
      text,
      html: doc.html || textToHtml(text, gymName),
      fromName: gymName,
    });
    await CustomerMessage.updateOne({ _id: doc._id }, { $set: { status: 'sent', sentAt: new Date(), lastError: '' }, $inc: { attemptCount: 1 } });
    return 'sent';
  } catch (error) {
    const code = String(error?.code || error?.message || 'email_failed').slice(0, 80);
    await CustomerMessage.updateOne({ _id: doc._id }, { $set: { status: 'failed', lastError: code }, $inc: { attemptCount: 1 } });
    logEvent('error', 'customer_email_failed', { gymId: String(doc.gym), kind: doc.kind, errorCode: code });
    return 'failed';
  }
}

async function createOnce(fields) {
  try {
    return await CustomerMessage.create(fields);
  } catch (error) {
    if (error?.code === 11000) return null; // already sent for this event
    throw error;
  }
}

/**
 * Send a notification by email and/or WhatsApp. `dedupeKey` (optional) makes it happen once per
 * channel. Never throws: the business action (payment, member, ...) has already succeeded.
 * Returns { email, whatsapp }: sent, queued, failed, skipped, duplicate or off.
 */
export async function notifyCustomer({
  gymId,
  kind,
  memberId = null,
  inquiryId = null,
  email = '',
  phone = '',
  subject = '',
  text,
  html = '',
  author = 'template',
  userId = null,
  dedupeKey = '',
  channels = ['email', 'whatsapp'],
  secret = '',
}) {
  const result = { email: 'off', whatsapp: 'off' };
  try {
    // Members registered before automations existed have placeholder phones and emails: they are
    // never messaged automatically (receipts, renewals, portal details, reminders...).
    if (memberId) {
      const target = await Member.findOne({ _id: memberId, gym: gymId }).select('chatwootOnboarding').lean();
      if (!target?.chatwootOnboarding?.status) return result;
    }
    const gym = await Gym.findById(gymId).select('name').lean();
    const gymName = gym?.name || 'Your gym';
    const base = { gym: gymId, member: memberId, inquiry: inquiryId, kind, subject, text, author, createdBy: userId };

    const to = cleanEmailAddress(email);
    if (channels.includes('email') && to) {
      const doc = await createOnce({
        ...base,
        html,
        channel: 'email',
        recipient: to,
        status: isMailConfigured() ? 'sending' : 'skipped',
        lastError: isMailConfigured() ? '' : 'email_not_configured',
        ...(dedupeKey ? { dedupeKey: `${dedupeKey}:email` } : {}),
      });
      result.email = !doc ? 'duplicate' : doc.status === 'skipped' ? 'skipped' : await sendEmailNow(doc, gymName, secret);
    }

    const chatId = phone ? normalizePakistaniWhatsAppNumber(String(phone)) : null;
    let sealed = '';
    if (secret) {
      try {
        sealed = encryptIntegrationSecret(secret);
      } catch {
        sealed = ''; // no encryption key: a secret is never queued in readable form
      }
    }
    if (channels.includes('whatsapp') && chatId && (!secret || sealed)) {
      const doc = await createOnce({
        ...(sealed ? { secret: sealed } : {}),
        ...base,
        channel: 'whatsapp',
        recipient: chatId.replace(/@c\.us$/, ''),
        status: 'queued',
        nextAttemptAt: new Date(),
        ...(dedupeKey ? { dedupeKey: `${dedupeKey}:whatsapp` } : {}),
      });
      result.whatsapp = doc ? 'queued' : 'duplicate';
      // Where the worker runs (the gym computer), send right away instead of waiting for its tick.
      if (doc && workerTimer && backgroundWorkersEnabled()) processCustomerMessages().catch(() => {});
    }
  } catch (error) {
    logEvent('error', 'customer_notify_error', { gymId: String(gymId), kind, errorCode: error?.code || error?.message || 'error' });
  }
  return result;
}

/** Worker step: send queued WhatsApp notifications through WAHA (gym computer only). */
export async function processCustomerMessages({ fetchImpl = fetch, now = new Date() } = {}) {
  if (cycleRunning) return { sent: 0, failed: 0 };
  cycleRunning = true;
  let sent = 0;
  let failed = 0;
  try {
    // New members go into Chatwoot (assigned to the AI agent) before their welcome is posted there.
    await onboardNewMembersInChatwoot({ fetchImpl, now }).catch(() => 0);
    // A send that never finished (crash, laptop off) might have arrived: fail it, never resend.
    await CustomerMessage.updateMany(
      { channel: 'whatsapp', status: 'sending', sendingAt: { $lte: new Date(now.getTime() - STALE_SENDING_MS) } },
      { $set: { status: 'failed', lastError: 'send_interrupted_unknown', secret: '' } }
    );
    for (let i = 0; i < 25; i += 1) {
      const doc = await CustomerMessage.findOneAndUpdate(
        { channel: 'whatsapp', status: 'queued', nextAttemptAt: { $lte: now } },
        { $set: { status: 'sending', sendingAt: new Date() }, $inc: { attemptCount: 1 } },
        { sort: { nextAttemptAt: 1 }, returnDocument: 'after' }
      );
      if (!doc) break;
      try {
        const sealed = (await CustomerMessage.findById(doc._id).select('+secret').lean())?.secret || '';
        const text = sealed ? withSecret(doc.text, decryptIntegrationSecret(sealed)) : doc.text;
        const providerMessageId = await sendWahaText({ gymId: doc.gym, phone: doc.recipient, text, fetchImpl });
        await CustomerMessage.updateOne(
          { _id: doc._id },
          { $set: { status: 'sent', sentAt: new Date(), lastError: '', providerMessageId: providerMessageId || '', secret: '' } }
        );
        sent += 1;
        logEvent('info', 'customer_whatsapp_sent', { gymId: String(doc.gym), kind: doc.kind, messageId: String(doc._id) });
        // Members' notifications also go into their Chatwoot conversation (adds new members there).
        if (doc.member && NOTICE_LABELS[doc.kind]) {
          await addMemberNoticeToChatwoot({
            gymId: doc.gym,
            memberId: doc.member,
            noticeId: doc._id,
            text: `${NOTICE_LABELS[doc.kind]} sent on WhatsApp by GymSmart:\n\n${doc.text}`,
            fetchImpl,
          });
        }
      } catch (error) {
        const code = String(error?.message || 'whatsapp_failed').slice(0, 80);
        // Retry only when WAHA was certainly not reached; an unknown outcome (timeout) is final.
        const unknownOutcome = /unknown|timeout/i.test(code);
        const retry = !unknownOutcome && doc.attemptCount < MAX_WHATSAPP_ATTEMPTS;
        await CustomerMessage.updateOne(
          { _id: doc._id },
          {
            $set: {
              status: retry ? 'queued' : 'failed',
              nextAttemptAt: retry ? new Date(Date.now() + RETRY_DELAY_MS * doc.attemptCount) : null,
              lastError: code,
              ...(retry ? {} : { secret: '' }),
            },
          }
        );
        if (!retry) failed += 1;
        logEvent('error', 'customer_whatsapp_failed', { gymId: String(doc.gym), kind: doc.kind, errorCode: code, retry });
      }
    }
  } finally {
    cycleRunning = false;
  }
  return { sent, failed };
}

export function startCustomerMessageWorker() {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    processCustomerMessages().catch((error) => {
      logEvent('error', 'customer_message_cycle_failed', { errorCode: error?.message || 'worker_error' });
    });
  }, WORKER_INTERVAL_MS);
  workerTimer.unref();
}

/** Messages for one member or inquiry, oldest first (for the UI's message history). */
export async function listCustomerMessages({ gymId, memberId, inquiryId, limit = 100 }) {
  const filter = { gym: gymId };
  if (memberId) filter.member = memberId;
  if (inquiryId) filter.inquiry = inquiryId;
  return CustomerMessage.find(filter)
    .select('kind channel direction recipient subject text author status lastError sentAt createdAt createdBy')
    .populate('createdBy', 'name')
    .sort({ createdAt: 1 })
    .limit(limit)
    .lean();
}
