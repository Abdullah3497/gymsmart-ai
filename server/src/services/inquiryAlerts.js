import { Gym, GymInquiry, MembershipPlan } from '../models/index.js';
import { startOfGymDay } from '../utils/dates.js';
import { cleanEmailAddress, isMailConfigured, sendMail } from './mailer.js';
import { backgroundWorkersEnabled } from '../config/env.js';
import { notify } from './notifications.js';
import { normalizePakistaniWhatsAppNumber, sendWahaText } from './waha.js';

// A public form can be abused; past this many alerts a day per channel, the bell still gets every inquiry.
export const INQUIRY_ALERTS_PER_DAY = 20;
export const INQUIRY_WHATSAPP_ALERTS_PER_DAY = INQUIRY_ALERTS_PER_DAY;

function logEvent(level, event, details = {}) {
  if (process.env.NODE_ENV === 'test') return;
  console[level === 'error' ? 'error' : 'log'](JSON.stringify({ level, event, ...details, at: new Date().toISOString() }));
}

function inquiriesLink() {
  const origin = String(process.env.CLIENT_ORIGIN || '').split(',')[0].trim().replace(/\/$/, '');
  return origin ? `${origin}/inquiries` : '';
}

function shortMessage(inquiry) {
  return inquiry.message.length > 400 ? `${inquiry.message.slice(0, 400)}…` : inquiry.message;
}

