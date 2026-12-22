import mongoose from 'mongoose';

// In-app notifications for the gym workspace (owner and staff), created by the daily job and by
// financial events, according to the gym's notification preferences.
const notificationSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    type: { type: String, enum: ['expiry', 'payment', 'attendance', 'inquiry', 'system'], required: true },
    title: { type: String, required: true, trim: true, maxlength: 160 },
    body: { type: String, trim: true, default: '', maxlength: 1000 },
    link: { type: String, trim: true, default: '', maxlength: 200 },
    // Who may see it: 'owner' only, or staff holding this permission (owner always sees everything).
    permission: { type: String, default: '' },
    dedupeKey: { type: String, default: null },
    readBy: { type: [mongoose.Schema.Types.ObjectId], default: [] },
  },
  { timestamps: true }
);

notificationSchema.index({ gym: 1, createdAt: -1 });
notificationSchema.index(
  { gym: 1, dedupeKey: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } }
);

export const Notification = mongoose.model('Notification', notificationSchema);
