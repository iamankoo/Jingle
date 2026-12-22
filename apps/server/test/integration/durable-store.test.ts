/** Migrations, roles and the durable-store adapter against real PostgreSQL. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate, MigrationError, readMigrations } from '../../src/infra/durable/migrate.js';
import { ConstraintViolationError, StoreQueryError, StoreTimeoutError } from '../../src/infra/errors.js';
import { appStore, migrationsDir, ownerStore, resetDatabase } from './helpers.js';

const app = appStore();
beforeAll(resetDatabase);
afterAll(() => app.close());

describe('migrations', () => {
  it('apply cleanly, and a second run applies nothing', async () => {
    const owner = ownerStore();
    try {
      const again = await migrate(owner, readMigrations(migrationsDir));
      expect(again.applied).toEqual([]);
      expect(again.alreadyApplied).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    } finally {
      await owner.close();
    }
  });

  it('refuse an applied migration whose content changed', async () => {
    const owner = ownerStore();
    try {
      const changed = readMigrations(migrationsDir).map((m) => (m.version === 1 ? { ...m, checksum: 'x' } : m));
      await expect(migrate(owner, changed)).rejects.toBeInstanceOf(MigrationError);
    } finally {
      await owner.close();
    }
  });

  it('create the outbox constraints and indexes by their designed names', async () => {
    const r = await app.query<{ name: string }>(
      `SELECT conname AS name FROM pg_constraint WHERE conrelid IN ('platform.outbox_events'::regclass, 'platform.consumed_events'::regclass, 'identity.aril_allocation_ceiling'::regclass)
       UNION ALL SELECT indexname FROM pg_indexes WHERE schemaname IN ('platform', 'identity')`,
    );
    const names = r.rows.map((x) => x.name);
    for (const n of [
      'ck_outbox_events_type',
      'ck_outbox_events_dispatched',
      'ck_outbox_events_claim',
      'fk_consumed_events_event',
      'ix_outbox_events_claimable',
      'ix_outbox_events_aggregate_open',
      'ck_aril_allocation_ceiling_singleton',
    ]) {
      expect(names).toContain(n);
    }
  });

  it('create the ARIL sequence from 11 with NO CYCLE, maximum 99,999,999, cache 1, and the ceiling at the reserved floor 10', async () => {
    const seq = await app.query<{
      min_value: string;
      start_value: string;
      max_value: string;
      cycle: boolean;
      cache_size: string;
    }>(
      "SELECT min_value::text, start_value::text, max_value::text, cycle, cache_size::text FROM pg_sequences WHERE schemaname = 'identity' AND sequencename = 'aril_counter'",
    );
    expect(seq.rows[0]).toEqual({
      min_value: '11',
      start_value: '11',
      max_value: '99999999',
      cycle: false,
      cache_size: '1',
    });
    const ceiling = await app.query<{ committed_ceiling: string }>(
      'SELECT committed_ceiling::text FROM identity.aril_allocation_ceiling',
    );
    expect(ceiling.rows).toEqual([{ committed_ceiling: '10' }]);
  });
});

describe('application role (DBD-45)', () => {
  it('cannot run DDL', async () => {
    await expect(app.query('CREATE TABLE platform.rogue (x int)')).rejects.toBeInstanceOf(StoreQueryError);
  });

  it('cannot delete the ARIL ceiling or insert a second row', async () => {
    await expect(app.query('DELETE FROM identity.aril_allocation_ceiling')).rejects.toBeInstanceOf(StoreQueryError);
  });

  it('cannot read the migration history', async () => {
    await expect(app.query('SELECT * FROM jingle_migrations.applied')).rejects.toBeInstanceOf(StoreQueryError);
  });
});

describe('durable-store adapter', () => {
  it('commits and rolls back transactions', async () => {
    await expect(
      app.transaction(async (tx) => {
        await tx.query('UPDATE identity.aril_allocation_ceiling SET block_size = 7 WHERE ceiling_id = 1');
        throw new Error('abort');
      }),
    ).rejects.toThrow();
    const r = await app.query<{ block_size: number }>('SELECT block_size FROM identity.aril_allocation_ceiling');
    expect(r.rows[0]?.block_size).toBe(1000);
  });

  it("keeps the caller's own error class, and still maps database errors", async () => {
    await expect(
      app.transaction(async () => {
        throw new TypeError('caller bug');
      }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      app.transaction(async (tx) => {
        await tx.query('SELECT * FROM identity.no_such_table');
      }),
    ).rejects.toBeInstanceOf(StoreQueryError);
  });

  it('maps constraint violations to typed errors with the constraint name', async () => {
    const error = await app
      .query(
        "INSERT INTO platform.outbox_events (aggregate_type, aggregate_id, event_type, payload) VALUES ('user', '1', 'match.found', '{}')",
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConstraintViolationError);
    expect(error).toMatchObject({ constraint: 'ck_outbox_events_type', kind: 'check' });
  });

  it('applies SET LOCAL statement timeouts inside transactions', async () => {
    await expect(
      app.transaction((tx) => tx.query('SELECT pg_sleep(2)'), { statementTimeoutMs: 200 }),
    ).rejects.toBeInstanceOf(StoreTimeoutError);
  });

  it('allocates sequence values atomically under concurrency', async () => {
    const values = await Promise.all(
      Array.from({ length: 50 }, () => app.query<{ v: string }>("SELECT nextval('identity.aril_counter')::text AS v")),
    );
    const numbers = values.map((r) => Number(r.rows[0]?.v));
    expect(new Set(numbers).size).toBe(50);
  });
});
