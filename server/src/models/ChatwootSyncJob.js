import mongoose from 'mongoose';

const chatwootSyncJobSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true, index: true },
    outbound: { type: mongoose.Schema.Types.ObjectId, ref: 'OutboundMessage', required: true },
    idempotencyKey: { type: String, required: true, unique: true },
    status: {
      type: String,
      enum: ['queued', 'processing', 'completed', 'failed'],
      default: 'queued',
      index: true,
    },
    attemptCount: { type: Number, default: 0, min: 0 },
    nextAttemptAt: { type: Date, default: Date.now },
    leaseId: { type: String, default: '' },
    leaseExpiresAt: { type: Date, default: null },
    chatwootConversationId: { type: String, default: '' },
    chatwootMessageId: { type: String, default: '' },
    lastError: { type: String, default: '' },
  },
  { timestamps: true }
);

chatwootSyncJobSchema.index({ outbound: 1 }, { unique: true });
chatwootSyncJobSchema.index({ status: 1, nextAttemptAt: 1 });

export const ChatwootSyncJob = mongoose.model('ChatwootSyncJob', chatwootSyncJobSchema);
