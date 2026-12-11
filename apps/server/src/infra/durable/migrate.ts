/**
 * Forward-only SQL migration runner (task 1.4).
 *
 * - Files: migrations/NNNN_name.sql, applied in version order, each in its own
 *   transaction together with its history row.
 * - History: jingle_migrations.applied, a tooling schema outside the seven
 *   approved domain schemas and outside the 27-table design.
 * - An applied file whose checksum changed refuses the run (reviewed migrations
 *   are immutable; changes go in a new file).
 * - Concurrent runners serialize on a TRANSACTION-scoped advisory lock (DBD-51).
 * - Runs as the schema owner over a direct connection, never a transaction pooler.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DurableStore } from './durable-store.js';

export interface MigrationFile {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

export class MigrationError extends Error {
  override readonly name = 'MigrationError';
}

const FILE_RE = /^(\d{4})_([a-z0-9_]+)\.sql$/;
/** Arbitrary constant key for pg_advisory_xact_lock. */
const MIGRATION_LOCK_KEY = 7_220_011;

export function readMigrations(dir: string): MigrationFile[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const seen = new Set<number>();
  return files.map((file) => {
    const match = FILE_RE.exec(file);
    if (!match) throw new MigrationError(`invalid migration file name: ${file}`);
    const version = Number(match[1]);
    if (seen.has(version)) throw new MigrationError(`duplicate migration version ${version}`);
    seen.add(version);
    const sql = readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n');
    return { version, name: match[2] ?? file, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  });
}

export interface MigrationResult {
  readonly applied: readonly number[];
  readonly alreadyApplied: readonly number[];
}

export async function migrate(store: DurableStore, migrations: readonly MigrationFile[]): Promise<MigrationResult> {
  await store.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);
    await tx.query('CREATE SCHEMA IF NOT EXISTS jingle_migrations');
    await tx.query(`CREATE TABLE IF NOT EXISTS jingle_migrations.applied (
      version    integer     PRIMARY KEY,
      name       text        NOT NULL,
      checksum   text        NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  });

  const applied: number[] = [];
  const alreadyApplied: number[] = [];
  for (const migration of migrations) {
    const done = await store.transaction(
      async (tx) => {
        await tx.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);
        const existing = await tx.query<{ checksum: string }>(
          'SELECT checksum FROM jingle_migrations.applied WHERE version = $1',
          [migration.version],
        );
        const row = existing.rows[0];
        if (row) {
          if (row.checksum !== migration.checksum) {
            throw new MigrationError(
              `migration ${migration.version} (${migration.name}) was changed after it was applied; add a new migration instead`,
            );
          }
          return false;
        }
        await tx.query(migration.sql);
        await tx.query('INSERT INTO jingle_migrations.applied (version, name, checksum) VALUES ($1, $2, $3)', [
          migration.version,
          migration.name,
          migration.checksum,
        ]);
        return true;
      },
      { statementTimeoutMs: 300_000, lockTimeoutMs: 30_000 },
    );
    (done ? applied : alreadyApplied).push(migration.version);
  }
  return { applied, alreadyApplied };
}
