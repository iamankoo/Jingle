#!/usr/bin/env node
/**
 * `npm run dev:reset [-- --database jingle_test]`: resets local data (Phase 1,
 * task 1.10). Codespaces or CI only; refuses any APP_ENV other than development
 * or test.
 *
 *  - drops the seven Jingle schemas and the migration history, as the schema
 *    owner, then re-applies every migration (empty data, no seed);
 *  - deletes the development ARIL file ledger, which belongs to that data;
 *  - restarts Valkey, which has persistence off, so it starts empty.
 */
import { rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { loadLocalEnv, readSecret, repoRoot } from './lib/env.mjs';

const { env } = loadLocalEnv();
if (!['development', 'test'].includes(env.APP_ENV)) {
  console.error(`refusing to reset data with APP_ENV=${env.APP_ENV}`);
  process.exit(1);
}
const dbIndex = process.argv.indexOf('--database');
const database = dbIndex > 0 ? process.argv[dbIndex + 1] : env.DATABASE_NAME;
if (!['jingle', 'jingle_test'].includes(database)) {
  console.error('only the local databases jingle and jingle_test can be reset');
  process.exit(1);
}

const client = new pg.Client({
  host: env.DATABASE_HOST,
  port: Number(env.DATABASE_PORT),
  database,
  user: env.DATABASE_MIGRATION_USER ?? 'jingle_owner',
  password: readSecret(env, 'DATABASE_MIGRATION_PASSWORD'),
});
await client.connect();
try {
  await client.query(
    'DROP SCHEMA IF EXISTS identity, profiles, social, matching, moderation, administration, platform, jingle_migrations CASCADE',
  );
} finally {
  await client.end();
}
console.log(`dropped all Jingle schemas in ${database}`);

const migrate = spawnSync('npm', ['run', 'db:migrate'], {
  cwd: repoRoot,
  env: { ...env, DATABASE_NAME: database },
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (migrate.status !== 0) process.exit(migrate.status ?? 1);

rmSync(env.ARIL_LEDGER_PATH, { force: true });
console.log('deleted the development ARIL ledger');

const restart = spawnSync('docker', ['compose', '-f', 'infra/local/docker-compose.yml', 'restart', 'valkey'], {
  cwd: repoRoot,
  stdio: 'inherit',
});
if (restart.status !== 0) process.exit(restart.status ?? 1);
console.log('Valkey restarted empty. Reset complete.');
