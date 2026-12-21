import mongoose from 'mongoose';

const chatwootMessageSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true, index: true },
    accountId: { type: String, required: true },
    conversationId: { type: String, required: true },
    chatwootMessageId: { type: String, default: '' },
    externalId: { type: String, required: true },
    providerMessageId: { type: String, default: '' },
    direction: { type: String, enum: ['incoming', 'outgoing'], required: true },
    private: { type: Boolean, default: false },
    content: { type: String, required: true, maxlength: 10000 },
    syncStatus: { type: String, enum: ['pending', 'synced', 'failed'], default: 'synced' },
    lastError: { type: String, default: '' },
    sentAt: { type: Date, default: Date.now },
    // Staff replies typed in Chatwoot and AI auto-replies that GymSmart sends to the member's WhatsApp.
    whatsappStatus: { type: String, enum: ['', 'sending', 'sent', 'failed', 'skipped'], default: '' },
    aiGenerated: { type: Boolean, default: false },
    // For incoming member messages: whether the AI auto-reply has handled this message.
    autoReplyStatus: { type: String, enum: ['', 'claimed', 'sent', 'skipped', 'failed'], default: '' },
  },
  { timestamps: true }
);

chatwootMessageSchema.index({ gym: 1, member: 1, sentAt: -1 });
chatwootMessageSchema.index({ accountId: 1, externalId: 1 }, { unique: true });
chatwootMessageSchema.index(
  { accountId: 1, chatwootMessageId: 1 },
  { unique: true, partialFilterExpression: { chatwootMessageId: { $gt: '' } } }
);
chatwootMessageSchema.index(
  { gym: 1, providerMessageId: 1, direction: 1 },
  { unique: true, partialFilterExpression: { providerMessageId: { $gt: '' } } }
);

export const ChatwootMessage = mongoose.model('ChatwootMessage', chatwootMessageSchema);
