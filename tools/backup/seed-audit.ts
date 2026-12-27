/** Drill helper: appends N synthetic staff audit entries (a real hash chain) so a restore has something to verify. */
import { loadConfig } from '../../apps/server/src/config/config.js';
import { createDurableStore } from '../../apps/server/src/infra/durable/durable-store.js';
import { appendAudit } from '../../apps/server/src/modules/admin/audit.js';

const env = { ...process.env, DATABASE_USER: process.env.DATABASE_MIGRATION_USER ?? 'jingle_owner' };
delete env.DATABASE_PASSWORD;
delete env.DATABASE_PASSWORD_FILE;
if (process.env.DATABASE_MIGRATION_PASSWORD_FILE)
  env.DATABASE_PASSWORD_FILE = process.env.DATABASE_MIGRATION_PASSWORD_FILE;
const config = loadConfig(env, { requiredSecrets: ['DATABASE_PASSWORD'] });
const store = createDurableStore({
  host: config.DATABASE_HOST,
  port: config.DATABASE_PORT,
  database: config.DATABASE_NAME,
  user: config.DATABASE_USER,
  password: config.secrets.DATABASE_PASSWORD,
  ssl: config.DATABASE_SSL,
  poolMax: 1,
  statementTimeoutMs: 30_000,
  lockTimeoutMs: 10_000,
  idleInTransactionTimeoutMs: 30_000,
  applicationName: 'jingle-seed-audit',
});
try {
  for (let i = 0; i < Number(process.argv[2] ?? 5); i += 1)
    await store.transaction((tx) =>
      appendAudit(tx, {
        actorAdminId: null,
        action: 'drill.synthetic',
        outcome: 'allowed',
        reason: `synthetic entry ${i}`,
        after: { i },
      }),
    );
  console.log('seeded');
} finally {
  await store.close();
}
