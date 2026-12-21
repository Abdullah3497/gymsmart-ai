import mongoose from 'mongoose';

const followUpSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true, index: true },
    membership: { type: mongoose.Schema.Types.ObjectId, ref: 'Membership', default: null },
    type: { type: String, enum: ['renewal', 'payment'], default: 'renewal' },
    language: { type: String, enum: ['en', 'roman_urdu'], default: 'en' },
    generatedMessage: { type: String, default: '' },
    // Set for drafts created by the daily expiry job; unique per gym so the job never duplicates.
    autoKey: { type: String, default: null },
    editedMessage: { type: String, default: '' },
    status: {
      type: String,
      enum: [
        'draft',
        'approved',
        'queued',
        'processing',
        'sending',
        'sent',
        'delivered',
        'failed',
        'manual_review',
        'rejected',
        'cancelled',
      ],
      default: 'draft',
      index: true,
    },
    approvedMessage: { type: String, default: '' },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    approvedAt: { type: Date, default: null },
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectedAt: { type: Date, default: null },
    queuedAt: { type: Date, default: null },
    processingAt: { type: Date, default: null },
    sendingAt: { type: Date, default: null },
    sentAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    manualReviewAt: { type: Date, default: null },
    lastError: { type: String, default: '' },
    outcome: {
      type: String,
      enum: ['pending', 'renewed', 'declined', 'no_response'],
      default: 'pending',
    },
  },
  { timestamps: true }
);

followUpSchema.index({ gym: 1, createdAt: -1 });
followUpSchema.index(
  { gym: 1, autoKey: 1 },
  { unique: true, partialFilterExpression: { autoKey: { $type: 'string' } } }
);

export const FollowUp = mongoose.model('FollowUp', followUpSchema);
