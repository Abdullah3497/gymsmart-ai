import mongoose from 'mongoose';

const posSaleItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true, trim: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPricePkr: { type: Number, required: true, min: 0 },
    lineTotalPkr: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const posSaleSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    receiptNumber: { type: String, required: true, trim: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', default: null },
    customerName: { type: String, trim: true, default: 'Walk-in customer', maxlength: 120 },
    items: { type: [posSaleItemSchema], required: true },
    subtotalPkr: { type: Number, required: true, min: 0 },
    discountPkr: { type: Number, default: 0, min: 0 },
    totalPkr: { type: Number, required: true, min: 0 },
    paymentMethod: { type: String, required: true, trim: true, lowercase: true, maxlength: 40 },
    notes: { type: String, trim: true, default: '', maxlength: 500 },
    idempotencyKey: { type: String, default: null, maxlength: 128 },
    soldBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    soldAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true }
);

posSaleSchema.index({ gym: 1, receiptNumber: 1 }, { unique: true });
posSaleSchema.index({ gym: 1, soldAt: -1 });
posSaleSchema.index(
  { gym: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

export const PosSale = mongoose.model('PosSale', posSaleSchema);
