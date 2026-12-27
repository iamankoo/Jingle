/**
 * `npm run db:restore-aril`: step 3 of the restoration runbook (data-lifecycle.md section 6.7), run on a RESTORED database
 * before any runtime role starts. It reads the four values the runbook names (restored counter, restored maximum, restored
 * committed ceiling, and the highest ceiling of the verified external ARIL ledger), checks the reserved IDs, computes the
 * high-water mark H, sets the counter and the committed ceiling to it, and writes the audit entry
 * `aril.high_water_mark_restored`. It STOPS (exit 1, nothing changed) when the ledger cannot be read or verified, when its reserved
 * range differs, or when the reservation check fails: no estimate is ever substituted.
 *
 * Same login as the migrations (DATABASE_MIGRATION_USER and password file), same database variables as the roles.
 * Extra variable: RESTORE_BACKUP_ID (recorded in the audit entry). Prints values only, never a secret.
 */
import { ConfigError, loadConfig } from '../config/config.js';
import { createFileLedger } from '../infra/aril-ledger/file-ledger.js';
import { checkReservedIds, restoredHighWaterMark } from '../modules/identity-access/aril-ceiling.js';
import { appendAudit, verifyChain } from '../modules/admin/audit.js';
import { createDurableStore } from '../infra/durable/durable-store.js';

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
    statementTimeoutMs: 120_000,
    lockTimeoutMs: 30_000,
    idleInTransactionTimeoutMs: 120_000,
    applicationName: 'jingle-restore-aril',
  });
  try {
    const ledger = createFileLedger(config.ARIL_LEDGER_PATH);
    const latest = await ledger.latest(); // verifies the whole hash chain; throws when it does not verify
    if (latest === null)
      throw new Error('the ARIL ledger is empty: stop, the owner decides (no estimate is substituted)');
    const problems = await checkReservedIds(store);
    if (problems.length > 0) throw new Error(`reservation check failed: ${problems.join('; ')}`);
    const state = (
      await store.query<{ last_value: string; is_called: boolean; max_user: string; committed: string }>(
        `SELECT s.last_value::text AS last_value, s.is_called,
                (SELECT coalesce(max(user_id), 0)::text FROM identity.users) AS max_user,
                (SELECT committed_ceiling::text FROM identity.aril_allocation_ceiling WHERE ceiling_id = 1) AS committed
           FROM identity.aril_counter s`,
      )
    ).rows[0];
    if (!state) throw new Error('identity.aril_counter is not readable');
    const sources = {
      restoredLastValue: state.is_called ? Number(state.last_value) : 0,
      restoredMaxUserId: Number(state.max_user),
      restoredCommittedCeiling: Number(state.committed),
      ledgerCeiling: latest.new_ceiling,
      ledgerReservedThrough: latest.reserved_through,
    };
    const { highWaterMark, setval } = restoredHighWaterMark(sources);
    await store.transaction(async (tx) => {
      await tx.query('SELECT setval($1, $2, $3)', ['identity.aril_counter', setval.value, setval.isCalled]);
      await tx.query(
        `UPDATE identity.aril_allocation_ceiling
            SET committed_ceiling = $1, ledger_entry_no = $2, extended_at = now(), row_version = row_version + 1
          WHERE ceiling_id = 1`,
        [highWaterMark, latest.entry_no],
      );
      await appendAudit(tx, {
        actorAdminId: null,
        action: 'aril.high_water_mark_restored',
        outcome: 'allowed',
        target: { kind: 'aril_counter', id: 'identity.aril_counter' },
        reason: 'database restored from a backup',
        after: {
          backupId: process.env.RESTORE_BACKUP_ID ?? 'unspecified',
          ...sources,
          ledgerEntryNo: latest.entry_no,
          ledgerEntryHash: latest.entry_hash,
          highWaterMark,
          reservedIdsCheck: 'ok',
        },
      });
    });
    // Runbook "audit-log integrity": the restored staff audit chain, including the entry just written, must verify end to end.
    const chain = await verifyChain(store);
    if (chain.brokenAt !== null) throw new Error(`the staff audit chain is broken at entry ${chain.brokenAt}`);
    console.log(
      JSON.stringify({
        restored: true,
        highWaterMark,
        sources,
        ledgerEntryNo: latest.entry_no,
        auditEntriesVerified: chain.checked,
      }),
    );
  } finally {
    await store.close();
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof ConfigError ? error.message : `ARIL high-water-mark restore stopped: ${(error as Error).message}`,
  );
  process.exit(1);
});
