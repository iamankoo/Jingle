/** ARIL ceiling extension against real PostgreSQL and the development file ledger (DBD-62). */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createFileLedger } from '../../src/infra/aril-ledger/file-ledger.js';
import { checkReservedIds, extendCeilingIfNeeded, readCeilingState } from '../../src/modules/identity-access/index.js';
import { ConstraintViolationError, StoreQueryError } from '../../src/infra/errors.js';
import { appStore, ownerStore, resetDatabase } from './helpers.js';

const app = appStore();
let dir: string;
beforeEach(async () => {
  await resetDatabase();
  dir = await mkdtemp(join(tmpdir(), 'jingle-aril-'));
});
afterAll(async () => {
  await app.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('ARIL ceiling extension', () => {
  it('extends from the reserved floor to one block, writing the ledger before the database', async () => {
    const ledger = createFileLedger(join(dir, 'ledger'));
    const outcome = await extendCeilingIfNeeded(app, ledger);
    expect(outcome).toEqual({ kind: 'extended', newCeiling: 1010, ledgerEntryNo: 1 });
    expect(await ledger.latest()).toMatchObject({ new_ceiling: 1010, reserved_through: 10 });
    const state = await readCeilingState(app);
    expect(state.committedCeiling).toBe(1010);
    expect(await extendCeilingIfNeeded(app, ledger)).toEqual({ kind: 'not_needed', headroom: 1000 });
  });

  it('keeps the invariant database ceiling <= ledger ceiling with concurrent extenders', async () => {
    const ledger = createFileLedger(join(dir, 'ledger'));
    const outcomes = await Promise.all(Array.from({ length: 6 }, () => extendCeilingIfNeeded(app, ledger)));
    expect(outcomes.filter((o) => o.kind === 'extended').length).toBeGreaterThanOrEqual(1);
    const state = await readCeilingState(app);
    const latest = await ledger.latest();
    expect(state.committedCeiling).toBeLessThanOrEqual(latest?.new_ceiling ?? 0);
  });

  it('recovers when the ledger is ahead of the database (crash between ledger and database)', async () => {
    const ledger = createFileLedger(join(dir, 'ledger'));
    await ledger.append(10, 1010, 10); // crash: ledger written, database not updated
    const outcome = await extendCeilingIfNeeded(app, ledger);
    expect(outcome).toMatchObject({ kind: 'extended', newCeiling: 1010 });
  });

  it('extends again once allocation consumes half a block', async () => {
    const ledger = createFileLedger(join(dir, 'ledger'));
    await extendCeilingIfNeeded(app, ledger);
    // Simulates 600 allocations; setval needs the owner (the application role has no UPDATE on the sequence).
    const owner = ownerStore();
    await owner.query("SELECT setval('identity.aril_counter', 600)");
    await owner.close();
    expect(await extendCeilingIfNeeded(app, ledger)).toMatchObject({
      kind: 'extended',
      newCeiling: 2010,
      ledgerEntryNo: 2,
    });
  });
});

describe('reserved ARIL IDs (DBD-68)', () => {
  it('the register and the sequence floor are intact after migration', async () => {
    expect(await checkReservedIds(app)).toEqual([]);
    const rows = await app.query<{ aril_id: string; reservation: string }>(
      'SELECT aril_id, reservation FROM identity.aril_reserved_ids ORDER BY user_id',
    );
    expect(rows.rows.map((r) => r.aril_id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `ARIL${String(i + 1).padStart(8, '0')}`),
    );
  });

  it('the first ordinary value is 11 and the sequence can never go below it', async () => {
    const owner = ownerStore();
    try {
      const first = await owner.query<{ n: string }>("SELECT nextval('identity.aril_counter')::text AS n");
      expect(first.rows[0]?.n).toBe('11');
      await expect(owner.query("SELECT setval('identity.aril_counter', 10)")).rejects.toBeInstanceOf(StoreQueryError);
      await expect(owner.query("SELECT setval('identity.aril_counter', 1, false)")).rejects.toBeInstanceOf(
        StoreQueryError,
      );
    } finally {
      await owner.close();
    }
  });

  it('the application role cannot change the register', async () => {
    await expect(app.query('DELETE FROM identity.aril_reserved_ids WHERE user_id = 5')).rejects.toThrow();
    await expect(
      app.query("UPDATE identity.aril_reserved_ids SET designation = 'x' WHERE user_id = 5"),
    ).rejects.toThrow();
    await expect(
      app.query(
        "INSERT INTO identity.aril_reserved_ids (user_id, aril_id, reservation, designation) VALUES (11, 'ARIL00000011', 'future', 'x')",
      ),
    ).rejects.toThrow();
  });

  it('even the schema owner cannot delete a reservation or renumber it', async () => {
    const owner = ownerStore();
    try {
      await expect(owner.query('DELETE FROM identity.aril_reserved_ids WHERE user_id = 5')).rejects.toBeInstanceOf(
        ConstraintViolationError,
      );
      await expect(owner.query('TRUNCATE identity.aril_reserved_ids')).rejects.toBeInstanceOf(ConstraintViolationError);
      await expect(
        owner.query("UPDATE identity.aril_reserved_ids SET aril_id = 'ARIL00000099', user_id = 99 WHERE user_id = 5"),
      ).rejects.toThrow();
      expect(await checkReservedIds(app)).toEqual([]);
    } finally {
      await owner.close();
    }
  });

  it('the ceiling cannot be set inside the reserved range', async () => {
    const owner = ownerStore();
    try {
      await expect(
        owner.query('UPDATE identity.aril_allocation_ceiling SET committed_ceiling = 5 WHERE ceiling_id = 1'),
      ).rejects.toBeInstanceOf(ConstraintViolationError);
    } finally {
      await owner.close();
    }
  });
});
