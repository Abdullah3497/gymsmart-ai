import { AppError } from '../utils/AppError.js';

export function notFound(_req, res) {
  res.status(404).json({ message: 'Route not found' });
}

export function errorHandler(err, _req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      message: err.message,
      details: err.details,
    });
  }

  if (err.name === 'ValidationError') {
    return res.status(400).json({ message: err.message });
  }

  if (err.name === 'CastError') {
    return res.status(400).json({ message: `Invalid value for ${err.path || 'identifier'}` });
  }

  if (err instanceof RangeError && /gym calendar/i.test(err.message)) {
    return res.status(400).json({ message: 'Invalid date' });
  }

  // body-parser errors (malformed JSON, payload too large) are client errors, not 500s.
  if (err.expose && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({
      message: err.type === 'entity.parse.failed' ? 'Malformed JSON request body' : err.message,
    });
  }

  if (err.code === 11000) {
    return res.status(409).json({ message: 'Duplicate record already exists' });
  }

  if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
    return res.status(401).json({ message: 'Invalid or expired session' });
  }

  console.error(err);
  res.status(500).json({
    message: process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message,
  });
}
