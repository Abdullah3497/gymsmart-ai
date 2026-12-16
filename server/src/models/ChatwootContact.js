import mongoose from 'mongoose';

const chatwootContactSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true, index: true },
    accountId: { type: String, required: true },
    inboxId: { type: String, required: true },
    contactId: { type: String, default: null },
    sourceId: { type: String, default: '' },
    status: {
      type: String,
      enum: ['pending', 'syncing', 'synced', 'failed'],
      default: 'pending',
      index: true,
    },
    syncLeaseId: { type: String, default: '' },
    syncLeaseUntil: { type: Date, default: null },
    conversationLeaseId: { type: String, default: '' },
    conversationLeaseUntil: { type: Date, default: null },
    attemptCount: { type: Number, default: 0, min: 0 },
    nextAttemptAt: { type: Date, default: Date.now },
    lastError: { type: String, default: '' },
  },
  { timestamps: true }
);

chatwootContactSchema.index({ gym: 1, member: 1 }, { unique: true });
chatwootContactSchema.index(
  { accountId: 1, contactId: 1 },
  { unique: true, partialFilterExpression: { contactId: { $type: 'string' } } }
);

export const ChatwootContact = mongoose.model('ChatwootContact', chatwootContactSchema);
