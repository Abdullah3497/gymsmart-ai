import { AppError } from '../utils/AppError.js';

export function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function requireFields(fields) {
  return (req, _res, next) => {
    const missing = fields.filter((f) => {
      const value = req.body[f];
      return value === undefined || value === null || value === '';
    });
    if (missing.length) {
      throw new AppError(`Missing required fields: ${missing.join(', ')}`, 400);
    }
    next();
  };
}
