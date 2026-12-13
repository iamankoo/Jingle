/**
 * Session storage (authentication.md §3.1; valkey-design.md §4.2; DBD-63, C-6).
 *
 *  - Anonymous: Valkey only (`session:anon:<hash>`), the only copy. If Valkey loses it the
 *    user repeats the age gate.
 *  - Guest: PostgreSQL `identity.guest_sessions` is authoritative (with `expires_at`);
 *    Valkey `session:guest:<hash>` is a cache rebuilt from it on a miss.
 *  - Registered: PostgreSQL `identity.sessions` is authoritative; Valkey
 *    `session:reg:<hash>` is a short-lived cache (never beyond the session's expiry).
 *
 * Values are JSON strings (the adapter exposes string values only), not Valkey Hashes.
 * Keys are named after the SHA-256 of the token: the raw token never reaches a store.
 * If Valkey is unreachable, guest and registered sessions are read from PostgreSQL;
 * anonymous sessions cannot be (the caller fails closed).
 */
import type { DurableStore } from '../../infra/durable/durable-store.js';
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import { StoreUnavailableError, StoreTimeoutError } from '../../infra/errors.js';
import type { IdentityPolicy } from './policy.js';
import { csrfTokenFor, hashSessionToken, parseSessionToken, type SessionKind } from './tokens.js';

export interface ResolvedSession {
  readonly kind: SessionKind;
  readonly token: string;
  readonly tokenHash: Buffer;
  readonly ageConfirmedAt: Date;
  readonly csrfToken: string;
  /** Guest and registered only. The ARIL counter value; never sent to a client. */
  readonly userId?: number;
  readonly guestSessionId?: string;
  readonly guestUsername?: string;
  readonly sessionId?: string;
  readonly accountStatus?: 'active' | 'deletion_pending';
  readonly purgeAfter?: Date | null;
}

interface AnonRecord {
  readonly ageConfirmedAt: string;
  readonly createdAt: string;
}
interface GuestRecord {
  readonly guestSessionId: string;
  readonly userId: number;
  readonly username: string;
  readonly ageConfirmedAt: string;
  readonly expiresAt: string;
}
interface RegisteredRecord {
  readonly sessionId: string;
  readonly userId: number;
  readonly ageConfirmedAt: string;
  readonly idleExpiresAt: string;
  readonly absoluteExpiresAt: string;
  readonly touchedAt: string;
  readonly accountStatus: 'active' | 'deletion_pending';
  readonly purgeAfter: string | null;
}

export const sessionKey = (kind: SessionKind, tokenHash: Buffer): string =>
  `session:${kind === 'anonymous' ? 'anon' : kind === 'guest' ? 'guest' : 'reg'}:${tokenHash.toString('hex')}`;

const isStoreDown = (error: unknown): boolean =>
  error instanceof StoreUnavailableError || error instanceof StoreTimeoutError;

function parse<T>(raw: string | null): T | null {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null; // a corrupt cache entry is a miss, never an authenticated session
  }
}

