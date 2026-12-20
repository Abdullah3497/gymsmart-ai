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
  return problems;
}
