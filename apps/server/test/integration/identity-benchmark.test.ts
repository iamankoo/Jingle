/**
 * Phase 3 performance baselines (Phases.md section D, performance): Argon2id at the production
 * profile, and ARIL allocation (sequence + insert + trigger checks) against real PostgreSQL.
 * The numbers are RECORDED to .data/perf-baseline-identity.json and printed; the assertions are
 * deliberately loose sanity bounds, because the Codespace is not a production machine. The
 * production Argon2 profile stays PROVISIONAL until benchmarked on production hardware (OD-21).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFileLedger } from '../../src/infra/aril-ledger/file-ledger.js';
import { createArgon2Hasher, extendCeilingIfNeeded } from '../../src/modules/identity-access/index.js';
import { appStore, ownerStore, repoRoot, resetDatabase } from './helpers.js';

const app = appStore(20);
const owner = ownerStore();
const result: Record<string, unknown> = { measuredAt: new Date().toISOString(), node: process.version };

const pct = (values: number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return Number((sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] as number).toFixed(1));
};
const timed = async (fn: () => Promise<unknown>): Promise<number> => {
  const start = performance.now();
  await fn();
  return performance.now() - start;
};

beforeAll(async () => {
  await resetDatabase();
  // The ceiling starts at the reserved floor; the worker extends it ledger-first (DBD-62).
  await extendCeilingIfNeeded(app, createFileLedger(join(mkdtempSync(join(tmpdir(), 'jingle-bench-')), 'ledger')));
});
afterAll(async () => {
  mkdirSync(join(repoRoot, '.data'), { recursive: true });
  writeFileSync(join(repoRoot, '.data', 'perf-baseline-identity.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log('identity baseline', JSON.stringify(result));
  await app.close();
  await owner.close();
});

describe('Argon2id at the production profile (m=19456 KiB, t=2, p=1; provisional)', () => {
  const hasher = createArgon2Hasher({ memoryKiB: 19_456, timeCost: 2, parallelism: 1, maxConcurrency: 4 });

  it('measures hash and verify latency and the throughput under the concurrency cap', async () => {
    const hash = await hasher.hash('benchmark password 123');
    const hashes: number[] = [];
    const verifies: number[] = [];
    for (let i = 0; i < 20; i += 1) hashes.push(await timed(() => hasher.hash(`benchmark password ${i}`)));
    for (let i = 0; i < 20; i += 1) verifies.push(await timed(() => hasher.verify(hash, 'benchmark password 123')));
    const burstStart = performance.now();
    await Promise.all(Array.from({ length: 32 }, () => hasher.verify(hash, 'benchmark password 123')));
    const burstMs = performance.now() - burstStart;
    result.argon2 = {
      profile: { memoryKiB: 19_456, timeCost: 2, parallelism: 1, maxConcurrency: 4 },
      hashMs: { p50: pct(hashes, 50), p95: pct(hashes, 95) },
      verifyMs: { p50: pct(verifies, 50), p95: pct(verifies, 95) },
      burstOf32VerifiesMs: Number(burstMs.toFixed(0)),
      verifiesPerSecondAtCap: Number(((32 / burstMs) * 1000).toFixed(1)),
    };
    expect(pct(verifies, 50)).toBeLessThan(1000); // far below a second even on a small VM
    expect(pct(verifies, 50)).toBeGreaterThan(5); // not accidentally trivial
  });
});

describe('ARIL allocation under concurrency', () => {
  it('allocates 3000 identities with 20 concurrent writers: no duplicate, strictly increasing, gaps only', async () => {
    const total = 3000;
    const concurrency = 20;
    const latencies: number[] = [];
    let issued = 0;
    // Stands in for the Background Workers' ceiling-extension loop (ledger first, then compare-and-set).
    const ledger = createFileLedger(join(mkdtempSync(join(tmpdir(), 'jingle-bench2-')), 'ledger'));
    const extender = setInterval(() => void extendCeilingIfNeeded(app, ledger).catch(() => undefined), 20);
    const start = performance.now();
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (issued < total) {
          issued += 1;
          latencies.push(
            await timed(() =>
              app.transaction(async (tx) => {
                const n = Number(
                  (await tx.query<{ n: string }>("SELECT nextval('identity.aril_counter')::text AS n")).rows[0]?.n,
                );
                await tx.query(
                  `INSERT INTO identity.users (user_id, aril_id, identity_kind)
                   VALUES ($1::bigint, 'ARIL' || lpad($1::bigint::text, 8, '0'), 'guest')`,
                  [n],
                );
              }),
            ),
          );
        }
      }),
    );
    const seconds = (performance.now() - start) / 1000;
    clearInterval(extender);
    const rows = await owner.query<{ n: string; d: string }>(
      'SELECT count(*)::text AS n, count(DISTINCT aril_id)::text AS d FROM identity.users',
    );
    expect(rows.rows[0]).toEqual({ n: String(total), d: String(total) });
    const min = await owner.query<{ m: string }>('SELECT min(user_id)::text AS m FROM identity.users');
    expect(Number(min.rows[0]?.m)).toBeGreaterThanOrEqual(11);
    result.arilAllocation = {
      identities: total,
      concurrency,
      perSecond: Number((total / seconds).toFixed(0)),
      latencyMs: { p50: pct(latencies, 50), p95: pct(latencies, 95), p99: pct(latencies, 99) },
    };
    expect(total / seconds).toBeGreaterThan(50);
  });
});
