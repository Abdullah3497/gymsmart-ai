import { Gym } from '../models/index.js';

export function slugify(text) {
  const base = String(text || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return base || 'gym';
}

export async function generateUniqueGymSlug(name, excludeGymId = null) {
  const base = slugify(name);
  let candidate = base;
  let counter = 2;
  while (true) {
    const query = { slug: candidate };
    if (excludeGymId) query._id = { $ne: excludeGymId };
    const existing = await Gym.findOne(query).select('_id').lean();
    if (!existing) return candidate;
    candidate = `${base}-${counter}`;
    counter += 1;
  }
}
