import mongoose from 'mongoose';

const chatwootInboundSyncJobSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true, index: true },
    message: { type: mongoose.Schema.Types.ObjectId, ref: 'ChatwootMessage', required: true },
    providerMessageId: { type: String, required: true, maxlength: 256 },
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

chatwootInboundSyncJobSchema.index({ gym: 1, providerMessageId: 1 }, { unique: true });
chatwootInboundSyncJobSchema.index({ status: 1, nextAttemptAt: 1 });
chatwootInboundSyncJobSchema.index({ message: 1 }, { unique: true });

export const ChatwootInboundSyncJob = mongoose.model(
  'ChatwootInboundSyncJob',
  chatwootInboundSyncJobSchema
);
