import mongoose from 'mongoose';
import { Gym, GymImage } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logActivity } from '../services/activity.js';

export const MAX_GALLERY_IMAGES = 12;
export const MAX_IMAGE_BYTES = 1024 * 1024; // after the browser resizes; typical photos end up 150–400 KB

const META_FIELDS = '_id caption order size contentType updatedAt';

/** Identify the image from its bytes, not from what the client claims. SVG and other types are refused. */
export function sniffImageType(buffer) {
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.length > 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function cleanCaption(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new AppError('Caption must be text', 400);
  const caption = value.trim();
  if (caption.length > 120) throw new AppError('Caption must be 120 characters or fewer', 400);
  return caption;
}

/** Public URL path (relative to the API base) with a version so browsers refetch after a change. */
export function galleryImagePath(image) {
  return `/public/gallery/${image._id}?v=${new Date(image.updatedAt).getTime()}`;
}

function serialize(image) {
  return { _id: image._id, caption: image.caption, order: image.order, size: image.size, url: galleryImagePath(image) };
}

export async function publicGallery(gymId) {
  const images = await GymImage.find({ gym: gymId }).select(META_FIELDS).sort({ order: 1, createdAt: 1 }).lean();
  return images.map((image) => ({ _id: image._id, caption: image.caption, url: galleryImagePath(image) }));
}

export const listGallery = asyncHandler(async (req, res) => {
  const images = await GymImage.find({ gym: req.gymId }).select(META_FIELDS).sort({ order: 1, createdAt: 1 }).lean();
  res.json({ images: images.map(serialize), max: MAX_GALLERY_IMAGES });
});

export const addGalleryImage = asyncHandler(async (req, res) => {
  const { image, caption } = req.body || {};
  const match = typeof image === 'string' ? /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(image) : null;
  if (!match) throw new AppError('Upload a JPEG, PNG or WebP photo', 400);
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length) throw new AppError('The photo is empty', 400);
  if (buffer.length > MAX_IMAGE_BYTES) throw new AppError('The photo is too large (max 1 MB after resizing)', 413);
  const contentType = sniffImageType(buffer);
  if (!contentType) throw new AppError('That file is not a JPEG, PNG or WebP photo', 400);

  const count = await GymImage.countDocuments({ gym: req.gymId });
  if (count >= MAX_GALLERY_IMAGES) throw new AppError(`You can show up to ${MAX_GALLERY_IMAGES} photos. Remove one first.`, 409);
  const last = await GymImage.findOne({ gym: req.gymId }).sort({ order: -1 }).select('order').lean();
  const created = await GymImage.create({
    gym: req.gymId,
    contentType,
    data: buffer,
    size: buffer.length,
    caption: cleanCaption(caption),
    order: (last?.order ?? -1) + 1,
    createdBy: req.user._id,
  });
  // Two uploads at the same moment can both pass the count check; keep the limit by removing ours.
  if ((await GymImage.countDocuments({ gym: req.gymId })) > MAX_GALLERY_IMAGES) {
    await GymImage.deleteOne({ _id: created._id });
    throw new AppError(`You can show up to ${MAX_GALLERY_IMAGES} photos. Remove one first.`, 409);
  }
  await logActivity(req.gymId, req.user._id, 'Added gallery photo', 'GymImage', created._id);
  res.status(201).json(serialize(created));
});

async function findOwn(req) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Photo not found', 404);
  const image = await GymImage.findOne({ _id: req.params.id, gym: req.gymId }).select(META_FIELDS);
  if (!image) throw new AppError('Photo not found', 404);
  return image;
}

export const updateGalleryImage = asyncHandler(async (req, res) => {
  const image = await findOwn(req);
  image.caption = cleanCaption(req.body?.caption);
  await image.save();
  res.json(serialize(image));
});

export const deleteGalleryImage = asyncHandler(async (req, res) => {
  const image = await findOwn(req);
  await GymImage.deleteOne({ _id: image._id, gym: req.gymId });
  await logActivity(req.gymId, req.user._id, 'Removed gallery photo', 'GymImage', image._id);
  res.json({ message: 'Photo removed' });
});

export const reorderGallery = asyncHandler(async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_GALLERY_IMAGES) throw new AppError('Send the photo IDs in their new order', 400);
  if (!ids.every((id) => mongoose.isValidObjectId(id)) || new Set(ids.map(String)).size !== ids.length) {
    throw new AppError('Photo IDs are invalid', 400);
  }
  const owned = await GymImage.countDocuments({ gym: req.gymId, _id: { $in: ids } });
  const total = await GymImage.countDocuments({ gym: req.gymId });
  if (owned !== ids.length || total !== ids.length) throw new AppError('The photo list changed. Refresh and try again.', 409);
  await GymImage.bulkWrite(ids.map((id, order) => ({ updateOne: { filter: { _id: id, gym: req.gymId }, update: { $set: { order } } } })));
  const images = await GymImage.find({ gym: req.gymId }).select(META_FIELDS).sort({ order: 1 }).lean();
  res.json({ images: images.map(serialize), max: MAX_GALLERY_IMAGES });
});

function sendImage(res, image, cacheControl) {
  res.set({
    'Content-Type': image.contentType,
    'Content-Length': String(image.data.length),
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'",
    'Cross-Origin-Resource-Policy': 'cross-origin',
  });
  res.end(image.data);
}

/** Public image bytes. Only for gyms whose public page is enabled. */
export const serveGalleryImage = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Photo not found', 404);
  const image = await GymImage.findById(req.params.id).select('+data contentType gym updatedAt');
  if (!image) throw new AppError('Photo not found', 404);
  const gym = await Gym.findOne({ _id: image.gym, publicEnabled: { $ne: false } }).select('_id').lean();
  if (!gym) throw new AppError('Photo not found', 404);
  sendImage(res, image, 'public, max-age=86400');
});

/** The owner's own copy, for Settings previews even while the public page is off. */
export const ownerGalleryImage = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Photo not found', 404);
  const image = await GymImage.findOne({ _id: req.params.id, gym: req.gymId }).select('+data contentType gym updatedAt');
  if (!image) throw new AppError('Photo not found', 404);
  sendImage(res, image, 'private, no-store');
});
