/**
 * In-memory implementation of the EphemeralStore interface, for unit tests and for the
 * explicit local-only mode of the integration helpers (JINGLE_TEST_EPHEMERAL=memory).
 *
 * It models the documented semantics: every key has a TTL, `setIfAbsent` is NX, `incr` sets
 * the TTL only when it creates the counter, and `conditionalUpdate` is all-or-nothing.
 * It is NOT a substitute for Valkey: the integration job in CI always uses the real server,
 * and `ephemeral-store.test.ts` checks the real `incr` script.
 */
import type { ConditionalWrite, EphemeralStore } from '../../src/infra/ephemeral/ephemeral-store.js';
import { ABSENT } from '../../src/infra/ephemeral/ephemeral-store.js';
import { StoreUnavailableError } from '../../src/infra/errors.js';

export interface MemoryEphemeral extends EphemeralStore {
  /** Simulates an outage: every command fails like an unreachable Valkey until `up()`. */
  down(): void;
  up(): void;
  /** Moves the store's clock forward (milliseconds), expiring keys. */
  advance(ms: number): void;
  /** Every key currently stored (for assertions about what is, and is not, kept). */
  keys(): string[];
  dump(): Record<string, string>;
}

export function createMemoryEphemeral(): MemoryEphemeral {
  const data = new Map<string, { value: string; expiresAt: number | null }>();
  let offset = 0;
  let isDown = false;
  const now = (): number => Date.now() + offset;

  const live = (key: string): { value: string; expiresAt: number | null } | undefined => {
    const entry = data.get(key);
    if (entry && entry.expiresAt !== null && entry.expiresAt <= now()) {
      data.delete(key);
      return undefined;
    }
    return entry;
  };
  const guard = (): void => {
    if (isDown) throw new StoreUnavailableError('valkey unreachable (test double)', 'valkey', 'ECONNREFUSED');
  };
  const ttl = (ms: number): void => {
    if (!Number.isInteger(ms) || ms <= 0) throw new RangeError('every ephemeral key needs a positive integer TTL');
  };

  const store: MemoryEphemeral = {
    client: new Proxy(
      {},
      { get: () => () => Promise.reject(new Error('raw client is not available in the memory store')) },
    ) as never,
    async setWithTtl(key, value, ttlMs) {
      guard();
      ttl(ttlMs);
      data.set(key, { value, expiresAt: now() + ttlMs });
    },
    async setIfAbsent(key, value, ttlMs) {
      guard();
      ttl(ttlMs);
      if (live(key)) return false;
      data.set(key, { value, expiresAt: now() + ttlMs });
      return true;
    },
    async get(key) {
      guard();
      return live(key)?.value ?? null;
    },
    async del(...keys) {
      guard();
      let n = 0;
      for (const key of keys) if (live(key) && data.delete(key)) n += 1;
      return n;
    },
    async pttl(key) {
      guard();
      const entry = live(key);
      if (!entry) return -2;
      return entry.expiresAt === null ? -1 : entry.expiresAt - now();
    },
    async incr(key, ttlMs) {
      guard();
      ttl(ttlMs);
      const entry = live(key);
      if (!entry) {
        data.set(key, { value: '1', expiresAt: now() + ttlMs });
        return 1;
      }
      const next = Number(entry.value) + 1;
      data.set(key, { value: String(next), expiresAt: entry.expiresAt });
      return next;
    },
    async add(key, amount, ttlMs) {
      guard();
      ttl(ttlMs);
      const entry = live(key);
      if (!entry) {
        data.set(key, { value: String(amount), expiresAt: now() + ttlMs });
        return amount;
      }
      const next = Number(entry.value) + amount;
      data.set(key, { value: String(next), expiresAt: entry.expiresAt });
      return next;
    },
    async conditionalUpdate(writes: readonly ConditionalWrite[], ttlMs) {
      guard();
      ttl(ttlMs);
      for (const w of writes) {
        const current = live(w.key)?.value;
        if (w.expected === ABSENT ? current !== undefined : current !== w.expected) return false;
      }
      for (const w of writes) {
        if (w.next === null) data.delete(w.key);
        else data.set(w.key, { value: w.next, expiresAt: now() + ttlMs });
      }
      return true;
    },
    async storeEpoch() {
      guard();
      return { epoch: 'memory', reset: false };
    },
    async runScript() {
      guard();
      throw new Error('server-side scripts need a real Valkey (the memory store cannot run them)');
    },
    async ping() {
      guard();
    },
    async close() {
      data.clear();
    },
    down() {
      isDown = true;
    },
    up() {
      isDown = false;
    },
    advance(ms) {
      offset += ms;
    },
    keys() {
      return [...data.keys()].filter((k) => live(k) !== undefined);
    },
    dump() {
      return Object.fromEntries(
        [...data.keys()].filter((k) => live(k)).map((k) => [k, (live(k) as { value: string }).value]),
      );
    },
  };
  return store;
}
