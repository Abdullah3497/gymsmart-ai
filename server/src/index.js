import dns from 'node:dns';
import { backgroundWorkersEnabled, dnsServersFromEnv, productionConfigProblems } from './config/env.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import path from 'path';
import { fileURLToPath } from 'url';
import { connectDb } from './config/db.js';
import api from './routes/index.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import { startBackgroundWorkers } from './workers.js';

// config/env.js (imported above) has already loaded .env, so DNS_SERVERS is available here.
const dnsServers = dnsServersFromEnv();
if (dnsServers) dns.setServers(dnsServers);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
// Only trust X-Forwarded-For when a known reverse proxy sits in front (TRUST_PROXY=1 or a list of
// addresses); otherwise clients could fake their IP and get around rate limits.
const trustProxy = process.env.TRUST_PROXY?.trim();
app.set('trust proxy', trustProxy ? (/^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy) : false);
// Flat query strings only: prevents `?status[$ne]=x` from becoming a MongoDB operator object.
app.set('query parser', 'simple');

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      const configured = String(process.env.CLIENT_ORIGIN || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
      const localOrigins =
        process.env.NODE_ENV === 'production'
          ? []
          : [
              'http://localhost:5173',
              'http://127.0.0.1:5173',
              'http://localhost:4173',
              'http://127.0.0.1:4173',
            ];
      const allowed = configured.length ? configured : ['http://localhost:5173'];
      callback(null, [...allowed, ...localOrigins].includes(origin));
    },
    credentials: true,
  })
);
app.use(
  express.json({
    limit: '2mb',
    verify: (req, _res, buffer) => {
      req.rawBody = Buffer.from(buffer);
    },
  })
);
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));

app.use(
  '/api',
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 400,
    standardHeaders: true,
    legacyHeaders: false,
  })
);

app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

app.get('/api/health', (_req, res) => {
  // messaging: whether this instance delivers WhatsApp/Chatwoot work itself ('local') or leaves it
  // to the gym's local server ('handled-locally'). No configuration details are exposed.
  res.json({ ok: true, service: 'GymSmart AI API', messaging: backgroundWorkersEnabled() ? 'local' : 'handled-locally' });
});

app.use('/api', api);
app.use(notFound);
app.use(errorHandler);

const port = Number(process.env.PORT) || 5000;

export { app };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.NODE_ENV === 'production') {
    const problems = productionConfigProblems();
    if (problems.length) {
      console.error(`Refusing to start with insecure production configuration:\n- ${problems.join('\n- ')}`);
      process.exit(1);
    }
  }
  connectDb(process.env.MONGODB_URI)
    .then(() => {
      const workers = startBackgroundWorkers();
      app.listen(port, () => {
        console.log(`GymSmart AI API listening on http://localhost:${port}`);
        console.log(`Background workers: ${workers.join(', ')}`);
      });
    })
    .catch((err) => {
      console.error('MongoDB connection failed:', err.message);
      process.exit(1);
    });
}
