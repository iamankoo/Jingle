import { describe, expect, it } from 'vitest';
import { StoreUnavailableError } from '../../infra/errors.js';
import type { AriLedger, LedgerEntry } from '../../infra/aril-ledger/file-ledger.js';
import type { Queryable } from '../../infra/durable/durable-store.js';
import {
  ARIL_COUNTER_MAX,
  ARIL_FIRST_ORDINARY,
  ARIL_RESERVED_IDS,
  ARIL_RESERVED_MAX,
  checkReservedIds,
  extendCeilingIfNeeded,
  formatArilNumeric,
  isReservedArilNumber,
  needsExtension,
  nextCeiling,
  ReservedArilIntegrityError,
  restoredHighWaterMark,
} from './aril-ceiling.js';

interface Row {
  committed: number;
  block: number;
  version: number;
  lastValue: number;
  isCalled: boolean;
}

function fakeDb(row: Row, log: string[], casSucceeds = true): Queryable {
  return {
    query: (async (text: string, values?: readonly unknown[]) => {
      if (text.includes('SELECT')) {
        log.push('db:read');
        return {
          rows: [
            {
              committed_ceiling: String(row.committed),
              block_size: row.block,
              row_version: row.version,
              last_value: String(row.lastValue),
              is_called: row.isCalled,
            },
          ],
          rowCount: 1,
        };
      }
      log.push(`db:update:${String(values?.[0])}`);
      return { rows: [], rowCount: casSucceeds ? 1 : 0 };
    }) as Queryable['query'],
  };
}

function fakeLedger(log: string[], fail = false): AriLedger {
  return {
    latest: async () => null,
    append: async (previous, next, reservedThrough) => {
      if (fail) throw new StoreUnavailableError('down', 'aril-ledger');
      log.push(`ledger:append:${next}:${reservedThrough}`);
      return {
        entry_no: 1,
        previous_ceiling: previous,
        new_ceiling: next,
        reserved_through: reservedThrough,
        written_at: '',
        previous_entry_hash: '',
        entry_hash: '',
      } satisfies LedgerEntry;
    },
  };
}

describe('ARIL ceiling extension', () => {
  it('extends when headroom is below half a block, and caps at the sequence maximum', () => {
    expect(needsExtension({ committedCeiling: 1000, blockSize: 1000, rowVersion: 1, lastAllocated: 501 })).toBe(true);
    expect(needsExtension({ committedCeiling: 1000, blockSize: 1000, rowVersion: 1, lastAllocated: 500 })).toBe(false);
    expect(
      nextCeiling({ committedCeiling: ARIL_COUNTER_MAX - 10, blockSize: 1000, rowVersion: 1, lastAllocated: 0 }),
    ).toBe(ARIL_COUNTER_MAX);
  });

  it('creates the first ceiling from the reserved floor: ledger first, then database', async () => {
    const log: string[] = [];
    const outcome = await extendCeilingIfNeeded(
      fakeDb({ committed: 10, block: 1000, version: 1, lastValue: 11, isCalled: false }, log),
      fakeLedger(log),
    );
    expect(outcome).toEqual({ kind: 'extended', newCeiling: 1010, ledgerEntryNo: 1 });
    expect(log).toEqual(['db:read', 'ledger:append:1010:10', 'db:update:1010']);
  });

  it('does nothing with enough headroom', async () => {
    const log: string[] = [];
    const outcome = await extendCeilingIfNeeded(
      fakeDb({ committed: 2000, block: 1000, version: 2, lastValue: 1200, isCalled: true }, log),
      fakeLedger(log),
    );
    expect(outcome).toEqual({ kind: 'not_needed', headroom: 800 });
    expect(log).toEqual(['db:read']);
  });

  it('never updates the database when the ledger is unavailable (fail closed)', async () => {
    const log: string[] = [];
    await expect(
      extendCeilingIfNeeded(
        fakeDb({ committed: 1000, block: 1000, version: 2, lastValue: 900, isCalled: true }, log),
        fakeLedger(log, true),
      ),
    ).rejects.toBeInstanceOf(StoreUnavailableError);
    expect(log).toEqual(['db:read']);
  });

  it('reports a lost compare-and-set race', async () => {
    const log: string[] = [];
    const outcome = await extendCeilingIfNeeded(
      fakeDb({ committed: 1000, block: 1000, version: 2, lastValue: 900, isCalled: true }, log, false),
      fakeLedger(log),
    );
    expect(outcome.kind).toBe('lost_race');
  });

  it('reports exhaustion at the maximum', async () => {
    const log: string[] = [];
    const outcome = await extendCeilingIfNeeded(
      fakeDb(
        { committed: ARIL_COUNTER_MAX, block: 1000, version: 9, lastValue: ARIL_COUNTER_MAX, isCalled: true },
        log,
      ),
      fakeLedger(log),
    );
    expect(outcome).toEqual({ kind: 'exhausted' });
  });
});

