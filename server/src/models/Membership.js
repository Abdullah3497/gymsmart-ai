import mongoose from 'mongoose';

const membershipSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true, index: true },
    plan: { type: mongoose.Schema.Types.ObjectId, ref: 'MembershipPlan', required: true },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true, index: true },
    pricePkr: { type: Number, required: true, min: 0 },
    paidTotalMinor: { type: Number, required: true, min: 0, default: 0 },
    paymentLedgerInitialized: { type: Boolean, default: false },
    status: { type: String, enum: ['active', 'expired', 'cancelled'], default: 'active' },
  },
  { timestamps: true }
);

membershipSchema.index({ gym: 1, member: 1, createdAt: -1 });

export const Membership = mongoose.model('Membership', membershipSchema);
