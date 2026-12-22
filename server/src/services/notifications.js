import { Gym, Notification } from '../models/index.js';

function logEvent(level, event, details = {}) {
  if (process.env.NODE_ENV === 'test') return;
  console[level === 'error' ? 'error' : 'log'](JSON.stringify({ level, event, ...details, at: new Date().toISOString() }));
}

// Which notification preference controls each type. 'system' notifications are always created.
const PREF_FOR_TYPE = {
  expiry: 'expiryAlerts',
  payment: 'paymentAlerts',
  attendance: 'attendanceDigest',
  inquiry: 'inquiryAlerts',
};

/**
 * Create an in-app notification if the gym's preferences allow it. dedupeKey makes repeated
 * calls (e.g. a daily job re-running) create it only once. Never throws.
 */
export async function notify({ gymId, type, title, body = '', link = '', permission = '', dedupeKey = null }) {
  try {
    const pref = PREF_FOR_TYPE[type];
    if (pref) {
      const gym = await Gym.findById(gymId).select('notificationPrefs');
      if (gym?.notificationPrefs?.[pref] === false) return null;
    }
    return await Notification.create({ gym: gymId, type, title, body, link, permission, dedupeKey });
  } catch (error) {
    if (error?.code === 11000) return null; // already notified
    logEvent('error', 'notification_create_failed', { gymId: String(gymId), errorCode: error?.code || 'error' });
    return null;
  }
}

/** Notifications the user may see: owners see all; staff see those for permissions they hold. */
export function visibleNotificationFilter(user, gymId) {
  if (user.role === 'owner') return { gym: gymId };
  const granted = Object.entries(user.permissions || {})
    .filter(([, value]) => value)
    .map(([key]) => key);
  return { gym: gymId, permission: { $in: ['', ...granted] } };
}
