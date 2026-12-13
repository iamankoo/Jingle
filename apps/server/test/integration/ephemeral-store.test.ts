/**
 * Ephemeral store and event bus against real Valkey (Phase 1 §D): TTL expiry,
 * the atomic conditional multi-key update under contention (zero double
 * updates), per-key ordering on the bus, the store-epoch detector, the ACL, and
 * the performance baseline of the atomic primitive.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ABSENT, STORE_EPOCH_KEY } from '../../src/infra/ephemeral/ephemeral-store.js';
import { StoreUnavailableError } from '../../src/infra/errors.js';
import { bus, eventually, repoRoot, sleep, valkey } from './helpers.js';

const store = valkey('ephemeral-tests');
const run = `test:${process.pid}:${Date.now()}`;
beforeAll(() => store.ping());
afterAll(() => store.close());

describe('TTL keys', () => {
  it('expire after their TTL', async () => {
    await store.setWithTtl(`${run}:ttl`, 'v', 300);
    expect(await store.get(`${run}:ttl`)).toBe('v');
    expect(await store.pttl(`${run}:ttl`)).toBeGreaterThan(0);
    await sleep(500);
    expect(await store.get(`${run}:ttl`)).toBeNull();
  });

  it('SET NX creates only once', async () => {
    expect(await store.setIfAbsent(`${run}:nx`, 'a', 5000)).toBe(true);
    expect(await store.setIfAbsent(`${run}:nx`, 'b', 5000)).toBe(false);
    expect(await store.get(`${run}:nx`)).toBe('a');
  });
});

describe('atomic counter with a TTL (incr)', () => {
  it('counts atomically, sets the TTL only when it creates the counter, and expires', async () => {
    const key = `${run}:incr`;
    expect(await store.incr(key, 700)).toBe(1);
    const firstTtl = await store.pttl(key);
    expect(firstTtl).toBeGreaterThan(0);
    await sleep(200);
    expect(await store.incr(key, 60_000)).toBe(2); // a later increment must NOT extend the window
    expect(await store.pttl(key)).toBeLessThanOrEqual(firstTtl);
    await sleep(700);
    expect(await store.get(key)).toBeNull();
    expect(await store.incr(key, 700)).toBe(1); // a new window starts at 1
  });

  it('never loses an increment under contention', async () => {
    const key = `${run}:incr-race`;
    const results = await Promise.all(Array.from({ length: 50 }, () => store.incr(key, 30_000)));
    expect([...results].sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    await expect(store.incr(key, 0)).rejects.toThrow(RangeError);
  });
});

describe('atomic conditional multi-key update', () => {
  it('applies all writes only when every expectation holds', async () => {
    const a = `${run}:cas:a`;
    const b = `${run}:cas:b`;
    expect(
      await store.conditionalUpdate(
        [
          { key: a, expected: ABSENT, next: '1' },
          { key: b, expected: ABSENT, next: '1' },
        ],
        10_000,
      ),
    ).toBe(true);
    expect(
      await store.conditionalUpdate(
        [
          { key: a, expected: '1', next: '2' },
          { key: b, expected: 'wrong', next: '2' },
        ],
        10_000,
      ),
    ).toBe(false);
    expect([await store.get(a), await store.get(b)]).toEqual(['1', '1']); // nothing changed
    expect(
      await store.conditionalUpdate(
        [
          { key: a, expected: '1', next: null },
          { key: b, expected: '1', next: '2' },
        ],
        10_000,
      ),
    ).toBe(true);
    expect([await store.get(a), await store.get(b)]).toEqual([null, '2']);
    expect(await store.pttl(b)).toBeGreaterThan(0); // every write keeps a TTL
  });

  it('has zero double updates under concurrent contention', async () => {
    // Two "participants" must be claimed together; 40 clients race 25 rounds each.
    const x = `${run}:race:x`;
    const y = `${run}:race:y`;
    await store.setWithTtl(x, '0', 60_000);
    await store.setWithTtl(y, '0', 60_000);
    const clients = Array.from({ length: 8 }, (_, i) => valkey(`race-${i}`));
    let wins = 0;
    await Promise.all(
      Array.from({ length: 40 }, async (_, worker) => {
        const c = clients[worker % clients.length] as ReturnType<typeof valkey>;
        for (let round = 0; round < 25; round += 1) {
          const current = await c.get(x);
          const ok = await c.conditionalUpdate(
            [
              { key: x, expected: current ?? ABSENT, next: String(Number(current) + 1) },
              { key: y, expected: current ?? ABSENT, next: String(Number(current) + 1) },
            ],
            60_000,
          );
          if (ok) wins += 1;
        }
      }),
    );
    await Promise.all(clients.map((c) => c.close()));
    const [fx, fy] = [Number(await store.get(x)), Number(await store.get(y))];
    expect(fx).toBe(fy); // both keys always moved together
    expect(fx).toBe(wins); // every success is exactly one increment: no double update, no lost update
    expect(wins).toBeGreaterThan(0);
  });

  it('records the throughput baseline for capacity planning (Phase 1 §D performance)', async () => {
    const key = `${run}:perf`;
    await store.setWithTtl(key, '0', 60_000);
    const n = 2000;
    const started = process.hrtime.bigint();
    for (let i = 0; i < n; i += 1) {
      await store.conditionalUpdate([{ key, expected: String(i), next: String(i + 1) }], 60_000);
    }
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    const sequentialOpsPerSecond = Math.round(n / seconds);
    const parallelStarted = process.hrtime.bigint();
    const clients = Array.from({ length: 8 }, (_, i) => valkey(`perf-${i}`));
    await Promise.all(
      clients.map(async (c, i) => {
        for (let j = 0; j < 500; j += 1) {
          await c.conditionalUpdate(
            [{ key: `${run}:perf:${i}`, expected: j === 0 ? ABSENT : String(j - 1), next: String(j) }],
            60_000,
          );
        }
      }),
    );
    const parallelSeconds = Number(process.hrtime.bigint() - parallelStarted) / 1e9;
    await Promise.all(clients.map((c) => c.close()));
    const result = {
      recordedAt: new Date().toISOString(),
      operation: 'conditionalUpdate (1 key, Lua script)',
      sequentialOps: n,
      sequentialOpsPerSecond,
      parallelClients: 8,
      parallelOpsPerSecond: Math.round(4000 / parallelSeconds),
      note: 'Codespaces/CI measurement, not a capacity claim (Phase 9 measures the target host).',
    };
    mkdirSync(join(repoRoot, '.data'), { recursive: true });
    writeFileSync(join(repoRoot, '.data', 'perf-baseline-ephemeral.json'), `${JSON.stringify(result, null, 2)}\n`);
    console.log('ephemeral-store baseline', result);
    expect(sequentialOpsPerSecond).toBeGreaterThan(0);
  });
});

describe('event bus', () => {
  it('delivers one key’s messages in publish order', async () => {
    const publisherStore = valkey('bus-pub');
    const subscriberStore = valkey('bus-sub');
    const pub = bus(publisherStore);
    const sub = bus(subscriberStore);
    const channel = `bus:test:${process.pid}:order`;
    const received: number[] = [];
    const unsubscribe = await sub.subscribe(channel, (m) => received.push(Number(m)));
    for (let i = 0; i < 500; i += 1) await pub.publish(channel, String(i));
    await eventually(
      async () => received.length,
      (n) => n === 500,
    );
    expect(received).toEqual(Array.from({ length: 500 }, (_, i) => i));
    await unsubscribe();
    await Promise.all([pub.close(), sub.close()]);
    await Promise.all([publisherStore.close(), subscriberStore.close()]);
  });

  it('refuses channels outside the documented set', async () => {
    const b = bus(store);
    await expect(b.publish('other:channel', 'x')).rejects.toThrow(/unknown bus channel/);
  });
});

describe('store epoch and access control', () => {
  it('creates the epoch once and reports the same value afterwards', async () => {
    const first = await store.storeEpoch();
    const second = await store.storeEpoch();
    expect(second).toEqual({ epoch: first.epoch, reset: false });
    expect(await store.pttl(STORE_EPOCH_KEY)).toBe(-1); // documented TTL exception
  });

  it('denies administrative commands and keys outside the documented groups to the application user', async () => {
    await expect(store.client.flushall()).rejects.toThrow(/NOPERM/);
    await expect(store.client.keys('*')).rejects.toThrow(/NOPERM/);
    await expect(store.client.config('GET', 'maxmemory')).rejects.toThrow(/NOPERM/);
    await expect(store.setWithTtl('unlisted:key', 'v', 1000)).rejects.toBeInstanceOf(StoreUnavailableError);
  });
});
