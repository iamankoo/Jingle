/**
 * Cached, VERSIONED block sets (task 4.4; AD-17; X-5; valkey-design.md "block sets").
 *
 * Key `social:blocks:<userId>` holds `{"v":<version>,"out":[ids I block],"in":[ids that block me]}`.
 * PostgreSQL is authoritative: `social.blocked_users` holds the blocks and
 * `social.block_set_versions` the version, which every block change bumps for BOTH users in the
 * same transaction. Rules that make the cache safe:
 *  - a WRITER installs the new set after commit only if its version is higher than the cached one
 *    (compare-and-set), so an older writer can never overwrite a newer one;
 *  - a READER that misses the cache loads (version, sets) from PostgreSQL and installs them ONLY
 *    if the key is absent, so a slow reader can never overwrite a newer value;
 *  - an outbox handler repeats the writer's step from the committed event, repairing a skipped
 *    or failed synchronous update (Valkey down at commit time);
 *  - every key has a TTL, so even a lost repair heals;
 *  - a lookup that can neither read the cache nor PostgreSQL THROWS: callers treat it as "blocked"
 *    (fail closed, X-5).
 */
import type { Queryable } from '../../infra/durable/durable-store.js';
import { ABSENT, type EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import { StoreTimeoutError, StoreUnavailableError } from '../../infra/errors.js';

export interface BlockSets {
  readonly version: number;
  /** Users this user has blocked. */
  readonly out: ReadonlySet<number>;
  /** Users who have blocked this user. */
  readonly in: ReadonlySet<number>;
}

/** [provisional] Cache lifetime. A lost repair is healed at most this long after the change. */
export const BLOCK_CACHE_TTL_MS = 10 * 60 * 1000;
const CAS_ATTEMPTS = 5;

export const blockSetKey = (userId: number): string => `social:blocks:${userId}`;

const isStoreDown = (e: unknown): boolean => e instanceof StoreUnavailableError || e instanceof StoreTimeoutError;

function encode(sets: BlockSets): string {
  return JSON.stringify({ v: sets.version, out: [...sets.out], in: [...sets.in] });
}
function decode(raw: string | null): BlockSets | null {
  if (raw === null) return null;
  try {
    const o = JSON.parse(raw) as { v?: unknown; out?: unknown; in?: unknown };
    if (typeof o.v !== 'number' || !Array.isArray(o.out) || !Array.isArray(o.in)) return null;
    return { version: o.v, out: new Set(o.out as number[]), in: new Set(o.in as number[]) };
  } catch {
    return null; // a corrupt entry is a miss, never an answer
  }
}

/** Reads one user's block sets and version from PostgreSQL in a single statement (one snapshot). */
export async function loadBlockSets(db: Queryable, userId: number): Promise<BlockSets> {
  const row = (
    await db.query<{ v: string | null; out: string[] | null; in_: string[] | null }>(
      `SELECT (SELECT version FROM social.block_set_versions WHERE user_id = $1) AS v,
              (SELECT array_agg(blocked_user_id::text) FROM social.blocked_users WHERE blocker_user_id = $1) AS out,
              (SELECT array_agg(blocker_user_id::text) FROM social.blocked_users WHERE blocked_user_id = $1) AS in_`,
      [userId],
    )
  ).rows[0];
  return {
    version: row?.v ? Number(row.v) : 0,
    out: new Set((row?.out ?? []).map(Number)),
    in: new Set((row?.in_ ?? []).map(Number)),
  };
}

export interface BlockCache {
  /** The sets of a user: cache first, PostgreSQL on a miss or outage. Throws if neither works (fail closed). */
  get(db: Queryable, userId: number): Promise<BlockSets>;
  /** True when either user blocks the other. Throws if it cannot be decided (callers fail closed). */
  isBlockedEitherWay(db: Queryable, a: number, b: number): Promise<boolean>;
  /** Installs a user's committed sets if newer than the cached version. Throws if Valkey is unreachable. */
  refresh(db: Queryable, userId: number): Promise<void>;
}

export function createBlockCache(ephemeral: EphemeralStore): BlockCache {
  async function install(key: string, next: BlockSets, replaceOlder: boolean): Promise<void> {
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt += 1) {
      const raw = await ephemeral.get(key);
      const current = decode(raw);
      if (current && current.version >= next.version) return; // equal or newer already there
      if (raw !== null && !replaceOlder && current) return;
      const ok = await ephemeral.conditionalUpdate(
        [{ key, expected: raw === null ? ABSENT : raw, next: encode(next) }],
        BLOCK_CACHE_TTL_MS,
      );
      if (ok) return;
    }
  }

  async function get(db: Queryable, userId: number): Promise<BlockSets> {
    let cacheUp = true;
    try {
      const hit = decode(await ephemeral.get(blockSetKey(userId)));
      if (hit) return hit;
    } catch (e) {
      if (!isStoreDown(e)) throw e;
      cacheUp = false;
    }
    const loaded = await loadBlockSets(db, userId); // PostgreSQL failing here propagates: fail closed
    if (cacheUp) await install(blockSetKey(userId), loaded, false).catch(() => undefined);
    return loaded;
  }

  return {
    get,
    async isBlockedEitherWay(db, a, b) {
      const sets = await get(db, a);
      return sets.out.has(b) || sets.in.has(b);
    },
    async refresh(db, userId) {
      await install(blockSetKey(userId), await loadBlockSets(db, userId), true);
    },
  };
}
