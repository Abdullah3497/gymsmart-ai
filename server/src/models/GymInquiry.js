import mongoose from 'mongoose';

const gymInquirySchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    // Optional since the public form asks for email instead; older inquiries all have one.
    phone: { type: String, trim: true, default: '', maxlength: 40 },
    email: { type: String, trim: true, lowercase: true, default: '', maxlength: 160 },
    interestedPlan: { type: mongoose.Schema.Types.ObjectId, ref: 'MembershipPlan', default: null },
    // 'web' = public-page form; 'whatsapp' = a non-member who messaged the gym's WhatsApp (a lead).
    source: { type: String, enum: ['web', 'whatsapp'], default: 'web', index: true },
    // The phone as a WhatsApp chat ID (923001234567@c.us), used to match later WhatsApp messages.
    whatsappChatId: { type: String, default: '', index: true },
    // The automatic answer sent to the visitor (AI-written, or a template when AI is unavailable).
    autoResponse: {
      status: { type: String, enum: ['', 'sending', 'sent', 'failed', 'skipped'], default: '' },
      author: { type: String, enum: ['', 'ai', 'template'], default: '' },
      at: { type: Date, default: null },
    },
    lastContactedAt: { type: Date, default: null },
    message: { type: String, required: true, trim: true, maxlength: 1000 },
    status: {
      type: String,
      enum: ['new', 'contacted', 'converting', 'converted', 'closed'],
      default: 'new',
      index: true,
    },
    followUpDate: { type: Date, default: null },
    notes: { type: String, trim: true, default: '', maxlength: 1000 },
    convertedMember: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', default: null },
    // The owner's WhatsApp alert for this inquiry (see services/inquiryAlerts.js).
    whatsappAlert: {
      status: { type: String, enum: ['', 'sending', 'sent', 'failed', 'skipped_limit'], default: '' },
      at: { type: Date, default: null },
      errorCode: { type: String, default: '' },
    },
    emailAlert: {
      status: { type: String, enum: ['', 'sending', 'sent', 'failed', 'skipped_limit'], default: '' },
      at: { type: Date, default: null },
      errorCode: { type: String, default: '' },
    },
  },
  { timestamps: true }
);

gymInquirySchema.index({ gym: 1, createdAt: -1 });

export const GymInquiry = mongoose.model('GymInquiry', gymInquirySchema);
