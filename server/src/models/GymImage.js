import mongoose from 'mongoose';

/**
 * A photo in a gym's public gallery. The (already resized) image bytes are stored here so a gym needs
 * no separate file hosting. Served publicly only while the gym's public page is enabled.
 */
const gymImageSchema = new mongoose.Schema(
  {
    gym: { type: mongoose.Schema.Types.ObjectId, ref: 'Gym', required: true, index: true },
    contentType: { type: String, enum: ['image/jpeg', 'image/png', 'image/webp'], required: true },
    data: { type: Buffer, required: true, select: false },
    size: { type: Number, required: true },
    caption: { type: String, trim: true, maxlength: 120, default: '' },
    order: { type: Number, default: 0 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

gymImageSchema.index({ gym: 1, order: 1 });

export const GymImage = mongoose.model('GymImage', gymImageSchema);
