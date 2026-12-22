/**
 * Ephemeral State Store adapter: Valkey (task 1.4; AD-03; valkey-design.md).
 *
 * Capabilities exposed, and nothing more:
 *  - TTL keys: every write takes a TTL (valkey-design.md §1 rule 2);
 *  - the atomic conditional multi-key update chosen in G3: one server-side
 *    script that compares every key with its expected value and, only if all
 *    match, writes every new value (valkey-design.md §5);
 *  - the store-epoch reset detector (valkey-design.md §9);
 *  - named server-side scripts, for the scripts later phases add (§5).
 *
 * The client never queues commands while disconnected (enableOfflineQueue: false),
 * so an outage surfaces immediately as StoreUnavailableError and callers fail
 * closed (valkey-design.md §9). Valkey is never authoritative for correctness.
 */
import { randomBytes } from 'node:crypto';
import { Redis as Valkey, type RedisOptions } from 'iovalkey';
import { mapValkeyError } from '../errors.js';

export const STORE_EPOCH_KEY = 'connection:store-epoch';
/** Expected-value sentinel meaning "the key must not exist". */
export const ABSENT = Symbol('absent');
export type Expected = string | typeof ABSENT;

export interface ConditionalWrite {
  readonly key: string;
  readonly expected: Expected;
  /** New value; null deletes the key. */
  readonly next: string | null;
}

export interface ValkeySettings {
  readonly host: string;
  readonly port: number;
  readonly username: string;
  readonly password: string;
  readonly tls: boolean;
  readonly connectTimeoutMs?: number;
  readonly commandTimeoutMs?: number;
  readonly connectionName: string;
}

export interface EphemeralStore {
  setWithTtl(key: string, value: string, ttlMs: number): Promise<void>;
  /** SET NX PX: true when the key was created. */
  setIfAbsent(key: string, value: string, ttlMs: number): Promise<boolean>;
  get(key: string): Promise<string | null>;
  del(...keys: string[]): Promise<number>;
  pttl(key: string): Promise<number>;
  /**
   * Atomically increments an integer counter and returns the new value. The TTL is set
   * when the counter is created (value 1) and is not extended by later increments, so a
   * counter always expires one window after its first increment.
   */
  incr(key: string, ttlMs: number): Promise<number>;
  /** Like `incr`, adding a whole number of at least 1 (a total, not a count). The TTL is set when the counter is created. */
  add(key: string, amount: number, ttlMs: number): Promise<number>;
  /** All-or-nothing: applies every write only if every expected value matches. */
  conditionalUpdate(writes: readonly ConditionalWrite[], ttlMs: number): Promise<boolean>;
  /** Returns the current epoch, creating one if missing; `reset` is true if it had to be created. */
  storeEpoch(): Promise<{ epoch: string; reset: boolean }>;
  ping(): Promise<void>;
  close(): Promise<void>;
  /**
   * Runs a named server-side script (valkey-design.md §5) atomically. Every key the script writes
   * must be passed in `keys` or live in a key group the application ACL allows; every key it
   * creates must receive a TTL by the script itself (rule 2) except the documented exceptions.
   */
  runScript(script: string, keys: readonly string[], args: readonly (string | number)[]): Promise<unknown>;
  /** The raw client, for the scripts of later phases; layer 0 only. */
  readonly client: Valkey;
}

const ABSENT_MARKER = '\u0000absent';

/**
 * KEYS: the n keys. ARGV: n expected values, n new values, then the TTL in ms.
 * The ABSENT_MARKER expected value means "must not exist"; the same marker as a
 * new value means "delete". Returns 1 when applied, 0 when any comparison failed.
 */
export const CONDITIONAL_UPDATE_SCRIPT = `
local n = #KEYS
local absent = '\\0absent'
for i = 1, n do
  local current = redis.call('GET', KEYS[i])
  local expected = ARGV[i]
  if expected == absent then
    if current then return 0 end
  elseif current ~= expected then
    return 0
  end
end
local ttl = tonumber(ARGV[2 * n + 1])
for i = 1, n do
  local nextValue = ARGV[n + i]
  if nextValue == absent then
    redis.call('DEL', KEYS[i])
  else
    redis.call('SET', KEYS[i], nextValue, 'PX', ttl)
  end
end
return 1
`;

