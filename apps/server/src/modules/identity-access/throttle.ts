/**
 * Login backoff and per-source limits (owner decision DBD-70; valkey-design.md rate_limit:*).
 *
 *  - PROGRESSIVE BACKOFF, no hard lockout: after `free` failures within the failure window
 *    each further failure doubles a delay (base, 2x base, … capped). While the delay runs,
 *    attempts are refused with Retry-After and do NOT extend it; the delay always ends by
 *    itself. It applies per account (keyed hash of the normalized e-mail, existing or not,
 *    so the answer reveals nothing) and per source (keyed hash of the client address).
 *    Known trade-off of any per-account backoff: someone can keep delaying logins to an
 *    account by failing against it; the cap bounds this to `maxDelayS` per attempt wave.
 *  - Fixed-window counters for registration, guest creation and the age gate.
 *  - Valkey holds only keyed hashes, never an address or e-mail (DBD-54).
 *  - Every operation here touches Valkey and FAILS CLOSED: a Valkey error propagates and the
 *    caller refuses the operation (DBD-67).
 */
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import { IdentityError } from './errors.js';
import type { IdentityPolicy } from './policy.js';
import type { KeyedHash } from './tokens.js';

export type SourceId = string | null;

export interface Throttle {
  /** Refuses with `throttled` while a login delay is running for the account or the source. */
  assertLoginAllowed(email: string, source: SourceId): Promise<void>;
  recordLoginFailure(email: string, source: SourceId): Promise<void>;
  recordLoginSuccess(email: string): Promise<void>;
  /** Fixed-window limit per source. Counts the attempt, refuses when over `max`. */
  limit(operation: 'age' | 'guest' | 'register', source: SourceId, max: number, windowS: number): Promise<void>;
}

export const backoffDelayS = (failures: number, free: number, base: number, max: number): number =>
  failures <= free ? 0 : Math.min(max, base * 2 ** Math.min(failures - free - 1, 30));

export function createThrottle(
  ephemeral: EphemeralStore,
  keyed: KeyedHash,
  policy: IdentityPolicy['throttle'],
): Throttle {
  const sourceKey = (source: SourceId): string => keyed('src', source ?? 'unknown');
  const accountKey = (email: string): string => keyed('acct', email);

  const lockedFor = async (key: string): Promise<number> => {
    const ttl = await ephemeral.pttl(`${key}:lock`);
    return ttl > 0 ? Math.ceil(ttl / 1000) : 0;
  };

  const fail = async (key: string, free: number): Promise<void> => {
    const failures = await ephemeral.incr(key, policy.failureWindowS * 1000);
    const delay = backoffDelayS(failures, free, policy.baseDelayS, policy.maxDelayS);
    if (delay > 0) await ephemeral.setWithTtl(`${key}:lock`, '1', delay * 1000);
  };

  return {
    async assertLoginAllowed(email, source) {
      const [account, src] = await Promise.all([
        lockedFor(`rate_limit:login:acct:${accountKey(email)}`),
        lockedFor(`rate_limit:login:src:${sourceKey(source)}`),
      ]);
      const wait = Math.max(account, src);
      if (wait > 0) throw new IdentityError('throttled', 'login delayed', { retryAfterS: wait });
    },
    async recordLoginFailure(email, source) {
      await Promise.all([
        fail(`rate_limit:login:acct:${accountKey(email)}`, policy.loginAccountFree),
        fail(`rate_limit:login:src:${sourceKey(source)}`, policy.loginSourceFree),
      ]);
    },
    async recordLoginSuccess(email) {
      const key = `rate_limit:login:acct:${accountKey(email)}`;
      await ephemeral.del(key, `${key}:lock`);
    },
    async limit(operation, source, max, windowS) {
      const key = `rate_limit:${operation}:src:${sourceKey(source)}`;
      const count = await ephemeral.incr(key, windowS * 1000);
      if (count > max) {
        const ttl = await ephemeral.pttl(key);
        throw new IdentityError('throttled', `${operation} limit`, {
          retryAfterS: ttl > 0 ? Math.ceil(ttl / 1000) : windowS,
        });
      }
    },
  };
}
