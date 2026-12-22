import mongoose from 'mongoose';

export const SESSION_STATUSES = ['scheduled', 'completed', 'cancelled', 'missed'];
// Statuses that occupy the trainer's and member's time (used for conflict checks).
export const BLOCKING_SESSION_STATUSES = ['scheduled', 'completed'];

const rescheduleSchema = new mongoose.Schema(
  {
    startAt: { type: Date, required: true },
    endAt: { type: Date, required: true },
    changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    changedAt: { type: Date, required: true },
  },
  { _id: false }
);

const trainingSessionSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    trainer: { type: mongoose.Schema.Types.ObjectId, ref: 'Trainer', required: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true },
    startAt: { type: Date, required: true },
    endAt: { type: Date, required: true },
    durationMinutes: { type: Number, required: true, min: 15, max: 240 },
    status: { type: String, enum: SESSION_STATUSES, default: 'scheduled' },
    notes: { type: String, trim: true, default: '', maxlength: 1000 },
    scheduledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    completedAt: { type: Date, default: null },
    completedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    missedAt: { type: Date, default: null },
    missedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelReason: { type: String, trim: true, default: '', maxlength: 300 },
    // Earlier times of a rescheduled session, oldest first.
    rescheduledFrom: { type: [rescheduleSchema], default: [] },
  },
  { timestamps: true }
);

trainingSessionSchema.index({ gym: 1, startAt: 1 });
trainingSessionSchema.index({ gym: 1, trainer: 1, startAt: 1 });
trainingSessionSchema.index({ gym: 1, member: 1, startAt: 1 });

export const TrainingSession = mongoose.model('TrainingSession', trainingSessionSchema);
