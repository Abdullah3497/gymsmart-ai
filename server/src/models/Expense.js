import mongoose from 'mongoose';

export const EXPENSE_CATEGORIES = [
  'rent',
  'salaries',
  'electricity',
  'maintenance',
  'equipment',
  'marketing',
  'supplies',
  'other',
];

const expenseSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    category: { type: String, enum: EXPENSE_CATEGORIES, required: true },
    amountPkr: { type: Number, required: true, min: 0.01 },
    spentAt: { type: Date, required: true },
    description: { type: String, trim: true, default: '', maxlength: 300 },
    method: { type: String, trim: true, lowercase: true, default: 'cash', maxlength: 40 },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // Expenses are never deleted: a mistaken entry is voided with a reason.
    voidedAt: { type: Date, default: null },
    voidReason: { type: String, trim: true, default: '', maxlength: 300 },
    voidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

expenseSchema.index({ gym: 1, spentAt: -1 });

export const Expense = mongoose.model('Expense', expenseSchema);
