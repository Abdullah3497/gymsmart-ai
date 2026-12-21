import mongoose from 'mongoose';

const renewalRequestSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true, index: true },
    plan: { type: mongoose.Schema.Types.ObjectId, ref: 'MembershipPlan', required: true },
    preferredStartDate: { type: Date, required: true },
    paymentMethod: { type: String, trim: true, lowercase: true, default: 'cash', maxlength: 40 },
    notes: { type: String, trim: true, default: '', maxlength: 500 },
    status: {
      type: String,
      enum: ['pending', 'processing', 'approved', 'rejected'],
      default: 'pending',
      index: true,
    },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    reviewNotes: { type: String, trim: true, default: '', maxlength: 500 },
    resultingMembership: { type: mongoose.Schema.Types.ObjectId, ref: 'Membership', default: null },
  },
  { timestamps: true }
);

renewalRequestSchema.index({ gym: 1, status: 1, createdAt: -1 });
renewalRequestSchema.index({ gym: 1, member: 1, createdAt: -1 });
// At most one open request per member, even under concurrent submissions.
renewalRequestSchema.index(
  { gym: 1, member: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' }, name: 'one_pending_request_per_member' }
);

export const RenewalRequest = mongoose.model('RenewalRequest', renewalRequestSchema);
