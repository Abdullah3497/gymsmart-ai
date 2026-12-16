import mongoose from 'mongoose';

const membershipPlanSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    name: { type: String, required: true, trim: true },
    durationDays: { type: Number, required: true, min: 1 },
    pricePkr: { type: Number, required: true, min: 0 },
    description: { type: String, trim: true, default: '' },
    benefits: { type: [String], default: [] },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

membershipPlanSchema.index({ gym: 1, name: 1 }, { unique: true });

export const MembershipPlan = mongoose.model('MembershipPlan', membershipPlanSchema);
