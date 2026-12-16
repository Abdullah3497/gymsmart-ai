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
  },
  { timestamps: true }
);

paymentSchema.index({ gym: 1, paidAt: -1 });
paymentSchema.index({ gym: 1, status: 1 });
paymentSchema.index(
  { gym: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

export const Payment = mongoose.model('Payment', paymentSchema);
