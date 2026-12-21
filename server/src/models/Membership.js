import mongoose from 'mongoose';

const freezeSchema = new mongoose.Schema(
  {
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true }, // last frozen day (inclusive)
    days: { type: Number, required: true, min: 1 },
    reason: { type: String, required: true, trim: true, maxlength: 300 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdAt: { type: Date, default: Date.now },
    endedEarlyAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
  },
  { _id: true }
);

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
    // scheduled: paid/authorised but starts in the future. pending_payment: issued but not yet
    // payable-active under the gym's activation policy (never treated as paid).
    status: {
      type: String,
      enum: ['active', 'expired', 'cancelled', 'scheduled', 'pending_payment'],
      default: 'active',
    },
    listPricePkr: { type: Number, min: 0, default: null }, // plan price before discount
    discountPkr: { type: Number, min: 0, default: 0 },
    discountReason: { type: String, trim: true, default: '', maxlength: 300 },
    complimentary: { type: Boolean, default: false },
    complimentaryReason: { type: String, trim: true, default: '', maxlength: 300 },
    activatedOnCredit: { type: Boolean, default: false },
    creditReason: { type: String, trim: true, default: '', maxlength: 300 },
    authorizedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    activatedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelReason: { type: String, trim: true, default: '', maxlength: 300 },
    freezes: { type: [freezeSchema], default: [] },
  },
  { timestamps: true }
);

membershipSchema.index({ gym: 1, member: 1, createdAt: -1 });
membershipSchema.index({ gym: 1, status: 1, startDate: 1 });

export const Membership = mongoose.model('Membership', membershipSchema);