describe('reserved ARIL IDs (owner decision 2026-12-11, DBD-68)', () => {
  it('reserves exactly ARIL00000001 ... ARIL00000010; ordinary allocation starts at ARIL00000011', () => {
    expect(ARIL_RESERVED_MAX).toBe(10);
    expect(ARIL_FIRST_ORDINARY).toBe(11);
    expect(ARIL_RESERVED_IDS.map((r) => formatArilNumeric(r.n))).toEqual(
      Array.from({ length: 10 }, (_, i) => `ARIL${String(i + 1).padStart(8, '0')}`),
    );
    expect(ARIL_RESERVED_IDS.map((r) => r.reservation)).toEqual([
      'founder',
      'co_founder',
      'co_founder',
      'platform',
      'future',
      'future',
      'future',
      'future',
      'future',
      'future',
    ]);
    expect(formatArilNumeric(ARIL_FIRST_ORDINARY)).toBe('ARIL00000011');
    expect(isReservedArilNumber(10)).toBe(true);
    expect(isReservedArilNumber(11)).toBe(false);
    expect(isReservedArilNumber(0)).toBe(false);
  });

  it('keeps the remaining format rules: 12 characters, numeric range only (OD-01)', () => {
    expect(formatArilNumeric(99_999_999)).toBe('ARIL99999999');
    expect(formatArilNumeric(12_345)).toHaveLength(12);
    expect(() => formatArilNumeric(0)).toThrow(RangeError);
    expect(() => formatArilNumeric(ARIL_COUNTER_MAX + 1)).toThrow(RangeError);
  });

  it('treats the reserved floor as allocated before the first nextval', async () => {
    const log: string[] = [];
    const outcome = await extendCeilingIfNeeded(
      fakeDb({ committed: 1010, block: 1000, version: 2, lastValue: 11, isCalled: false }, log),
      fakeLedger(log),
    );
    expect(outcome).toEqual({ kind: 'not_needed', headroom: 1000 });
  });

  it('refuses a ledger that records a different reserved range', async () => {
    const log: string[] = [];
    const ledger = fakeLedger(log);
    const wrong: typeof ledger = {
      ...ledger,
      append: async (p, n) => ({ ...(await ledger.append(p, n, 10)), reserved_through: 3 }),
    };
    await expect(
      extendCeilingIfNeeded(
        fakeDb({ committed: 10, block: 1000, version: 1, lastValue: 11, isCalled: false }, log),
        wrong,
      ),
    ).rejects.toBeInstanceOf(ReservedArilIntegrityError);
    expect(log.some((l) => l.startsWith('db:update'))).toBe(false);
  });
});

describe('restore high-water mark never issues a reserved ID', () => {
  const base = { restoredLastValue: 11, restoredMaxUserId: 0, restoredCommittedCeiling: 10, ledgerCeiling: 0 };

  it('with no allocation and no ledger entry, the next value is 11', () => {
    expect(restoredHighWaterMark({ ...base, ledgerReservedThrough: 10 })).toEqual({
      highWaterMark: 11,
      setval: { value: 11, isCalled: true },
    });
    expect(
      restoredHighWaterMark({
        restoredLastValue: 0,
        restoredMaxUserId: 0,
        restoredCommittedCeiling: 10,
        ledgerCeiling: 0,
        ledgerReservedThrough: 10,
      }),
    ).toEqual({ highWaterMark: 10, setval: { value: 11, isCalled: false } });
  });

  it('takes the largest source, including the ledger ceiling', () => {
    expect(
      restoredHighWaterMark({
        restoredLastValue: 500,
        restoredMaxUserId: 480,
        restoredCommittedCeiling: 1010,
        ledgerCeiling: 2010,
        ledgerReservedThrough: 10,
      }),
    ).toEqual({ highWaterMark: 2010, setval: { value: 2010, isCalled: true } });
  });

  it('stops when the ledger records a different reserved range', () => {
    expect(() => restoredHighWaterMark({ ...base, ledgerReservedThrough: 0 })).toThrow(ReservedArilIntegrityError);
  });
});

describe('checkReservedIds', () => {
  const db = (rows: { user_id: string; aril_id: string; reservation: string }[], minValue = '11'): Queryable => ({
    query: (async (text: string) =>
      text.includes('pg_sequences')
        ? { rows: [{ min_value: minValue, start_value: minValue }], rowCount: 1 }
        : { rows, rowCount: rows.length }) as Queryable['query'],
  });
  const intact = ARIL_RESERVED_IDS.map((r) => ({
    user_id: String(r.n),
    aril_id: formatArilNumeric(r.n),
    reservation: r.reservation,
  }));

  it('passes when the register and the sequence floor are intact', async () => {
    expect(await checkReservedIds(db(intact))).toEqual([]);
  });

  it('reports a missing reservation', async () => {
    expect(await checkReservedIds(db(intact.slice(1)))).toEqual([
      'identity.aril_reserved_ids differs from the reserved set',
    ]);
  });

  it('reports a sequence that could issue a reserved ID', async () => {
    expect(await checkReservedIds(db(intact, '1'))).toEqual(['identity.aril_counter could issue a reserved ID']);
  });
});
