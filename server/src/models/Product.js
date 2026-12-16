import mongoose from 'mongoose';

const productSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    sku: { type: String, trim: true, default: '', maxlength: 60 },
    category: {
      type: String,
      enum: ['supplements', 'drinks', 'accessories', 'merchandise', 'other'],
      default: 'other',
    },
    pricePkr: { type: Number, required: true, min: 0 },
    costPkr: { type: Number, default: 0, min: 0 },
    stockQty: { type: Number, required: true, default: 0, min: 0 },
    lowStockThreshold: { type: Number, default: 5, min: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

productSchema.index({ gym: 1, name: 1 });

export const Product = mongoose.model('Product', productSchema);
