/**
 * The Queue Store: candidate indexes in Valkey (valkey-design.md section 4.4). The authoritative queue is
 * `matching.match_searches` in PostgreSQL; everything here is rebuilt from it (`rebuild`), and a stale entry is harmless
 * because every candidate is verified in PostgreSQL by the reservation. Scripts keep each change all-or-nothing.
 */
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import type { Gender, QueueEntry } from './scoring.js';

export const ENTRY_PREFIX = 'match:queue:entry:';
export const BY_WAIT_KEY = 'match:queue:by-wait';
export const entryKey = (searchId: string) => `${ENTRY_PREFIX}${searchId}`;
export const cooldownKey = (pair: string) => `match:queue:cooldown:${pair}`;
export const genderWindowKey = (userId: number) => `match:queue:gender-window:${userId}`;

/** A stored entry: the queue entry plus the index keys it belongs to (so removal needs no other data). */
export type StoredEntry = QueueEntry & { readonly idx: readonly string[] };

const ADD = `
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
redis.call('ZADD', KEYS[2], ARGV[3], ARGV[4])
redis.call('PEXPIRE', KEYS[2], ARGV[2])
for i = 3, #KEYS do
  redis.call('SADD', KEYS[i], ARGV[4])
  redis.call('PEXPIRE', KEYS[i], ARGV[5])
end
return 1
`;

const REMOVE = `
local raw = redis.call('GET', KEYS[1])
if raw then
  local d = cjson.decode(raw)
  for _, k in ipairs(d.idx or {}) do redis.call('SREM', k, ARGV[1]) end
  redis.call('DEL', KEYS[1])
end
redis.call('ZREM', KEYS[2], ARGV[1])
if raw then return 1 else return 0 end
`;

const SEEKERS = `
local out = {}
for _, id in ipairs(redis.call('ZRANGE', KEYS[1], 0, tonumber(ARGV[1]) - 1)) do
  local raw = redis.call('GET', ARGV[2] .. id)
  if raw then out[#out + 1] = raw else redis.call('ZREM', KEYS[1], id) end
end
return out
`;

/** KEYS: 1 by-wait, 2.. index keys (keyword sets first). ARGV: 1 oldest count, 2 sample per set, 3 cap, 4 prefix. */
const CANDIDATES = `
local seen = {}
local ids = {}
local function add(id) if not seen[id] then seen[id] = true; ids[#ids + 1] = id end end
for i = 2, #KEYS do
  for _, id in ipairs(redis.call('SRANDMEMBER', KEYS[i], tonumber(ARGV[2]))) do add(id) end
end
for _, id in ipairs(redis.call('ZRANGE', KEYS[1], 0, tonumber(ARGV[1]) - 1)) do add(id) end
local out = {}
for _, id in ipairs(ids) do
  if #out >= tonumber(ARGV[3]) then break end
  local raw = redis.call('GET', ARGV[4] .. id)
  if raw then out[#out + 1] = raw end
end
return out
`;

const PUSH_WINDOW = `
redis.call('RPUSH', KEYS[1], ARGV[1])
redis.call('LTRIM', KEYS[1], -tonumber(ARGV[2]), -1)
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return 1
`;

const READ_WINDOW = `return redis.call('LRANGE', KEYS[1], 0, -1)`;

export interface QueueSettings {
  /** Entry TTL, refreshed with the PostgreSQL liveness deadline. */
  readonly entryTtlMs: number;
  /** Index set TTL, refreshed on every add. */
  readonly indexTtlMs: number;
  readonly windowTtlMs: number;
  /** Candidate generation bounds: never a scan of the whole queue. */
  readonly oldestSample: number;
  readonly perSetSample: number;
  readonly candidateCap: number;
}
export const DEFAULT_QUEUE_SETTINGS: QueueSettings = {
  entryTtlMs: 5 * 60_000,
  indexTtlMs: 10 * 60_000,
  windowTtlMs: 24 * 60 * 60_000,
  oldestSample: 100,
  perSetSample: 100,
  candidateCap: 300,
};

export type IndexHash = (label: string, value: string) => string;

