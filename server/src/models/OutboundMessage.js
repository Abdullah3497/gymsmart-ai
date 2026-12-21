import mongoose from 'mongoose';

const operatorActionSchema = new mongoose.Schema(
  {
    action: {
      type: String,
      enum: [
        'stale_send_flagged',
        'confirmed_sent',
        'confirmed_failed',
        'manual_review',
        'n8n_manual_retry',
        'waha_manual_retry',
        'cancelled',
      ],
      required: true,
    },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    occurredAt: { type: Date, required: true, default: Date.now },
    note: { type: String, default: '', maxlength: 500 },
    providerMessageId: { type: String, default: '', maxlength: 256 },
  },
  { _id: false }
);

const outboundMessageSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    followUp: { type: mongoose.Schema.Types.ObjectId, ref: 'FollowUp', required: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true, index: true },
    membership: { type: mongoose.Schema.Types.ObjectId, ref: 'Membership', default: null },
    messageContent: { type: String, required: true },
    idempotencyKey: { type: String, required: true, unique: true },
    n8nEventId: { type: String, default: null },
    n8nEventCreatedAt: { type: Date, required: true },
    n8nDispatchStatus: {
      type: String,
      enum: ['pending', 'sending', 'acknowledged', 'failed', 'dead_letter'],
      default: 'pending',
      index: true,
    },
    n8nDispatchAttempts: { type: Number, default: 0, min: 0 },
    n8nTotalDispatchAttempts: { type: Number, default: 0, min: 0 },
    n8nManualRetryCount: { type: Number, default: 0, min: 0 },
    n8nLastAttemptAt: { type: Date, default: null },
    n8nNextAttemptAt: { type: Date, default: Date.now },
    n8nAcknowledgedAt: { type: Date, default: null },
    n8nDeadLetteredAt: { type: Date, default: null },
    n8nLastError: { type: String, default: '' },
    status: {
      type: String,
      enum: ['queued', 'processing', 'sending', 'sent', 'delivered', 'failed', 'manual_review', 'cancelled'],
      default: 'queued',
      index: true,
    },
    queuedAt: { type: Date, default: Date.now },
    processingAt: { type: Date, default: null },
    sendingAt: { type: Date, default: null },
    sentAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    manualReviewAt: { type: Date, default: null },
    providerMessageId: { type: String, default: '' },
    sendNextAttemptAt: { type: Date, default: null },
    attemptCount: { type: Number, default: 0, min: 0 },
    lastError: { type: String, default: '' },
    operatorHistory: { type: [operatorActionSchema], default: [] },
  },
  { timestamps: true }
);

outboundMessageSchema.index({ gym: 1, followUp: 1 }, { unique: true });
outboundMessageSchema.index({ gym: 1, status: 1, createdAt: 1 });
outboundMessageSchema.index(
  { n8nEventId: 1 },
  { unique: true, partialFilterExpression: { n8nEventId: { $type: 'string' } } }
);

export const OutboundMessage = mongoose.model('OutboundMessage', outboundMessageSchema);