/** KEYS[1] counter; ARGV[1] TTL in ms. Returns the new value. */
export const INCR_WITH_TTL_SCRIPT = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return n
`;

/** KEYS[1] counter; ARGV[1] TTL in ms, ARGV[2] amount. Returns the new value. */
export const ADD_WITH_TTL_SCRIPT = `
local n = redis.call('INCRBY', KEYS[1], ARGV[2])
if n == tonumber(ARGV[2]) then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return n
`;

function assertTtl(ttlMs: number): void {
  if (!Number.isInteger(ttlMs) || ttlMs <= 0) throw new RangeError('every ephemeral key needs a positive integer TTL');
}

export function createEphemeralStore(settings: ValkeySettings, overrides: Partial<RedisOptions> = {}): EphemeralStore {
  const options: RedisOptions = {
    host: settings.host,
    port: settings.port,
    username: settings.username,
    password: settings.password,
    connectionName: settings.connectionName,
    connectTimeout: settings.connectTimeoutMs ?? 2_000,
    commandTimeout: settings.commandTimeoutMs ?? 1_000,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    lazyConnect: true,
    retryStrategy: (times) => Math.min(times * 200, 2_000),
    ...(settings.tls ? { tls: {} } : {}),
    ...overrides,
  };
  const client = new Valkey(options);
  // Connection errors are reported through command failures and readiness.
  client.on('error', () => undefined);
  const connecting = client.connect().catch(() => undefined);

  const call = async <T>(fn: () => Promise<T>): Promise<T> => {
    await connecting;
    try {
      return await fn();
    } catch (error) {
      throw mapValkeyError(error);
    }
  };

  return {
    client,
    async setWithTtl(key, value, ttlMs) {
      assertTtl(ttlMs);
      await call(() => client.set(key, value, 'PX', ttlMs));
    },
    async setIfAbsent(key, value, ttlMs) {
      assertTtl(ttlMs);
      return (await call(() => client.set(key, value, 'PX', ttlMs, 'NX'))) === 'OK';
    },
    get: (key) => call(() => client.get(key)),
    del: (...keys) => call(() => client.del(...keys)),
    pttl: (key) => call(() => client.pttl(key)),
    async incr(key, ttlMs) {
      assertTtl(ttlMs);
      return Number(await call(() => client.eval(INCR_WITH_TTL_SCRIPT, 1, key, String(ttlMs))));
    },
    async add(key, amount, ttlMs) {
      assertTtl(ttlMs);
      if (!Number.isSafeInteger(amount) || amount < 1) throw new RangeError('add needs a whole amount of at least 1');
      return Number(await call(() => client.eval(ADD_WITH_TTL_SCRIPT, 1, key, String(ttlMs), String(amount))));
    },
    async conditionalUpdate(writes, ttlMs) {
      assertTtl(ttlMs);
      if (writes.length === 0) throw new RangeError('conditionalUpdate needs at least one key');
      const keys = writes.map((w) => w.key);
      if (new Set(keys).size !== keys.length) throw new RangeError('conditionalUpdate keys must be distinct');
      const args = [
        ...writes.map((w) => (w.expected === ABSENT ? ABSENT_MARKER : w.expected)),
        ...writes.map((w) => (w.next === null ? ABSENT_MARKER : w.next)),
        String(ttlMs),
      ];
      const result = await call(() => client.eval(CONDITIONAL_UPDATE_SCRIPT, keys.length, ...keys, ...args));
      return result === 1;
    },
    async storeEpoch() {
      const existing = await call(() => client.get(STORE_EPOCH_KEY));
      if (existing !== null) return { epoch: existing, reset: false };
      const fresh = randomBytes(16).toString('hex');
      // Documented TTL exception (valkey-design.md §4.11): the epoch has no TTL.
      const created = await call(() => client.set(STORE_EPOCH_KEY, fresh, 'NX'));
      if (created === 'OK') return { epoch: fresh, reset: true };
      const winner = await call(() => client.get(STORE_EPOCH_KEY));
      return { epoch: winner ?? fresh, reset: true };
    },
    runScript: (script, keys, args) => call(() => client.eval(script, keys.length, ...keys, ...args.map(String))),
    async ping() {
      await call(() => client.ping());
    },
    async close() {
      client.disconnect();
    },
  };
}
