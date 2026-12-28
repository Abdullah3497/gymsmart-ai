import bcrypt from 'bcryptjs';
import { Gym, User } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { signToken, sanitizeUser } from '../middleware/auth.js';
import { encryptIntegrationSecret } from '../utils/integrationSecrets.js';
import { slugify } from '../services/gymSlug.js';
import { normalizePakistaniWhatsAppNumber } from '../services/waha.js';
import { cleanEmailAddress, isMailConfigured } from '../services/mailer.js';

function validateChatwootUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new AppError('Chatwoot URL is invalid', 400);
  }
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(process.env.NODE_ENV !== 'production' && localHost && url.protocol === 'http:'))
  ) {
    throw new AppError('Chatwoot URL must use HTTPS', 400);
  }
  return url.origin;
}

function validChatwootId(value) {
  return typeof value === 'string' && /^[1-9]\d*$/.test(value);
}

export const getChatwootIntegration = asyncHandler(async (req, res) => {
  const gym = await Gym.findById(req.gymId).select(
    '+chatwootBaseUrl +chatwootAccountId +chatwootInboxId +chatwootApiTokenEncrypted +chatwootWebhookSecretEncrypted'
  );
  if (!gym) throw new AppError('Gym not found', 404);
  res.json({
    configured: Boolean(
      gym.chatwootBaseUrl &&
        gym.chatwootAccountId &&
        gym.chatwootInboxId &&
        gym.chatwootApiTokenEncrypted &&
        gym.chatwootWebhookSecretEncrypted
    ),
    baseUrl: gym.chatwootBaseUrl || '',
    accountId: gym.chatwootAccountId || '',
    inboxId: gym.chatwootInboxId || '',
    apiTokenConfigured: Boolean(gym.chatwootApiTokenEncrypted),
    aiApiTokenConfigured: Boolean(gym.chatwootAiApiTokenEncrypted),
    webhookSecretConfigured: Boolean(gym.chatwootWebhookSecretEncrypted),
  });
});

export const updateChatwootIntegration = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const { baseUrl, accountId, inboxId, clearAiApiToken } = body;
  // A blank secret field means "keep the current value".
  const blankToUndefined = (value) => (value === '' ? undefined : value);
  const apiToken = blankToUndefined(body.apiToken);
  const aiApiToken = blankToUndefined(body.aiApiToken);
  const webhookSecret = blankToUndefined(body.webhookSecret);
  if (!validChatwootId(accountId) || !validChatwootId(inboxId)) {
    throw new AppError('Valid Chatwoot account and inbox IDs are required', 400);
  }
  if (
    (apiToken !== undefined &&
      (typeof apiToken !== 'string' || apiToken.length < 16 || apiToken.length > 4096)) ||
    (aiApiToken !== undefined &&
      (typeof aiApiToken !== 'string' || aiApiToken.length < 16 || aiApiToken.length > 4096)) ||
    (webhookSecret !== undefined &&
      (typeof webhookSecret !== 'string' || webhookSecret.length < 24 || webhookSecret.length > 4096))
  ) {
    throw new AppError('Chatwoot credentials are invalid', 400);
  }

  const gym = await Gym.findById(req.gymId).select(
    '+chatwootBaseUrl +chatwootAccountId +chatwootInboxId +chatwootApiTokenEncrypted +chatwootWebhookSecretEncrypted +chatwootAiApiTokenEncrypted'
  );
  if (!gym) throw new AppError('Gym not found', 404);
  if (!apiToken && !gym.chatwootApiTokenEncrypted) {
    throw new AppError('Chatwoot API token is required', 400);
  }
  if (!webhookSecret && !gym.chatwootWebhookSecretEncrypted) {
    throw new AppError('Chatwoot webhook secret is required', 400);
  }

  gym.chatwootBaseUrl = validateChatwootUrl(baseUrl);
  gym.chatwootAccountId = accountId;
  gym.chatwootInboxId = inboxId;
  if (apiToken) gym.chatwootApiTokenEncrypted = encryptIntegrationSecret(apiToken);
  if (webhookSecret) gym.chatwootWebhookSecretEncrypted = encryptIntegrationSecret(webhookSecret);
  if (aiApiToken) gym.chatwootAiApiTokenEncrypted = encryptIntegrationSecret(aiApiToken);
  else if (clearAiApiToken === true) gym.chatwootAiApiTokenEncrypted = undefined;
  try {
    await gym.save();
  } catch (error) {
    if (error.code === 11000) {
      throw new AppError('This Chatwoot account is already assigned to another gym', 409);
    }
    throw error;
  }

  res.json({
    configured: true,
    baseUrl: gym.chatwootBaseUrl,
    accountId: gym.chatwootAccountId,
    inboxId: gym.chatwootInboxId,
    apiTokenConfigured: true,
    aiApiTokenConfigured: Boolean(gym.chatwootAiApiTokenEncrypted),
    webhookSecretConfigured: true,
  });
});

