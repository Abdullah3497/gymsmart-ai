import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

const permissionsSchema = new mongoose.Schema(
  {
    members: { type: Boolean, default: true },
    attendance: { type: Boolean, default: true },
    payments: { type: Boolean, default: false },
    plans: { type: Boolean, default: false },
    renewals: { type: Boolean, default: true },
    pos: { type: Boolean, default: false },
    reports: { type: Boolean, default: false },
    ai: { type: Boolean, default: false },
    staff: { type: Boolean, default: false },
    settings: { type: Boolean, default: false },
    trainers: { type: Boolean, default: false },
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['owner', 'staff'], required: true },
    isActive: { type: Boolean, default: true },
    // Incremented on password change: tokens issued before it stop working.
    tokenVersion: { type: Number, default: 0 },
    permissions: { type: permissionsSchema, default: () => ({}) },
  },
  { timestamps: true }
);

userSchema.methods.comparePassword = function comparePassword(plain) {
  return bcrypt.compare(plain, this.passwordHash);
};

export const OWNER_PERMISSIONS = {
  members: true,
  attendance: true,
  payments: true,
  plans: true,
  renewals: true,
  pos: true,
  reports: true,
  ai: true,
  staff: true,
  settings: true,
  trainers: true,
};

export const User = mongoose.model('User', userSchema);
