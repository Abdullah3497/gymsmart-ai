import dotenv from 'dotenv';

// Automated tests must never inherit real credentials or database URIs from server/.env.
// Test files set NODE_ENV=test and provide their own isolated configuration.
if (process.env.NODE_ENV !== 'test') {
  dotenv.config();
}

const INSECURE_SECRET_PATTERN = /^(replace_with_|changeme|secret$)/i;

/**
 * Fail fast on configuration that would make a production deployment insecure.
 * Returns a list of problems so callers (and tests) can inspect them.
 */
export function productionConfigProblems(env = process.env) {
  const problems = [];
  const jwtSecret = env.JWT_SECRET || '';
  if (jwtSecret.length < 32 || INSECURE_SECRET_PATTERN.test(jwtSecret)) {
    problems.push('JWT_SECRET must be a random value of at least 32 characters');
  }
  if (!env.MONGODB_URI) problems.push('MONGODB_URI is required');
  if (!env.CLIENT_ORIGIN) problems.push('CLIENT_ORIGIN must list the deployed frontend origin(s)');
  if (backgroundWorkersSetting(env) === null) problems.push('BACKGROUND_WORKERS must be true or false');
  return problems;
}

// true / false, or null when the value is not recognised. Empty means the default: on.
function backgroundWorkersSetting(env) {
  const value = String(env.BACKGROUND_WORKERS ?? '').trim().toLowerCase();
  if (!value || ['true', '1', 'on', 'yes'].includes(value)) return true;
  if (['false', '0', 'off', 'no'].includes(value)) return false;
  return null;
}

/**
 * Whether this instance runs the workers that talk to the gym's locally hosted messaging services
 * (n8n delivery, Chatwoot sync and AI auto-replies, renewal send recovery). On by default, so a local
 * setup behaves as before; a hosted copy without access to those services sets BACKGROUND_WORKERS=false.
 * Anything unrecognised counts as off, which is the safe choice (production refuses to start on it).
 */
export function backgroundWorkersEnabled(env = process.env) {
  return backgroundWorkersSetting(env) === true;
}

/**
 * DNS servers to use. Default (unset): Google public DNS, as this project always did, because some
 * local networks cannot resolve MongoDB Atlas SRV records. DNS_SERVERS=system keeps the host's own
 * resolver (recommended on hosting platforms); otherwise a comma-separated list of IP addresses.
 */
export function dnsServersFromEnv(env = process.env) {
  const value = String(env.DNS_SERVERS ?? '').trim();
  if (!value) return ['8.8.8.8', '8.8.4.4'];
  if (value.toLowerCase() === 'system') return null;
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}