export const updateGym = asyncHandler(async (req, res) => {
  const gym = await Gym.findById(req.gymId);
  const {
    name,
    slug,
    tagline,
    description,
    phone,
    whatsappNumber,
    email,
    address,
    city,
    openingHours,
    logoUrl,
    facilities,
    services,
    publicEnabled,
    paymentMethods,
    subscriptionPlan,
    notificationPrefs,
    whatsappAutoReply,
    inquiryAlertWhatsapp,
    inquiryAlertEmail,
    allowPartialActivation,
    staffCanOverrideCheckIn,
    automations,
  } = req.body;
  if (automations !== undefined) {
    if (!automations || typeof automations !== 'object' || Array.isArray(automations)) {
      throw new AppError('Automation settings are invalid', 400);
    }
    const next = { ...(gym.automations?.toObject?.() || gym.automations || {}) };
    for (const key of ['missYou', 'dailyReport']) {
      if (automations[key] === undefined) continue;
      if (typeof automations[key] !== 'boolean') throw new AppError(`${key} must be true or false`, 400);
      next[key] = automations[key];
    }
    if (automations.missYouAfterDays !== undefined) {
      const days = Number(automations.missYouAfterDays);
      if (!Number.isInteger(days) || days < 2 || days > 30) throw new AppError('Days absent must be between 2 and 30', 400);
      next.missYouAfterDays = days;
    }
    if (automations.dailyReportHour !== undefined) {
      const hour = Number(automations.dailyReportHour);
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new AppError('Report hour must be between 0 and 23', 400);
      next.dailyReportHour = hour;
    }
    gym.automations = next;
  }
  for (const [key, value] of Object.entries({ allowPartialActivation, staffCanOverrideCheckIn })) {
    if (value === undefined) continue;
    if (typeof value !== 'boolean') throw new AppError(`${key} must be true or false`, 400);
    gym[key] = value;
  }
  if (whatsappAutoReply !== undefined) {
    if (typeof whatsappAutoReply !== 'boolean') throw new AppError('whatsappAutoReply must be true or false', 400);
    gym.whatsappAutoReply = whatsappAutoReply;
  }
  if (inquiryAlertWhatsapp !== undefined) {
    const raw = String(inquiryAlertWhatsapp ?? '').trim();
    if (raw && !normalizePakistaniWhatsAppNumber(raw)) {
      throw new AppError('Enter a valid WhatsApp number for inquiry alerts, e.g. 0300-1234567', 400);
    }
    gym.inquiryAlertWhatsapp = raw.slice(0, 40);
  }
  if (inquiryAlertEmail !== undefined) {
    const raw = String(inquiryAlertEmail ?? '').trim().toLowerCase();
    if (raw && !cleanEmailAddress(raw)) throw new AppError('Enter a valid email address for inquiry alerts', 400);
    gym.inquiryAlertEmail = raw;
  }
  if (name !== undefined) gym.name = name;
  if (slug !== undefined) {
    const cleanSlug = slugify(slug);
    const clash = await Gym.findOne({ slug: cleanSlug, _id: { $ne: gym._id } }).select('_id');
    if (clash) throw new AppError('This storefront URL slug is already taken', 409);
    gym.slug = cleanSlug;
  }
  if (tagline !== undefined) gym.tagline = String(tagline).trim().slice(0, 160);
  if (description !== undefined) gym.description = String(description).trim().slice(0, 2000);
  if (phone !== undefined) gym.phone = phone;
  if (whatsappNumber !== undefined) gym.whatsappNumber = String(whatsappNumber).trim();
  if (email !== undefined) gym.email = email;
  if (address !== undefined) gym.address = address;
  if (city !== undefined) gym.city = city;
  if (openingHours !== undefined) gym.openingHours = String(openingHours).trim().slice(0, 160);
  if (logoUrl !== undefined) gym.logoUrl = logoUrl;
  if (Array.isArray(facilities)) {
    gym.facilities = facilities.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 24);
  }
  if (Array.isArray(services)) {
    gym.services = services
      .filter((item) => item && String(item.title || '').trim())
      .map((item) => ({
        title: String(item.title).trim().slice(0, 100),
        description: String(item.description || '').trim().slice(0, 300),
      }))
      .slice(0, 16);
  }
  if (publicEnabled !== undefined) gym.publicEnabled = Boolean(publicEnabled);
  if (Array.isArray(paymentMethods)) {
    const normalized = Array.from(
      new Set(
        paymentMethods
          .map((m) => String(m || '').trim().toLowerCase().replace(/\s+/g, '_'))
          .filter((m) => /^[a-z0-9_-]{2,40}$/.test(m))
      )
    );
    if (!normalized.length) {
      throw new AppError('At least one valid payment method is required', 400);
    }
    gym.paymentMethods = normalized;
  }
  if (subscriptionPlan && req.user.role === 'owner') gym.subscriptionPlan = subscriptionPlan;
  if (notificationPrefs !== undefined) {
    const allowed = ['expiryAlerts', 'paymentAlerts', 'attendanceDigest', 'inquiryAlerts'];
    if (!notificationPrefs || typeof notificationPrefs !== 'object' || Array.isArray(notificationPrefs)) {
      throw new AppError('Notification preferences are invalid', 400);
    }
    const next = { ...(gym.notificationPrefs?.toObject?.() || gym.notificationPrefs || {}) };
    for (const [key, value] of Object.entries(notificationPrefs)) {
      if (!allowed.includes(key) || typeof value !== 'boolean') {
        throw new AppError('Notification preferences are invalid', 400);
      }
      next[key] = value;
    }
    gym.notificationPrefs = next;
  }
  try {
    await gym.save();
  } catch (error) {
    if (error.code === 11000) throw new AppError('This storefront URL slug is already taken', 409);
    throw error;
  }
  res.json(gym);
});

export const updateProfile = asyncHandler(async (req, res) => {
  const { name, email } = req.body;
  if (name) req.user.name = name;
  if (email) {
    const clash = await User.findOne({ email: String(email).toLowerCase(), _id: { $ne: req.user._id } });
    if (clash) throw new AppError('Email already in use', 409);
    req.user.email = email;
  }
  await req.user.save();
  res.json(sanitizeUser(req.user));
});

export const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword) throw new AppError('Current and new password are required', 400);
  if (String(newPassword).length < 8) throw new AppError('New password must be at least 8 characters', 400);
  const ok = await req.user.comparePassword(currentPassword);
  if (!ok) throw new AppError('Current password is incorrect', 400);
  req.user.passwordHash = await bcrypt.hash(newPassword, 10);
  req.user.tokenVersion = (req.user.tokenVersion || 0) + 1; // sign out every other session
  await req.user.save();
  // This device stays signed in with a fresh token.
  res.json({ message: 'Password updated', token: signToken(req.user) });
});

// Whether email alerts can be sent at all (SMTP configured on the server). Never returns the settings themselves.
export const inquiryAlertStatus = asyncHandler(async (req, res) => {
  res.json({ emailConfigured: isMailConfigured() });
});
