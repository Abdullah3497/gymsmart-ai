import { Gym, GymInquiry, MembershipPlan } from '../models/index.js';
import { startOfGymDay } from '../utils/dates.js';
import { notify } from './notifications.js';
import { normalizePakistaniWhatsAppNumber, sendWahaText } from './waha.js';

// A public form can be abused; past this many WhatsApp alerts a day the bell still gets every inquiry.
export const INQUIRY_WHATSAPP_ALERTS_PER_DAY = 20;

function logEvent(level, event, details = {}) {
  if (process.env.NODE_ENV === 'test') return;
  console[level === 'error' ? 'error' : 'log'](JSON.stringify({ level, event, ...details, at: new Date().toISOString() }));
}

function inquiriesLink() {
  const origin = String(process.env.CLIENT_ORIGIN || '').split(',')[0].trim().replace(/\/$/, '');
  return origin ? `${origin}/inquiries` : '';
}

export function inquiryAlertText({ gymName, inquiry, planName }) {
  const message = inquiry.message.length > 400 ? `${inquiry.message.slice(0, 400)}…` : inquiry.message;
  const link = inquiriesLink();
  return [
    `New inquiry on the ${gymName} public page`,
    '',
    `Name: ${inquiry.name}`,
    `Phone: ${inquiry.phone}`,
    inquiry.email ? `Email: ${inquiry.email}` : '',
    planName ? `Interested in: ${planName}` : '',
    `Message: ${message}`,
    link ? `\nOpen in GymSmart: ${link}` : '',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

/**
 * Tell the gym about a new public-page inquiry: an in-app notification (bell), and a WhatsApp
 * message to the owner's alert number when one is set. Never throws; the inquiry is already saved.
 */
export async function alertNewInquiry({ gymId, inquiry, fetchImpl = fetch, now = new Date() }) {
  try {
    // The alert number is private; it is read here, never through the public gym lookup.
    const gym = await Gym.findById(gymId).select('name inquiryAlertWhatsapp').lean();
    if (!gym) return 'error';
    const plan = inquiry.interestedPlan
      ? await MembershipPlan.findOne({ _id: inquiry.interestedPlan, gym: gym._id }).select('name').lean()
      : null;
    const planName = plan?.name || '';

    await notify({
      gymId: gym._id,
      type: 'inquiry',
      title: `New inquiry from ${inquiry.name}`,
      body: [inquiry.phone, planName, inquiry.message.slice(0, 160)].filter(Boolean).join(' · '),
      link: '/inquiries',
      permission: 'members',
      dedupeKey: `inquiry:${inquiry._id}`,
    });

    const target = normalizePakistaniWhatsAppNumber(gym.inquiryAlertWhatsapp || '');
    if (!target) return 'no_whatsapp';

    const sentToday = await GymInquiry.countDocuments({
      gym: gym._id,
      'whatsappAlert.status': { $in: ['sending', 'sent'] },
      'whatsappAlert.at': { $gte: startOfGymDay(now) },
    });
    if (sentToday >= INQUIRY_WHATSAPP_ALERTS_PER_DAY) {
      await GymInquiry.updateOne({ _id: inquiry._id, gym: gym._id }, { $set: { 'whatsappAlert.status': 'skipped_limit', 'whatsappAlert.at': now } });
      logEvent('info', 'inquiry_whatsapp_alert_skipped', { gymId: String(gym._id), reason: 'daily_limit' });
      return 'skipped_limit';
    }

    // Claim the alert so it is sent at most once per inquiry.
    const claimed = await GymInquiry.findOneAndUpdate(
      { _id: inquiry._id, gym: gym._id, 'whatsappAlert.status': { $in: ['', null] } },
      { $set: { 'whatsappAlert.status': 'sending', 'whatsappAlert.at': now } },
      { returnDocument: 'after' }
    );
    if (!claimed) return 'duplicate';

    try {
      await sendWahaText({ gymId: gym._id, phone: gym.inquiryAlertWhatsapp, text: inquiryAlertText({ gymName: gym.name, inquiry, planName }), fetchImpl });
      await GymInquiry.updateOne({ _id: inquiry._id }, { $set: { 'whatsappAlert.status': 'sent', 'whatsappAlert.at': new Date() } });
      logEvent('info', 'inquiry_whatsapp_alert_sent', { gymId: String(gym._id), inquiryId: String(inquiry._id) });
      return 'sent';
    } catch (error) {
      // Not retried: a timeout may still have delivered it, and the bell already has the inquiry.
      const errorCode = String(error?.message || 'error').slice(0, 80);
      await GymInquiry.updateOne({ _id: inquiry._id }, { $set: { 'whatsappAlert.status': 'failed', 'whatsappAlert.errorCode': errorCode } });
      logEvent('error', 'inquiry_whatsapp_alert_failed', { gymId: String(gym._id), inquiryId: String(inquiry._id), errorCode });
      return 'failed';
    }
  } catch (error) {
    logEvent('error', 'inquiry_alert_error', { gymId: String(gymId), errorCode: error?.code || error?.message || 'error' });
    return 'error';
  }
}
