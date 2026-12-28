import mongoose from 'mongoose';

const serviceSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 100 },
    description: { type: String, trim: true, default: '', maxlength: 300 },
  },
  { _id: false }
);

const gymSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, trim: true, lowercase: true },
    tagline: { type: String, trim: true, default: '', maxlength: 160 },
    description: { type: String, trim: true, default: '', maxlength: 2000 },
    phone: { type: String, trim: true, default: '' },
    whatsappNumber: { type: String, trim: true, default: '' },
    email: { type: String, trim: true, lowercase: true, default: '' },
    address: { type: String, trim: true, default: '' },
    city: { type: String, trim: true, default: '' },
    openingHours: { type: String, trim: true, default: 'Mon–Sat 6:00 AM – 10:00 PM', maxlength: 160 },
    logoUrl: { type: String, default: '' },
    facilities: { type: [String], default: [] },
    services: { type: [serviceSchema], default: [] },
    publicEnabled: { type: Boolean, default: true },
    paymentMethods: {
      type: [String],
      default: () => ['cash', 'bank_transfer', 'jazzcash', 'easypaisa'],
    },
    chatwootBaseUrl: { type: String, select: false },
    chatwootAccountId: { type: String, select: false },
    chatwootInboxId: { type: String, select: false },
    chatwootApiTokenEncrypted: { type: String, select: false },
    chatwootWebhookSecretEncrypted: { type: String, select: false },
    // Optional token of a separate Chatwoot agent (e.g. "GymSmart AI") so AI replies show under its name.
    chatwootAiApiTokenEncrypted: { type: String, select: false },
    // Gemini answers member WhatsApp messages (handing off to staff when needed). Off until the owner enables it.
    whatsappAutoReply: { type: Boolean, default: false },
    subscriptionPlan: { type: String, enum: ['starter', 'pro'], default: 'starter' },
    notificationPrefs: {
      expiryAlerts: { type: Boolean, default: true },
      paymentAlerts: { type: Boolean, default: true },
      attendanceDigest: { type: Boolean, default: false },
      inquiryAlerts: { type: Boolean, default: true },
    },
    // Optional number that gets a WhatsApp message (sent from the gym's WAHA session) for each new
    // public-page inquiry. Empty = off. Owner-only setting.
    inquiryAlertWhatsapp: { type: String, trim: true, default: '', maxlength: 40 },
    // Automatic messages run by the gym computer. "We miss you" goes only to members added since
    // automations existed (older records have placeholder phone numbers).
    automations: {
      missYou: { type: Boolean, default: true },
      missYouAfterDays: { type: Number, default: 5, min: 2, max: 30 },
      dailyReport: { type: Boolean, default: true },
      dailyReportHour: { type: Number, default: 21, min: 0, max: 23 }, // Pakistan time
    },
    lastDailyReportKey: { type: String, default: '' },
    // Optional address that gets an email per new inquiry (needs SMTP_* settings). Empty = off.
    inquiryAlertEmail: { type: String, trim: true, lowercase: true, default: '', maxlength: 160 },
    // Membership activation policy: full payment always activates; nothing paid never does
    // (unless the owner records complimentary/credit with a reason). Partial payment is configurable.
    allowPartialActivation: { type: Boolean, default: true },
    // Whether staff (not only the owner) may override a blocked check-in with a reason.
    staffCanOverrideCheckIn: { type: Boolean, default: false },
    lastDailyRunKey: { type: String, default: '' },
    receiptSeq: { type: Number, default: 0 },
    memberSeq: { type: Number, default: 0 },
    posSeq: { type: Number, default: 0 },
  },
  { timestamps: true }
);

gymSchema.index(
  { slug: 1 },
  { unique: true, partialFilterExpression: { slug: { $type: 'string' } } }
);
gymSchema.index(
  { chatwootAccountId: 1 },
  { unique: true, partialFilterExpression: { chatwootAccountId: { $type: 'string' } } }
);

export const Gym = mongoose.model('Gym', gymSchema);
