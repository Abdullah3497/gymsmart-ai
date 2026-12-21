import mongoose from 'mongoose';

const paymentSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true, index: true },
    membership: { type: mongoose.Schema.Types.ObjectId, ref: 'Membership', default: null },
    plan: { type: mongoose.Schema.Types.ObjectId, ref: 'MembershipPlan', default: null },
    amountDue: { type: Number, required: true, min: 0 },
    amountPaid: { type: Number, required: true, min: 0 },
    idempotencyKey: { type: String, default: null, maxlength: 128 },
    method: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 40,
    },
    status: { type: String, enum: ['paid', 'partial', 'pending'], required: true },
    paidAt: { type: Date, required: true },
    notes: { type: String, trim: true, default: '', maxlength: 500 },
    receiptNo: { type: String, default: '' },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // A payment is never deleted or overwritten. Voids (entry errors) and refunds (money returned)
    // keep the original record and exclude it from balances and collections.
    voidedAt: { type: Date, default: null },
    voidType: { type: String, enum: ['', 'void', 'refund'], default: '' },
    voidReason: { type: String, trim: true, default: '', maxlength: 300 },
    voidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    refundMethod: { type: String, trim: true, lowercase: true, default: '', maxlength: 40 },
  },
  { timestamps: true }
);

paymentSchema.index({ gym: 1, paidAt: -1 });
paymentSchema.index({ gym: 1, status: 1 });
paymentSchema.index({ gym: 1, voidedAt: 1, paidAt: -1 });
paymentSchema.index(
  { gym: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

export const Payment = mongoose.model('Payment', paymentSchema);
