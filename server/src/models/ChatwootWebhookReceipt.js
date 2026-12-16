import mongoose from 'mongoose';

const chatwootWebhookReceiptSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    accountId: { type: String, required: true },
    deliveryId: { type: String, required: true },
    receivedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

chatwootWebhookReceiptSchema.index({ gym: 1, deliveryId: 1 }, { unique: true });
chatwootWebhookReceiptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const ChatwootWebhookReceipt = mongoose.model(
  'ChatwootWebhookReceipt',
  chatwootWebhookReceiptSchema
);
