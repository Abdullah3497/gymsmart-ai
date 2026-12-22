// Vercel serverless entry for the GymSmart AI API (the backend's own Vercel project, root directory
// `server`). Local development and `npm start` keep using src/index.js unchanged.
//
// A serverless function cannot run background workers: the gym's own server keeps doing message
// delivery and the daily routine (set BACKGROUND_WORKERS=false here so the app says so), and every
// request here is served from the shared database.
import { app } from '../src/index.js';
import { connectDb } from '../src/config/db.js';
import { productionConfigProblems } from '../src/config/env.js';

let connecting = null;

// One connection per warm function instance, reused across requests; retried after a failure.
function ensureDb() {
  if (!connecting) {
    connecting = connectDb(process.env.MONGODB_URI).catch((error) => {
      connecting = null;
      throw error;
    });
  }
  return connecting;
}

export default async function handler(req, res) {
  const problems = process.env.NODE_ENV === 'production' ? productionConfigProblems() : [];
  if (problems.length) {
    console.error(`Refusing to serve with insecure production configuration:\n- ${problems.join('\n- ')}`);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ message: 'The server is not configured yet' }));
    return;
  }
  try {
    await ensureDb();
  } catch (error) {
    console.error('MongoDB connection failed:', error.message);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ message: 'Database is unavailable, please try again shortly' }));
    return;
  }
  return app(req, res);
}
