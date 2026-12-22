import mongoose from 'mongoose';

export const TRAINER_STATUSES = ['active', 'inactive'];

// One working window on one weekday, in Pakistan time ("HH:MM", 24-hour). day: 0 = Sunday … 6 = Saturday.
const availabilitySchema = new mongoose.Schema(
  {
    day: { type: Number, min: 0, max: 6, required: true },
    start: { type: String, required: true },
    end: { type: String, required: true },
  },
  { _id: false }
);

// A trainer is a gym record, not a login: trainers get no owner, staff or member access.
const trainerSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    photoUrl: { type: String, trim: true, default: '', maxlength: 500 },
    phone: { type: String, required: true, trim: true, maxlength: 20 },
    email: { type: String, trim: true, lowercase: true, default: '', maxlength: 120 },
    specialization: { type: String, trim: true, default: '', maxlength: 120 },
    qualifications: { type: String, trim: true, default: '', maxlength: 500 },
    experienceYears: { type: Number, min: 0, max: 60, default: 0 },
    bio: { type: String, trim: true, default: '', maxlength: 600 },
    joiningDate: { type: Date, required: true },
    status: { type: String, enum: TRAINER_STATUSES, default: 'active' },
    // Shown on the gym's public page only when the owner or staff approve it.
    showOnPublicPage: { type: Boolean, default: false },
    availability: { type: [availabilitySchema], default: [] },
    archivedAt: { type: Date, default: null },
    archivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

trainerSchema.index({ gym: 1, archivedAt: 1, status: 1 });
trainerSchema.index({ gym: 1, name: 1 });

export const Trainer = mongoose.model('Trainer', trainerSchema);
