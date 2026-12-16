import mongoose from 'mongoose';

const chatwootConversationSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true, index: true },
    accountId: { type: String, required: true },
    inboxId: { type: String, required: true },
    contactId: { type: String, required: true },
    conversationId: { type: String, required: true },
    status: { type: String, default: 'open' },
    lastMessageAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

chatwootConversationSchema.index({ accountId: 1, conversationId: 1 }, { unique: true });
chatwootConversationSchema.index({ gym: 1, member: 1, inboxId: 1, lastMessageAt: -1 });

export const ChatwootConversation = mongoose.model('ChatwootConversation', chatwootConversationSchema);
