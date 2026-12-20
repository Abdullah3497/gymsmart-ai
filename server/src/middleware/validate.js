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

/** Parse page/limit query values into safe positive integers with an upper bound. */
export function parsePagination(query = {}, { defaultLimit = 20, maxLimit = 200 } = {}) {
  const page = Math.max(1, Math.trunc(Number(query.page)) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Math.trunc(Number(query.limit)) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}
