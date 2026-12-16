import mongoose from 'mongoose';

const webhookReceiptSchema = new mongoose.Schema(
  {
    eventId: { type: String, required: true, unique: true },
    receivedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

webhookReceiptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const WebhookReceipt = mongoose.model('WebhookReceipt', webhookReceiptSchema);
