import mongoose from 'mongoose';

const attendanceSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    member: { type: mongoose.Schema.Types.ObjectId, ref: 'Member', required: true, index: true },
    checkInAt: { type: Date, required: true },
    checkOutAt: { type: Date, default: null },
    dateKey: { type: String, required: true },
  },
  { timestamps: true }
);

attendanceSchema.index({ gym: 1, member: 1, dateKey: 1 }, { unique: true });
attendanceSchema.index({ gym: 1, dateKey: 1 });

export const Attendance = mongoose.model('Attendance', attendanceSchema);
