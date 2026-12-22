import mongoose from 'mongoose';

// Trainer check-in/check-out, kept apart from member attendance. One record per trainer per Pakistan day.
const trainerAttendanceSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    trainer: { type: mongoose.Schema.Types.ObjectId, ref: 'Trainer', required: true },
    dateKey: { type: String, required: true },
    checkInAt: { type: Date, required: true },
    checkOutAt: { type: Date, default: null },
    checkedInBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    checkedOutBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

trainerAttendanceSchema.index({ gym: 1, trainer: 1, dateKey: 1 }, { unique: true });
trainerAttendanceSchema.index({ gym: 1, dateKey: 1 });

export const TrainerAttendance = mongoose.model('TrainerAttendance', trainerAttendanceSchema);