export function inquiryAlertText({ gymName, inquiry, planName }) {
  const link = inquiriesLink();
  return [
    `New inquiry on the ${gymName} public page`,
    '',
    `Name: ${inquiry.name}`,
    inquiry.phone ? `Phone: ${inquiry.phone}` : null,
    inquiry.email ? `Email: ${inquiry.email}` : null,
    planName ? `Interested in: ${planName}` : null,
    `Message: ${shortMessage(inquiry)}`,
    link ? `\nOpen in GymSmart: ${link}` : null,
  ]
    .filter((line) => line !== null)
    .join('\n');
}

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function inquiryAlertEmail({ gymName, inquiry, planName, replyTo }) {
  const link = inquiriesLink();
  const rows = [
    ['Name', inquiry.name],
    ['Phone', inquiry.phone || ''],
    ['Email', inquiry.email || ''],
    ['Interested in', planName || ''],
  ].filter(([, value]) => value);
  const note = replyTo
    ? `Reply to this email to answer ${inquiry.name} directly.`
    : `${inquiry.name} did not leave an email address; contact them by phone or WhatsApp.`;
  const text = `${inquiryAlertText({ gymName, inquiry, planName })}\n\n${note}`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#0f172a;max-width:560px">
<p style="font-size:16px;margin:0 0 12px"><strong>New inquiry on the ${escapeHtml(gymName)} public page</strong></p>
<table style="border-collapse:collapse;margin-bottom:12px">${rows
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#64748b">${escapeHtml(k)}</td><td style="padding:4px 0">${escapeHtml(v)}</td></tr>`)
    .join('')}</table>
<p style="margin:0 0 4px;color:#64748b">Message</p>
<p style="margin:0 0 16px;white-space:pre-wrap;background:#f8fafc;border-radius:8px;padding:10px 12px">${escapeHtml(shortMessage(inquiry))}</p>
<p style="margin:0 0 8px">${escapeHtml(note)}</p>
${link ? `<p style="margin:0"><a href="${escapeHtml(link)}">Open Inquiries in GymSmart</a></p>` : ''}
</div>`;
  return { subject: `New inquiry: ${inquiry.name} (${gymName})`, text, html };
}

// Runs one alert channel at most once per inquiry, within the daily cap, recording the outcome
// on the inquiry under `field` (whatsappAlert / emailAlert). Never retried automatically.
async function runChannel({ gymId, inquiry, field, now, send }) {
  const sentToday = await GymInquiry.countDocuments({
    gym: gymId,
    [`${field}.status`]: { $in: ['sending', 'sent'] },
    [`${field}.at`]: { $gte: startOfGymDay(now) },
  });
  if (sentToday >= INQUIRY_ALERTS_PER_DAY) {
    await GymInquiry.updateOne({ _id: inquiry._id, gym: gymId }, { $set: { [`${field}.status`]: 'skipped_limit', [`${field}.at`]: now } });
    logEvent('info', 'inquiry_alert_skipped', { gymId: String(gymId), channel: field, reason: 'daily_limit' });
    return 'skipped_limit';
  }
  const claimed = await GymInquiry.findOneAndUpdate(
    { _id: inquiry._id, gym: gymId, [`${field}.status`]: { $in: ['', null] } },
    { $set: { [`${field}.status`]: 'sending', [`${field}.at`]: now } },
    { returnDocument: 'after' }
  );
  if (!claimed) return 'duplicate';
  try {
    await send();
    await GymInquiry.updateOne({ _id: inquiry._id }, { $set: { [`${field}.status`]: 'sent', [`${field}.at`]: new Date() } });
    logEvent('info', 'inquiry_alert_sent', { gymId: String(gymId), channel: field, inquiryId: String(inquiry._id) });
    return 'sent';
  } catch (error) {
    // A timeout may still have delivered it, and the bell already has the inquiry, so no retry.
    const errorCode = String(error?.code || error?.message || 'error').slice(0, 80);
    await GymInquiry.updateOne({ _id: inquiry._id }, { $set: { [`${field}.status`]: 'failed', [`${field}.errorCode`]: errorCode } });
    logEvent('error', 'inquiry_alert_failed', { gymId: String(gymId), channel: field, inquiryId: String(inquiry._id), errorCode });
    return 'failed';
  }
}

/**
 * Tell the gym about a new public-page inquiry: an in-app notification (bell), plus a WhatsApp
 * message and/or an email to the owner's alert number/address when set. The email's Reply-To is
 * the visitor's address, so replying answers them. Never throws; the inquiry is already saved.
 * Returns { whatsapp, email } outcomes: sent, failed, duplicate, skipped_limit or off.
 */
export async function alertNewInquiry({ gymId, inquiry, fetchImpl = fetch, now = new Date() }) {
  try {
    // Alert targets are private; they are read here, never through the public gym lookup.
    const gym = await Gym.findById(gymId).select('name inquiryAlertWhatsapp inquiryAlertEmail').lean();
    if (!gym) return { whatsapp: 'off', email: 'off' };
    const plan = inquiry.interestedPlan
      ? await MembershipPlan.findOne({ _id: inquiry.interestedPlan, gym: gymId }).select('name').lean()
      : null;
    const planName = plan?.name || '';

    await notify({
      gymId,
      type: 'inquiry',
      title: `New inquiry from ${inquiry.name}`,
      body: [inquiry.phone, planName, inquiry.message.slice(0, 160)].filter(Boolean).join(' · '),
      link: '/inquiries',
      permission: 'members',
      dedupeKey: `inquiry:${inquiry._id}`,
    });

    const alertEmail = cleanEmailAddress(gym.inquiryAlertEmail);
    const [whatsapp, email] = await Promise.all([
      // WhatsApp goes through the gym's locally hosted WAHA, which a hosted copy cannot reach.
      backgroundWorkersEnabled() && normalizePakistaniWhatsAppNumber(gym.inquiryAlertWhatsapp || '')
        ? runChannel({
            gymId, inquiry, field: 'whatsappAlert', now,
            send: () => sendWahaText({ gymId, phone: gym.inquiryAlertWhatsapp, text: inquiryAlertText({ gymName: gym.name, inquiry, planName }), fetchImpl }),
          })
        : 'off',
      alertEmail && isMailConfigured()
        ? runChannel({
            gymId, inquiry, field: 'emailAlert', now,
            send: () => {
              const replyTo = cleanEmailAddress(inquiry.email);
              return sendMail({ to: alertEmail, replyTo, fromName: `${gym.name} via GymSmart`, ...inquiryAlertEmail({ gymName: gym.name, inquiry, planName, replyTo }) });
            },
          })
        : 'off',
    ]);
    return { whatsapp, email };
  } catch (error) {
    logEvent('error', 'inquiry_alert_error', { gymId: String(gymId), errorCode: error?.code || error?.message || 'error' });
    return { whatsapp: 'error', email: 'error' };
  }
}
