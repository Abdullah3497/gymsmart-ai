import mongoose from 'mongoose';

export const CUSTOMER_MESSAGE_KINDS = [
  'inquiry_ack', // automatic answer to a public-page inquiry
  'inquiry_reply', // staff reply typed on the Inquiries page
  'welcome', // new member (added directly or converted from an inquiry)
  'payment_receipt',
  'renewal_confirmation',
  'renewal_request_approved',
  'renewal_request_rejected',
  'inquiry_customer_reply', // the visitor's email reply, read from the gym's mailbox (incoming)
  'miss_you', // member has not checked in for several days in a row
  'owner_daily_report', // end-of-day summary to the gym owner
  'portal_access', // member portal sign-in details (password only filled in at send time)
  'owner_low_stock', // a shop product reached its low-stock level
];

/**
 * One notification sent to a member or an inquiry's visitor, on one channel. Emails are sent at
 * once (from the hosted copy too); WhatsApp messages are queued here and delivered by the gym
 * computer's worker, which is the only copy that can reach WAHA. `dedupeKey` makes each automatic
 * notification happen once (e.g. one welcome per member per channel).
 */
const customerMessageSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', default: null, index: true },
    inquiry: { type: mongoose.Schema.Types.ObjectId, ref: 'GymInquiry', default: null, index: true },
    kind: { type: String, enum: CUSTOMER_MESSAGE_KINDS, required: true },
    channel: { type: String, enum: ['email', 'whatsapp'], required: true },
    // 'incoming' = a reply the customer sent us (recipient then holds the sender's address).
    direction: { type: String, enum: ['outgoing', 'incoming'], default: 'outgoing' },
    recipient: { type: String, required: true, maxlength: 160 },
    subject: { type: String, default: '', maxlength: 200 },
    text: { type: String, required: true, maxlength: 4000 },
    html: { type: String, default: '' },
    // Who wrote the text: the AI, a fixed template, or a staff member.
    author: { type: String, enum: ['ai', 'template', 'staff', 'customer'], default: 'template' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    status: {
      type: String,
      enum: ['queued', 'sending', 'sent', 'failed', 'skipped', 'received'],
      default: 'queued',
      index: true,
    },
    attemptCount: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: null },
    sendingAt: { type: Date, default: null },
    sentAt: { type: Date, default: null },
    lastError: { type: String, default: '', maxlength: 120 },
    providerMessageId: { type: String, default: '', maxlength: 256 },
    dedupeKey: { type: String, default: undefined },
    // Encrypted secret (portal password) that replaces SECRET_MASK in the text only when sending;
    // removed once the message is sent or has finally failed. The stored text never contains it.
    secret: { type: String, default: '', select: false },
  },
  { timestamps: true }
);

customerMessageSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });
customerMessageSchema.index({ channel: 1, status: 1, nextAttemptAt: 1 });
customerMessageSchema.index({ gym: 1, inquiry: 1, createdAt: 1 });
customerMessageSchema.index({ gym: 1, member: 1, createdAt: -1 });

export const CustomerMessage = mongoose.model('CustomerMessage', customerMessageSchema);
