import mongoose from 'mongoose';

export const ASSIGNMENT_END_REASONS = ['reassigned', 'removed', 'trainer_archived', 'member_archived'];

// Who trains a member, kept as history: a reassignment ends the old record and starts a new one.
const trainerAssignmentSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true },
    trainer: { type: mongoose.Schema.Types.ObjectId, ref: 'Trainer', required: true },
    active: { type: Boolean, default: true },
    startedAt: { type: Date, required: true },
    assignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    notes: { type: String, trim: true, default: '', maxlength: 300 },
    endedAt: { type: Date, default: null },
    endedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    endReason: { type: String, enum: [...ASSIGNMENT_END_REASONS, ''], default: '' },
  },
  { timestamps: true }
);

// At most one current trainer per member, enforced by the database.
trainerAssignmentSchema.index(
  { gym: 1, member: 1 },
  { unique: true, partialFilterExpression: { active: true }, name: 'one_active_trainer_per_member' }
);
trainerAssignmentSchema.index({ gym: 1, trainer: 1, active: 1 });
trainerAssignmentSchema.index({ gym: 1, member: 1, startedAt: -1 });

export const TrainerAssignment = mongoose.model('TrainerAssignment', trainerAssignmentSchema);