/** The index keys an entry joins: its keywords and languages (own countries and continents arrive with OD-05). */
export function indexKeys(
  entry: QueueEntry,
  hash: IndexHash,
): { readonly keywordKeys: string[]; readonly languageKeys: string[]; readonly all: string[] } {
  const keywordKeys = entry.keywords.map((k) => `match:queue:idx:kw:${hash('kw', k)}`);
  const languageKeys = entry.languages.map((l) => `match:queue:idx:lang:${l}`);
  const placeKeys: string[] = [];
  if (entry.attrs?.country) placeKeys.push(`match:queue:idx:country:${entry.attrs.country}`);
  if (entry.attrs?.continent) placeKeys.push(`match:queue:idx:continent:${entry.attrs.continent}`);
  return { keywordKeys, languageKeys, all: [...keywordKeys, ...languageKeys, ...placeKeys] };
}

const parse = (raw: unknown): StoredEntry | null => {
  try {
    return JSON.parse(String(raw)) as StoredEntry;
  } catch {
    return null;
  }
};

export function createQueueStore(
  ephemeral: EphemeralStore,
  hash: IndexHash,
  settings: QueueSettings = DEFAULT_QUEUE_SETTINGS,
) {
  const many = (raws: unknown): StoredEntry[] =>
    (Array.isArray(raws) ? raws : []).map(parse).filter((e): e is StoredEntry => e !== null);
  return {
    settings,
    async add(entry: QueueEntry): Promise<void> {
      const idx = indexKeys(entry, hash).all;
      const stored: StoredEntry = { ...entry, idx };
      await ephemeral.runScript(
        ADD,
        [entryKey(entry.searchId), BY_WAIT_KEY, ...idx],
        [JSON.stringify(stored), settings.entryTtlMs, entry.enqueuedAt, entry.searchId, settings.indexTtlMs],
      );
    },
    async remove(searchId: string): Promise<boolean> {
      return Number(await ephemeral.runScript(REMOVE, [entryKey(searchId), BY_WAIT_KEY], [searchId])) === 1;
    },
    async touch(searchId: string): Promise<void> {
      await ephemeral.client.pexpire(entryKey(searchId), settings.entryTtlMs);
    },
    /** The oldest waiting entries first (fairness). */
    async seekers(count: number): Promise<StoredEntry[]> {
      return many(await ephemeral.runScript(SEEKERS, [BY_WAIT_KEY], [count, ENTRY_PREFIX]));
    },
    /** A bounded candidate set for `seeker`: keyword and language indexes first, then the oldest waiting entries. */
    async candidates(seeker: QueueEntry): Promise<StoredEntry[]> {
      const idx = indexKeys(seeker, hash);
      return many(
        await ephemeral.runScript(
          CANDIDATES,
          [BY_WAIT_KEY, ...idx.keywordKeys, ...idx.languageKeys],
          [settings.oldestSample, settings.perSetSample, settings.candidateCap, ENTRY_PREFIX],
        ),
      );
    },
    async entry(searchId: string): Promise<StoredEntry | null> {
      const raw = await ephemeral.get(entryKey(searchId));
      return raw === null ? null : parse(raw);
    },
    async queuedIds(limit = 5000): Promise<string[]> {
      return (await ephemeral.client.zrange(BY_WAIT_KEY, 0, limit - 1)) as string[];
    },
    async cooldownActive(pair: string): Promise<boolean> {
      return (await ephemeral.get(cooldownKey(pair))) !== null;
    },
    async setCooldown(pair: string, ms: number): Promise<void> {
      await ephemeral.setWithTtl(cooldownKey(pair), '1', ms);
    },
    async recordPartner(userId: number, gender: Gender, window: number): Promise<void> {
      await ephemeral.runScript(PUSH_WINDOW, [genderWindowKey(userId)], [gender, window, settings.windowTtlMs]);
    },
    async genderWindow(userId: number): Promise<Gender[]> {
      const raw = await ephemeral.runScript(READ_WINDOW, [genderWindowKey(userId)], []);
      return (Array.isArray(raw) ? raw : []).filter((g): g is Gender => g === 'f' || g === 'm' || g === 'u');
    },
  };
}

export type QueueStore = ReturnType<typeof createQueueStore>;