export class SessionStore {
  constructor(
    private readonly durable: DurableStore,
    private readonly ephemeral: EphemeralStore,
    private readonly policy: IdentityPolicy,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ------------------------------------------------------------------ anonymous

  async createAnonymous(token: string, ageConfirmedAt: Date): Promise<void> {
    const record: AnonRecord = { ageConfirmedAt: ageConfirmedAt.toISOString(), createdAt: this.now().toISOString() };
    await this.ephemeral.setWithTtl(
      sessionKey('anonymous', hashSessionToken(token)),
      JSON.stringify(record),
      this.policy.anonymousTtlS * 1000,
    );
  }

  // ------------------------------------------------------------------ caches written after a commit

  async cacheGuest(token: string, record: GuestRecord): Promise<void> {
    const ttlMs = Math.min(new Date(record.expiresAt).getTime() - this.now().getTime(), this.policy.guestTtlS * 1000);
    if (ttlMs <= 0) return;
    await this.ephemeral.setWithTtl(sessionKey('guest', hashSessionToken(token)), JSON.stringify(record), ttlMs);
  }

  async cacheRegistered(token: string, record: RegisteredRecord): Promise<void> {
    const untilExpiry =
      Math.min(new Date(record.idleExpiresAt).getTime(), new Date(record.absoluteExpiresAt).getTime()) -
      this.now().getTime();
    const ttlMs = Math.min(this.policy.cacheTtlS * 1000, untilExpiry);
    if (ttlMs <= 0) return;
    await this.ephemeral.setWithTtl(sessionKey('registered', hashSessionToken(token)), JSON.stringify(record), ttlMs);
  }

  /** Removes a cache or anonymous entry. Best effort by design: callers log, they do not fail the operation. */
  async evict(kind: SessionKind, tokenHash: Buffer): Promise<void> {
    await this.ephemeral.del(sessionKey(kind, tokenHash));
  }

  // ------------------------------------------------------------------ resolution

  /** The session behind a cookie value, or null when it is missing, malformed, expired or revoked. */
  async resolve(cookieValue: string | undefined): Promise<ResolvedSession | null> {
    const parsed = parseSessionToken(cookieValue);
    if (!parsed) return null;
    const tokenHash = hashSessionToken(parsed.token);
    const base = { token: parsed.token, tokenHash, csrfToken: csrfTokenFor(parsed.token) };
    switch (parsed.kind) {
      case 'anonymous':
        return this.resolveAnonymous(base);
      case 'guest':
        return this.resolveGuest(base);
      case 'registered':
        return this.resolveRegistered(base);
    }
  }

  private async resolveAnonymous(
    base: Pick<ResolvedSession, 'token' | 'tokenHash' | 'csrfToken'>,
  ): Promise<ResolvedSession | null> {
    const key = sessionKey('anonymous', base.tokenHash);
    const raw = await this.ephemeral.get(key); // an outage propagates: fail closed
    const record = parse<AnonRecord>(raw);
    if (!record) return null;
    // Sliding idle TTL, refreshed at most once per touch interval to limit writes.
    const remainingMs = await this.ephemeral.pttl(key);
    if (remainingMs > 0 && remainingMs < (this.policy.anonymousTtlS * 1000) / 2 && raw !== null) {
      await this.ephemeral.setWithTtl(key, raw, this.policy.anonymousTtlS * 1000).catch(() => undefined);
    }
    return { ...base, kind: 'anonymous', ageConfirmedAt: new Date(record.ageConfirmedAt) };
  }

  private async resolveGuest(
    base: Pick<ResolvedSession, 'token' | 'tokenHash' | 'csrfToken'>,
  ): Promise<ResolvedSession | null> {
    const key = sessionKey('guest', base.tokenHash);
    let cacheUp = true;
    try {
      const record = parse<GuestRecord>(await this.ephemeral.get(key));
      if (record) {
        if (new Date(record.expiresAt).getTime() > this.now().getTime()) return this.guestView(base, record);
        await this.ephemeral.del(key).catch(() => undefined);
        return null;
      }
    } catch (error) {
      if (!isStoreDown(error)) throw error;
      cacheUp = false;
    }
    const row = (
      await this.durable.query<{
        guest_session_id: string;
        user_id: string;
        username: string;
        age_confirmed_at: Date;
        expires_at: Date;
      }>(
        `SELECT guest_session_id, user_id, username, age_confirmed_at, expires_at
           FROM identity.guest_sessions WHERE token_hash = $1 AND expires_at > now()`,
        [base.tokenHash],
      )
    ).rows[0];
    if (!row) return null;
    const record: GuestRecord = {
      guestSessionId: row.guest_session_id,
      userId: Number(row.user_id),
      username: row.username,
      ageConfirmedAt: row.age_confirmed_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
    };
    if (cacheUp) await this.cacheGuest(base.token, record).catch(() => undefined);
    return this.guestView(base, record);
  }

  private guestView(base: Pick<ResolvedSession, 'token' | 'tokenHash' | 'csrfToken'>, r: GuestRecord): ResolvedSession {
    return {
      ...base,
      kind: 'guest',
      ageConfirmedAt: new Date(r.ageConfirmedAt),
      userId: r.userId,
      guestSessionId: r.guestSessionId,
      guestUsername: r.username,
    };
  }

  private async resolveRegistered(
    base: Pick<ResolvedSession, 'token' | 'tokenHash' | 'csrfToken'>,
  ): Promise<ResolvedSession | null> {
    const key = sessionKey('registered', base.tokenHash);
    let cacheUp = true;
    let record: RegisteredRecord | null = null;
    try {
      record = parse<RegisteredRecord>(await this.ephemeral.get(key));
    } catch (error) {
      if (!isStoreDown(error)) throw error;
      cacheUp = false;
    }
    if (record) {
      const now = this.now().getTime();
      if (new Date(record.idleExpiresAt).getTime() <= now || new Date(record.absoluteExpiresAt).getTime() <= now) {
        await this.ephemeral.del(key).catch(() => undefined);
        return null;
      }
    } else {
      record = await this.loadRegistered(base.tokenHash);
      if (!record) return null;
      if (cacheUp) await this.cacheRegistered(base.token, record).catch(() => undefined);
    }
    // Sliding idle expiry, written to PostgreSQL at most once per touch interval.
    if (this.now().getTime() - new Date(record.touchedAt).getTime() > this.policy.touchIntervalS * 1000) {
      const touched = await this.touch(record.sessionId);
      if (!touched) {
        await this.ephemeral.del(key).catch(() => undefined);
        return null;
      }
      record = { ...record, idleExpiresAt: touched.toISOString(), touchedAt: this.now().toISOString() };
      if (cacheUp) await this.cacheRegistered(base.token, record).catch(() => undefined);
    }
    return {
      ...base,
      kind: 'registered',
      ageConfirmedAt: new Date(record.ageConfirmedAt),
      userId: record.userId,
      sessionId: record.sessionId,
      accountStatus: record.accountStatus,
      purgeAfter: record.purgeAfter ? new Date(record.purgeAfter) : null,
    };
  }

  private async loadRegistered(tokenHash: Buffer): Promise<RegisteredRecord | null> {
    const row = (
      await this.durable.query<{
        session_id: string;
        user_id: string;
        age_confirmed_at: Date;
        idle_expires_at: Date;
        absolute_expires_at: Date;
        last_used_at: Date;
        account_status: 'active' | 'deletion_pending' | 'purged';
        purge_after: Date | null;
      }>(
        `SELECT s.session_id, s.user_id, s.age_confirmed_at, s.idle_expires_at, s.absolute_expires_at,
                s.last_used_at, u.account_status, u.purge_after
           FROM identity.sessions s
           JOIN identity.users u ON u.user_id = s.user_id
          WHERE s.token_hash = $1 AND s.revoked_at IS NULL
            AND s.idle_expires_at > now() AND s.absolute_expires_at > now()`,
        [tokenHash],
      )
    ).rows[0];
    if (!row || row.account_status === 'purged') return null;
    return {
      sessionId: row.session_id,
      userId: Number(row.user_id),
      ageConfirmedAt: row.age_confirmed_at.toISOString(),
      idleExpiresAt: row.idle_expires_at.toISOString(),
      absoluteExpiresAt: row.absolute_expires_at.toISOString(),
      touchedAt: row.last_used_at.toISOString(),
      accountStatus: row.account_status,
      purgeAfter: row.purge_after ? row.purge_after.toISOString() : null,
    };
  }

  /** Slides the idle expiry (never beyond the absolute expiry). Null when the session is no longer valid. */
  private async touch(sessionId: string): Promise<Date | null> {
    const row = (
      await this.durable.query<{ idle_expires_at: Date }>(
        `UPDATE identity.sessions
            SET last_used_at = now(),
                idle_expires_at = LEAST(now() + make_interval(secs => $2), absolute_expires_at)
          WHERE session_id = $1 AND revoked_at IS NULL AND absolute_expires_at > now()
          RETURNING idle_expires_at`,
        [sessionId, this.policy.registeredIdleTtlS],
      )
    ).rows[0];
    return row?.idle_expires_at ?? null;
  }
}

export type { AnonRecord, GuestRecord, RegisteredRecord };
