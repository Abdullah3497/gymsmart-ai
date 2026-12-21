import mongoose from 'mongoose';

const memberSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    memberCode: { type: String, required: true, trim: true },
    fullName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true, default: '' },
    joiningDate: { type: Date, required: true },
    photoUrl: { type: String, default: '' },
    currentPlan: { type: mongoose.Schema.Types.ObjectId, ref: 'MembershipPlan', default: null },
    currentMembership: { type: mongoose.Schema.Types.ObjectId, ref: 'Membership', default: null },
    membershipStatus: {
      type: String,
      enum: ['active', 'scheduled', 'expired', 'pending_payment', 'archived'],
      default: 'expired',
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: ['paid', 'partial', 'pending'],
      default: 'pending',
    },
    membershipStartDate: { type: Date, default: null },
    membershipExpiryDate: { type: Date, default: null, index: true },
    emergencyContact: { type: String, trim: true, default: '' },
    portalEnabled: { type: Boolean, default: false },
    portalPasswordHash: { type: String, select: false, default: '' },
    portalLastLoginAt: { type: Date, default: null },
    portalTokenVersion: { type: Number, default: 0 },
  },
  { timestamps: true }
);

memberSchema.index({ gym: 1, memberCode: 1 }, { unique: true });
memberSchema.index({ gym: 1, phone: 1 });
memberSchema.index({ gym: 1, fullName: 1 });

export const Member = mongoose.model('Member', memberSchema);
