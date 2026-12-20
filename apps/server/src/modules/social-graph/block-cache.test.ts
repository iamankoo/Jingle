import { describe, expect, it } from 'vitest';
import type { Queryable } from '../../infra/durable/durable-store.js';
import { createMemoryEphemeral } from '../../../test/support/memory-ephemeral.js';
import { blockSetKey, createBlockCache } from './block-cache.js';

/** A fake database answering the single block-set statement from an in-memory table. */
function fakeDb(
  rowsByUser: Record<number, { v: number | null; out: number[]; in: number[] }>,
): Queryable & { calls: number } {
  const db = {
    calls: 0,
    async query(_text: string, values?: readonly unknown[]) {
      db.calls += 1;
      const r = rowsByUser[Number(values?.[0])] ?? { v: null, out: [], in: [] };
      return {
        rows: [
          {
            v: r.v === null ? null : String(r.v),
            out: r.out.length ? r.out.map(String) : null,
            in_: r.in.length ? r.in.map(String) : null,
          },
        ],
        rowCount: 1,
      };
    },
  };
  return db as unknown as Queryable & { calls: number };
}

describe('versioned block-set cache (task 4.4; AD-17; X-5)', () => {
  it('builds from the database on a miss, caches the sets with their version, then answers from the cache', async () => {
    const eph = createMemoryEphemeral();
    const db = fakeDb({ 1: { v: 3, out: [2], in: [9] } });
    const cache = createBlockCache(eph);
    expect(await cache.isBlockedEitherWay(db, 1, 2)).toBe(true); // I block 2
    expect(await cache.isBlockedEitherWay(db, 1, 9)).toBe(true); // 9 blocks me
    expect(await cache.isBlockedEitherWay(db, 1, 5)).toBe(false);
    expect(db.calls).toBe(1);
    expect(JSON.parse((await eph.get(blockSetKey(1))) as string)).toEqual({ v: 3, out: [2], in: [9] });
  });

  it('never lets an older version replace a newer one, from a writer or a reader', async () => {
    const eph = createMemoryEphemeral();
    const cache = createBlockCache(eph);
    await eph.setWithTtl(blockSetKey(1), JSON.stringify({ v: 10, out: [4], in: [] }), 60_000);
    await cache.refresh(fakeDb({ 1: { v: 9, out: [], in: [] } }), 1); // older writer
    expect(JSON.parse((await eph.get(blockSetKey(1))) as string).v).toBe(10);
    await cache.refresh(fakeDb({ 1: { v: 11, out: [], in: [] } }), 1); // newer writer wins
    expect(JSON.parse((await eph.get(blockSetKey(1))) as string)).toMatchObject({ v: 11, out: [] });
  });

  it('a reader that missed does not overwrite a value another process installed meanwhile', async () => {
    const eph = createMemoryEphemeral();
    const cache = createBlockCache(eph);
    const db = {
      async query() {
        // while this reader loads, a writer installs version 7
        await eph.setWithTtl(blockSetKey(1), JSON.stringify({ v: 7, out: [8], in: [] }), 60_000);
        return { rows: [{ v: '5', out: null, in_: null }], rowCount: 1 };
      },
    } as unknown as Queryable;
    const sets = await cache.get(db, 1);
    expect(sets.version).toBe(5); // the reader answers from what it loaded ...
    expect(JSON.parse((await eph.get(blockSetKey(1))) as string).v).toBe(7); // ... but the cache keeps the newer value
  });

  it('treats a corrupt entry as a miss', async () => {
    const eph = createMemoryEphemeral();
    await eph.setWithTtl(blockSetKey(1), '{oops', 60_000);
    const cache = createBlockCache(eph);
    expect(await cache.isBlockedEitherWay(fakeDb({ 1: { v: 1, out: [2], in: [] } }), 1, 2)).toBe(true);
  });

  it('answers from PostgreSQL when Valkey is down, and throws (callers fail closed) when neither works', async () => {
    const eph = createMemoryEphemeral();
    eph.down();
    const cache = createBlockCache(eph);
    expect(await cache.isBlockedEitherWay(fakeDb({ 1: { v: 1, out: [2], in: [] } }), 1, 2)).toBe(true);
    const brokenDb = {
      async query() {
        throw new Error('postgres down');
      },
    } as unknown as Queryable;
    await expect(cache.isBlockedEitherWay(brokenDb, 1, 2)).rejects.toThrow('postgres down');
    await expect(cache.refresh(fakeDb({}), 1)).rejects.toBeDefined(); // a refresh with Valkey down reports it
  });
});
