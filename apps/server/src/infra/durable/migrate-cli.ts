/**
 * `npm run db:migrate`: applies pending migrations as the schema owner.
 * The owner login comes from DATABASE_MIGRATION_USER and the secret
 * DATABASE_MIGRATION_PASSWORD_FILE (or DATABASE_MIGRATION_PASSWORD outside
 * staging and production). Running services never use this login (DBD-45).
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig } from '../../config/config.js';
import { createDurableStore } from './durable-store.js';
import { migrate, readMigrations } from './migrate.js';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'migrations');

async function main(): Promise<void> {
  const env = { ...process.env };
  env.DATABASE_USER =
    process.env.DATABASE_MIGRATION_USER ??
    (env.APP_ENV === 'development' || env.APP_ENV === 'test' ? 'jingle_owner' : '');
  delete env.DATABASE_PASSWORD;
  delete env.DATABASE_PASSWORD_FILE;
  if (process.env.DATABASE_MIGRATION_PASSWORD_FILE)
    env.DATABASE_PASSWORD_FILE = process.env.DATABASE_MIGRATION_PASSWORD_FILE;
  if (process.env.DATABASE_MIGRATION_PASSWORD) env.DATABASE_PASSWORD = process.env.DATABASE_MIGRATION_PASSWORD;

  const config = loadConfig(env, { requiredSecrets: ['DATABASE_PASSWORD'] });
  const store = createDurableStore({
    host: config.DATABASE_HOST,
    port: config.DATABASE_PORT,
    database: config.DATABASE_NAME,
    user: config.DATABASE_USER,
    password: config.secrets.DATABASE_PASSWORD,
    ssl: config.DATABASE_SSL,
    poolMax: 1,
    statementTimeoutMs: 300_000,
    lockTimeoutMs: 30_000,
    idleInTransactionTimeoutMs: 300_000,
    applicationName: 'jingle-migrate',
  });
  try {
    const result = await migrate(store, readMigrations(migrationsDir));
    console.log(
      `migrations applied: [${result.applied.join(', ')}]; already applied: [${result.alreadyApplied.join(', ')}]`,
    );
  } finally {
    await store.close();
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof ConfigError
      ? error.message
      : `migration failed: ${(error as Error).name}: ${(error as Error).message}`,
  );
  process.exit(1);
});
