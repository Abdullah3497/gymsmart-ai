import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.NODE_ENV = 'test';

const { productionConfigProblems } = await import('../src/config/env.js');
const { seedTargetProblem } = await import('../src/seed.js');

test('test runs never load server/.env credentials', () => {
  // server/.env defines MONGODB_URI; under NODE_ENV=test it must not be loaded.
  assert.equal(process.env.MONGODB_URI, undefined);
});

test('seed refuses to wipe remote or production databases without explicit opt-in', () => {
  const env = { NODE_ENV: 'development' };
  assert.equal(seedTargetProblem('mongodb://127.0.0.1:27017/gymsmart', { env, argv: [] }), null);
  assert.equal(seedTargetProblem('mongodb://localhost/gymsmart', { env, argv: [] }), null);
  assert.match(
    seedTargetProblem('mongodb+srv://user:pw@cluster0.example.mongodb.net/gymsmart', { env, argv: [] }),
    /Refusing to wipe the non-local database/
  );
  assert.equal(
    seedTargetProblem('mongodb+srv://user:pw@cluster0.example.mongodb.net/gymsmart', {
      env,
      argv: ['--allow-remote-reset'],
    }),
    null
  );
  assert.match(
    seedTargetProblem('mongodb://127.0.0.1:27017/gymsmart', {
      env: { NODE_ENV: 'production' },
      argv: ['--allow-remote-reset'],
    }),
    /disabled when NODE_ENV=production/
  );
});

test('production configuration rejects weak JWT secrets and missing origins', () => {
  assert.deepEqual(
    productionConfigProblems({
      JWT_SECRET: 'x'.repeat(48),
      MONGODB_URI: 'mongodb://db/gymsmart',
      CLIENT_ORIGIN: 'https://app.example.com',
    }),
    []
  );
  const problems = productionConfigProblems({ JWT_SECRET: 'replace_with_a_long_random_secret' });
  assert.equal(problems.length, 3);
});
