/**
 * Identity & Access service (Phase 3; authentication.md; identity-and-aril-id.md).
 *
 * Operations: ConfirmAge, GetSession (resolve), CreateGuestIdentity, Register, Login, Logout.
 * Rules enforced here, not in the HTTP layer:
 *  - no operation but ConfirmAge works without a session that carries the age flag (AD-19);
 *  - every privilege change (guest creation, registration, login, logout) issues a NEW token
 *    and retires the old one (session fixation);
 *  - ARIL IDs are allocated inside the identity transaction and never returned (AD-04);
 *  - allocation refuses past ARIL99999999 (OD-01);
 *  - a guest who registers keeps the same identity and ARIL ID (DBD-55);
 *  - e-mail is stored unverified and is never used to authorize anything (AD-25).
 * Errors carry codes only; no password, token, e-mail address or ARIL ID is logged or returned.
 */
import type { DurableStore, Queryable } from '../../infra/durable/durable-store.js';
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import { ConstraintViolationError, StoreQueryError } from '../../infra/errors.js';
import { writeOutboxEvent } from '../../infra/outbox/outbox-writer.js';
import type { Logger } from '../../observability/logger.js';
import type { Metrics } from '../../observability/metrics.js';
import { encodeAril } from './aril.js';
import { normalizeEmail, validateEmail } from './email.js';
import { ArilRangeExhaustedError, IdentityError } from './errors.js';
import { beginDeletion, completePurge, endDeletion, findPurgeDue, revokeAllSessions } from './account-state.js';
import {
  retireGuest,
  sweepEndedSessions,
  sweepExpiredGuests,
  type GuestRetiredHook,
  type SweepResult,
} from './guests.js';
import { checkPassword, withinPasswordLimit } from './password-policy.js';
import type { PasswordHasher } from './passwords.js';
import type { IdentityPolicy } from './policy.js';
import { SessionStore, type ResolvedSession } from './session-store.js';
import { createThrottle, type SourceId, type Throttle } from './throttle.js';
import { csrfTokenFor, generateSessionToken, hashSessionToken, type KeyedHash } from './tokens.js';
import { validateUsername } from './username.js';

export interface IdentityDeps {
  readonly durable: DurableStore;
  readonly ephemeral: EphemeralStore;
  readonly policy: IdentityPolicy;
  readonly hasher: PasswordHasher;
  readonly keyedHash: KeyedHash;
  readonly logger: Pick<Logger, 'warn' | 'error' | 'info'>;
  readonly metrics?: Pick<Metrics, 'authOperations' | 'arilAllocations'>;
  /**
   * Safety Policy (a higher layer) answers whether a user may log in. `restricted` refuses the
   * login after the password was verified (so it reveals nothing to someone who lacks the password).
   * A failure of the gate FAILS CLOSED: the login is refused as unavailable.
   */
  readonly loginGate?: (userId: number) => Promise<'allowed' | 'restricted'>;
  /** Runs in the transaction that retires a guest identity (Social Graph deletes blocks against it). */
  readonly onGuestRetired?: GuestRetiredHook;
  /** Post-commit hint that outbox events are waiting (a hint only; dispatchers poll). */
  readonly wakeOutbox?: () => Promise<void>;
  readonly now?: () => Date;
}

/** A session that was just issued: the HTTP layer sets the cookie from it. */
export interface Issued {
  readonly session: ResolvedSession;
  readonly cookieMaxAgeS: number;
  /** The identity changed (guest creation excluded): the client clears Recent Users (AD-15). */
  readonly accountSwitched: boolean;
}

export type ConfirmAgeResult =
  | { readonly outcome: 'denied' }
  | { readonly outcome: 'confirmed'; readonly issued: Issued | null; readonly existing: ResolvedSession | null };

export interface RegistrationHookContext {
  readonly userId: number;
  readonly username: string;
  readonly usernameKey: string;
}
/**
 * Runs inside the registration transaction, after the identity exists and is registered.
 * Profile & Preferences (a higher layer) supplies it, so it creates the profile row and its
 * unique username without this module naming that module's table (AD-02).
 */
export type RegistrationHook = (tx: Queryable, context: RegistrationHookContext) => Promise<void>;

export interface RegisterInput {
  readonly username: string;
  readonly email: string;
  readonly password: string;
  readonly confirmPassword: string;
}

/** Effects of other modules that must commit atomically with an account transition (Phase 4). */
export interface AccountTransitionHooks {
  /** deletion requested: everything that must be hidden, cancelled or ended with the request. */
  readonly onDeletionRequested?: (tx: Queryable, userId: number) => Promise<void>;
  readonly onRestored?: (tx: Queryable, userId: number) => Promise<void>;
  /** The purge: each module deletes its own personal data of the user. */
  readonly onPurged?: (tx: Queryable, userId: number) => Promise<void>;
}

const NIL_SESSION_ID = '00000000-0000-4000-8000-000000000000';

const isCeilingTrigger = (e: unknown): boolean =>
  e instanceof ConstraintViolationError && e.kind === 'trigger' && e.constraint === 'trg_users_within_ceiling';
const isSequenceExhausted = (e: unknown): boolean => e instanceof StoreQueryError && e.code === '2200H';

export function createIdentityService(deps: IdentityDeps) {
  const { durable, ephemeral, policy, hasher, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const sessions = new SessionStore(durable, ephemeral, policy, now);
  const throttle: Throttle = createThrottle(ephemeral, deps.keyedHash, policy.throttle);
  const count = (operation: string, outcome: string): void => {
    deps.metrics?.authOperations.inc({ operation, outcome });
  };

  /** Never lets a cache or wake-up failure turn a committed change into an error. */
  const afterCommit = async (what: string, fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn();
    } catch {
      logger.warn({ what }, 'post-commit step failed; durable state is correct');
    }
  };
  const wake = (): Promise<void> => afterCommit('wake outbox', () => deps.wakeOutbox?.() ?? Promise.resolve());

  const allocationProblem = (error: unknown): IdentityError | null => {
    if (isCeilingTrigger(error)) {
      // Allocation is capped by the external ledger (DBD-62); the worker extends it shortly.
      logger.warn('ARIL allocation ceiling reached; retryable');
      return new IdentityError('unavailable', 'allocation ceiling', { retryAfterS: 5 });
    }
    if (isSequenceExhausted(error) || error instanceof ArilRangeExhaustedError) {
      logger.error('ARIL numeric range exhausted: allocation refused (OD-01)');
      return new IdentityError('unavailable', 'allocation exhausted');
    }
    return null;
  };

  /** Allocates the next counter value and inserts the identity row (same transaction as the caller). */
  async function allocateIdentity(tx: Queryable, kind: 'guest' | 'registered'): Promise<number> {
    const next = await tx.query<{ n: string }>("SELECT nextval('identity.aril_counter')::text AS n");
    const n = Number(next.rows[0]?.n);
    const arilId = encodeAril(n); // refuses past the numeric range (OD-01)
    await tx.query(
      kind === 'guest'
        ? `INSERT INTO identity.users (user_id, aril_id, identity_kind) VALUES ($1, $2, 'guest')`
        : `INSERT INTO identity.users (user_id, aril_id, identity_kind, registered_at) VALUES ($1, $2, 'registered', now())`,
      [n, arilId],
    );
    deps.metrics?.arilAllocations.inc({ kind });
    return n;
  }

  async function insertRegisteredSession(tx: Queryable, userId: number, ageConfirmedAt: Date, token: string) {
    const row = (
      await tx.query<{ session_id: string; idle_expires_at: Date; absolute_expires_at: Date }>(
        `INSERT INTO identity.sessions (user_id, token_hash, age_confirmed_at, idle_expires_at, absolute_expires_at)
         VALUES ($1, $2, $3, now() + make_interval(secs => $4), now() + make_interval(secs => $5))
         RETURNING session_id, idle_expires_at, absolute_expires_at`,
        [userId, hashSessionToken(token), ageConfirmedAt, policy.registeredIdleTtlS, policy.registeredAbsoluteTtlS],
      )
    ).rows[0];
    if (!row) throw new StoreQueryError('session insert returned no row', 'postgresql');
    return row;
  }

  async function revokeRegistered(tx: Queryable, sessionId: string, reason: 'logout'): Promise<boolean> {
    const row = (
      await tx.query<{ user_id: string }>(
        `UPDATE identity.sessions SET revoked_at = now(), revoke_reason = $2
          WHERE session_id = $1 AND revoked_at IS NULL RETURNING user_id`,
        [sessionId, reason],
      )
    ).rows[0];
    if (!row) return false;
    await writeOutboxEvent(tx, {
      aggregateType: 'user',
      aggregateId: row.user_id,
      eventType: 'session.revoked',
      payload: { user_id: row.user_id, session_kind: 'registered', session_id: sessionId, reason },
    });
    return true;
  }

  /** Caches a freshly committed registered session and evicts the token it replaces. */
  async function finishRegistered(
    token: string,
    userId: number,
    ageConfirmedAt: Date,
    row: { session_id: string; idle_expires_at: Date; absolute_expires_at: Date },
    accountStatus: 'active' | 'deletion_pending',
    purgeAfter: Date | null,
    previous: ResolvedSession | null,
  ): Promise<Issued> {
    const record = {
      sessionId: row.session_id,
      userId,
      ageConfirmedAt: ageConfirmedAt.toISOString(),
      idleExpiresAt: row.idle_expires_at.toISOString(),
      absoluteExpiresAt: row.absolute_expires_at.toISOString(),
      touchedAt: now().toISOString(),
      accountStatus,
      purgeAfter: purgeAfter ? purgeAfter.toISOString() : null,
    };
    await afterCommit('cache registered session', () => sessions.cacheRegistered(token, record));
    if (previous) await afterCommit('evict previous session', () => sessions.evict(previous.kind, previous.tokenHash));
    await wake();
    return {
      session: {
        kind: 'registered',
        token,
        tokenHash: hashSessionToken(token),
        csrfToken: csrfTokenFor(token),
        ageConfirmedAt,
        userId,
        sessionId: row.session_id,
        accountStatus,
        purgeAfter,
      },
      cookieMaxAgeS: Math.max(1, Math.floor((row.absolute_expires_at.getTime() - now().getTime()) / 1000)),
      accountSwitched: true,
    };
  }

  const anonymousIssued = (token: string, ageConfirmedAt: Date, accountSwitched: boolean): Issued => ({
    session: {
      kind: 'anonymous',
      token,
      tokenHash: hashSessionToken(token),
      csrfToken: csrfTokenFor(token),
      ageConfirmedAt,
    },
    cookieMaxAgeS: policy.anonymousTtlS,
    accountSwitched,
  });

  /**
   * Proves the CURRENT password of the signed-in registered account (AD-25: the password is the
   * only proof; the unverified e-mail never is). Shares the login backoff, so the deletion and
   * restoration forms cannot be used to guess passwords. Throws `invalid_credentials`.
   */
  async function reauthenticate(session: ResolvedSession, password: string, source: SourceId): Promise<void> {
    if (session.kind !== 'registered' || session.userId === undefined) throw new IdentityError('registered_only');
    const row = (
      await durable.query<{ email_normalized: string; password_hash: string }>(
        'SELECT email_normalized, password_hash FROM identity.credentials WHERE user_id = $1',
        [session.userId],
      )
    ).rows[0];
    if (!row) throw new IdentityError('registered_only');
    await throttle.assertLoginAllowed(row.email_normalized, source);
    const lengthOk = typeof password === 'string' && password !== '' && withinPasswordLimit(password);
    const valid = lengthOk && (await hasher.verify(row.password_hash, password));
    if (!valid) {
      await throttle.recordLoginFailure(row.email_normalized, source);
      count('reauthenticate', 'failed');
      throw new IdentityError('invalid_credentials');
    }
    await throttle.recordLoginSuccess(row.email_normalized);
    count('reauthenticate', 'succeeded');
  }

  return {
    sessions,
    throttle,

    /** The session behind a cookie, or null. Fails closed (throws) if an anonymous session cannot be checked. */
    resolve: (cookieValue: string | undefined) => sessions.resolve(cookieValue),

    // ------------------------------------------------------------------ ConfirmAge

    /**
     * ConfirmAge (task 3.1; AD-19). A SELF-DECLARATION, never verification. An under-18
     * declaration creates no session. `retryBlocked` is the browser-scoped deterrent cookie
     * (DBD-71): no IP address or fingerprint is involved.
     */
    async confirmAge(input: {
      readonly adult: boolean;
      readonly retryBlocked: boolean;
      readonly existing: ResolvedSession | null;
      readonly source: SourceId;
    }): Promise<ConfirmAgeResult> {
      await throttle.limit('age', input.source, policy.throttle.agePerSource10Min, 600);
      if (!input.adult) {
        count('confirm_age', 'denied');
        return { outcome: 'denied' };
      }
      if (input.retryBlocked) {
        count('confirm_age', 'blocked');
        throw new IdentityError('age_blocked');
      }
      if (input.existing) return { outcome: 'confirmed', issued: null, existing: input.existing };
      const token = generateSessionToken('anonymous');
      const confirmedAt = now();
      await sessions.createAnonymous(token, confirmedAt);
      count('confirm_age', 'confirmed');
      return { outcome: 'confirmed', existing: null, issued: anonymousIssued(token, confirmedAt, false) };
    },

    // ------------------------------------------------------------------ CreateGuestIdentity

    /** Task 3.5. The username is validated like a registered one, but is neither unique nor reserved (DBD-69). */
    async createGuest(session: ResolvedSession, rawUsername: string, source: SourceId): Promise<Issued> {
      if (session.kind !== 'anonymous') throw new IdentityError('conflict', 'session already has an identity');
      const username = validateUsername(rawUsername);
      if (!username.ok) throw new IdentityError('invalid', 'username', { fields: { username: username.problem } });
      await throttle.limit('guest', source, policy.throttle.guestPerSourceHour, 3600);

      const token = generateSessionToken('guest');
      try {
        const created = await durable.transaction(async (tx) => {
          const userId = await allocateIdentity(tx, 'guest');
          const row = (
            await tx.query<{ guest_session_id: string; expires_at: Date }>(
              `INSERT INTO identity.guest_sessions (user_id, token_hash, username, age_confirmed_at, expires_at)
               VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))
               RETURNING guest_session_id, expires_at`,
              [userId, hashSessionToken(token), username.display, session.ageConfirmedAt, policy.guestTtlS],
            )
          ).rows[0];
          if (!row) throw new StoreQueryError('guest session insert returned no row', 'postgresql');
          await writeOutboxEvent(tx, {
            aggregateType: 'user',
            aggregateId: String(userId),
            eventType: 'identity.created',
            payload: { user_id: String(userId), identity_kind: 'guest' },
          });
          return { userId, ...row };
        });
        await afterCommit('cache guest session', () =>
          sessions.cacheGuest(token, {
            guestSessionId: created.guest_session_id,
            userId: created.userId,
            username: username.display,
            ageConfirmedAt: session.ageConfirmedAt.toISOString(),
            expiresAt: created.expires_at.toISOString(),
          }),
        );
        await afterCommit('evict anonymous session', () => sessions.evict('anonymous', session.tokenHash));
        await wake();
        count('create_guest', 'created');
        return {
          session: {
            kind: 'guest',
            token,
            tokenHash: hashSessionToken(token),
            csrfToken: csrfTokenFor(token),
            ageConfirmedAt: session.ageConfirmedAt,
            userId: created.userId,
            guestSessionId: created.guest_session_id,
            guestUsername: username.display,
          },
          cookieMaxAgeS: Math.max(1, Math.floor((created.expires_at.getTime() - now().getTime()) / 1000)),
          accountSwitched: false,
        };
      } catch (error) {
        count('create_guest', 'failed');
        throw allocationProblem(error) ?? error;
      }
    },

    // ------------------------------------------------------------------ Register

    /**
     * Task 3.6. A guest is PROMOTED (same identity row, same ARIL ID, DBD-55); an anonymous
     * session gets a new identity. One transaction: any failure (a taken username or e-mail)
     * rolls everything back and the user is still what they were.
     */
    async register(
      session: ResolvedSession,
      input: RegisterInput,
      source: SourceId,
      hook: RegistrationHook,
    ): Promise<Issued> {
      if (session.kind === 'registered') throw new IdentityError('conflict', 'already registered');

      const fields: Record<string, string> = {};
      const username = validateUsername(input.username);
      if (!username.ok) fields.username = username.problem;
      const email = validateEmail(input.email);
      if (!email.ok) fields.email = email.problem;
      const strength = checkPassword(input.password);
      if (!strength.ok) fields.password = strength.problem;
      if (input.confirmPassword === '') fields.confirmPassword = 'required';
      else if (input.confirmPassword !== input.password) fields.confirmPassword = 'mismatch';
      if (!username.ok || !email.ok || !strength.ok || fields.confirmPassword !== undefined) {
        count('register', 'invalid');
        throw new IdentityError('invalid', 'registration fields', { fields });
      }

      await throttle.limit('register', source, policy.throttle.registerPerSourceHour, 3600);
      const passwordHash = await hasher.hash(input.password); // outside the transaction: CPU and memory heavy

      const token = generateSessionToken('registered');
      try {
        const done = await durable.transaction(async (tx) => {
          let userId: number;
          if (session.kind === 'guest' && session.userId !== undefined) {
            userId = session.userId;
            // Promotion (data-lifecycle.md §6.2): lock the identity, end the guest session, change the SAME row.
            const locked = await tx.query(
              `SELECT 1 FROM identity.users
                WHERE user_id = $1 AND identity_kind = 'guest' AND account_status = 'active' FOR UPDATE`,
              [userId],
            );
            const ended = await tx.query(
              `DELETE FROM identity.guest_sessions WHERE user_id = $1 AND token_hash = $2 AND expires_at > now()`,
              [userId, session.tokenHash],
            );
            if (locked.rowCount === 0 || ended.rowCount === 0) {
              throw new IdentityError('age_required', 'guest session ended');
            }
            await tx.query(
              `UPDATE identity.users
                  SET identity_kind = 'registered', registered_at = now(), status_changed_at = now(), row_version = row_version + 1
                WHERE user_id = $1 AND identity_kind = 'guest' AND account_status = 'active'`,
              [userId],
            );
            await writeOutboxEvent(tx, {
              aggregateType: 'user',
              aggregateId: String(userId),
              eventType: 'session.revoked',
              payload: {
                user_id: String(userId),
                session_kind: 'guest',
                session_id: session.guestSessionId ?? NIL_SESSION_ID,
                reason: 'rotated',
              },
            });
          } else {
            userId = await allocateIdentity(tx, 'registered');
          }
          await tx.query(
            `INSERT INTO identity.credentials (user_id, email_address, email_normalized, password_hash)
             VALUES ($1, $2, $3, $4)`,
            [userId, email.address, email.normalized, passwordHash],
          );
          await hook(tx, { userId, username: username.display, usernameKey: username.key });
          const row = await insertRegisteredSession(tx, userId, session.ageConfirmedAt, token);
          await writeOutboxEvent(tx, {
            aggregateType: 'user',
            aggregateId: String(userId),
            eventType: session.kind === 'guest' ? 'identity.promoted' : 'identity.created',
            payload:
              session.kind === 'guest'
                ? { user_id: String(userId) }
                : { user_id: String(userId), identity_kind: 'registered' },
          });
          return { userId, row };
        });
        count('register', session.kind === 'guest' ? 'promoted' : 'created');
        return await finishRegistered(token, done.userId, session.ageConfirmedAt, done.row, 'active', null, session);
      } catch (error) {
        if (error instanceof ConstraintViolationError && error.kind === 'unique') {
          if (error.constraint === 'uq_credentials_email_normalized') {
            count('register', 'email_unavailable');
            throw new IdentityError('email_unavailable', 'email unavailable', { fields: { email: 'unavailable' } });
          }
          if (error.constraint === 'uq_user_profiles_username_normalized') {
            count('register', 'username_taken');
            throw new IdentityError('username_taken', 'username taken', { fields: { username: 'taken' } });
          }
        }
        if (!(error instanceof IdentityError)) count('register', 'failed');
        throw allocationProblem(error) ?? error;
      }
    },

    // ------------------------------------------------------------------ Login

    /**
     * Task 3.6. Unknown e-mail and wrong password are indistinguishable (same error, same work).
     * Progressive backoff applies per account and per source (DBD-70). The session token rotates.
     */
    async login(
      session: ResolvedSession,
      input: { readonly email: string; readonly password: string },
      source: SourceId,
    ): Promise<Issued> {
      const email = typeof input.email === 'string' ? input.email : '';
      const password = typeof input.password === 'string' ? input.password : '';
      const normalized = normalizeEmail(email);
      await throttle.assertLoginAllowed(normalized, source);

      const syntaxOk = validateEmail(email).ok;
      const lengthOk = password !== '' && withinPasswordLimit(password);
      const account =
        syntaxOk && lengthOk
          ? (
              await durable.query<{
                user_id: string;
                password_hash: string;
                account_status: 'active' | 'deletion_pending' | 'purged';
                purge_after: Date | null;
              }>(
                `SELECT c.user_id, c.password_hash, u.account_status, u.purge_after
                   FROM identity.credentials c JOIN identity.users u ON u.user_id = c.user_id
                  WHERE c.email_normalized = $1`,
                [normalized],
              )
            ).rows[0]
          : undefined;

      let valid = false;
      if (account && account.account_status !== 'purged') {
        valid = await hasher.verify(account.password_hash, password);
      } else if (lengthOk) {
        await hasher.verifyUnknown(password); // the same work as a real check
      }
      if (!valid || !account) {
        await throttle.recordLoginFailure(normalized, source);
        count('login', 'failed');
        throw new IdentityError('invalid_credentials');
      }
      await throttle.recordLoginSuccess(normalized);

      const userId = Number(account.user_id);
      if (deps.loginGate) {
        let verdict: 'allowed' | 'restricted';
        try {
          verdict = await deps.loginGate(userId);
        } catch {
          count('login', 'gate_unavailable');
          throw new IdentityError('unavailable', 'sanction check unavailable', { retryAfterS: 2 }); // fail closed
        }
        if (verdict === 'restricted') {
          count('login', 'restricted');
          throw new IdentityError('account_restricted');
        }
      }
      const token = generateSessionToken('registered');
      const row = await durable.transaction(async (tx) => {
        if (session.kind === 'guest' && session.userId !== undefined) {
          await retireGuest(tx, session.userId, 'replaced_by_login', deps.onGuestRetired);
        }
        const created = await insertRegisteredSession(tx, userId, session.ageConfirmedAt, token);
        if (session.kind === 'registered' && session.sessionId) await revokeRegistered(tx, session.sessionId, 'logout');
        return created;
      });
      count('login', 'succeeded');
      const status = account.account_status === 'deletion_pending' ? 'deletion_pending' : 'active';
      return finishRegistered(token, userId, session.ageConfirmedAt, row, status, account.purge_after, session);
    },

    // ------------------------------------------------------------------ Logout

    /**
     * Task 3.2. Revokes a registered session, retires a guest identity, and returns the browser to
     * an anonymous session that keeps the age flag. `issued` is null when there is nothing to
     * issue, or if the anonymous session could not be created (the caller then clears the
     * cookie and the age gate repeats).
     */
    async logout(
      session: ResolvedSession,
    ): Promise<{ readonly issued: Issued | null; readonly accountSwitched: boolean }> {
      if (session.kind === 'anonymous') return { issued: null, accountSwitched: false };
      await durable.transaction(async (tx) => {
        if (session.kind === 'registered' && session.sessionId) await revokeRegistered(tx, session.sessionId, 'logout');
        if (session.kind === 'guest' && session.userId !== undefined)
          await retireGuest(tx, session.userId, 'logout', deps.onGuestRetired);
      });
      await afterCommit('evict session', () => sessions.evict(session.kind, session.tokenHash));
      await wake();
      count('logout', 'succeeded');
      const token = generateSessionToken('anonymous');
      try {
        await sessions.createAnonymous(token, session.ageConfirmedAt);
      } catch {
        logger.warn('could not create the anonymous session after logout');
        return { issued: null, accountSwitched: true };
      }
      return { issued: anonymousIssued(token, session.ageConfirmedAt, true), accountSwitched: true };
    },

    // ------------------------------------------------------------------ Re-authentication (Phase 4)

    reauthenticate,

    // ------------------------------------------------------------------ Account deletion (Phase 4, task 4.6)

    /**
     * RequestAccountDeletion. Needs the current password. ONE transaction: the account becomes
     * `deletion_pending` (purge_after = now + 30 days), EVERY session of the account is revoked,
     * the other modules' effects run (hooks), and `account.deletion_requested` is written. The caller
     * is returned to an anonymous session (the age flag is kept); a pending account can only log in to restore.
     */
    async requestDeletion(
      session: ResolvedSession,
      password: string,
      source: SourceId,
      hooks: AccountTransitionHooks = {},
    ): Promise<{ readonly issued: Issued | null; readonly purgeAfter: Date }> {
      if (session.kind !== 'registered' || session.userId === undefined) throw new IdentityError('registered_only');
      if (session.accountStatus === 'deletion_pending') throw new IdentityError('deletion_pending');
      await reauthenticate(session, password, source);
      const userId = session.userId;
      const done = await durable.transaction(async (tx) => {
        const begun = await beginDeletion(tx, userId);
        if (!begun) throw new IdentityError('conflict', 'account is not active');
        const revoked = await revokeAllSessions(tx, userId, 'deletion_requested');
        if (hooks.onDeletionRequested) await hooks.onDeletionRequested(tx, userId);
        await writeOutboxEvent(tx, {
          aggregateType: 'user',
          aggregateId: String(userId),
          eventType: 'account.deletion_requested',
          payload: { user_id: String(userId), purge_after: begun.purgeAfter.toISOString() },
        });
        return { purgeAfter: begun.purgeAfter, revoked };
      });
      for (const r of done.revoked)
        await afterCommit('evict revoked session', () => sessions.evict('registered', r.tokenHash));
      await afterCommit('evict current session', () => sessions.evict('registered', session.tokenHash));
      await wake();
      count('request_deletion', 'succeeded');
      const token = generateSessionToken('anonymous');
      try {
        await sessions.createAnonymous(token, session.ageConfirmedAt);
      } catch {
        logger.warn('could not create the anonymous session after the deletion request');
        return { issued: null, purgeAfter: done.purgeAfter };
      }
      return { issued: anonymousIssued(token, session.ageConfirmedAt, true), purgeAfter: done.purgeAfter };
    },

    /**
     * RestoreAccount: only a session of a PENDING account (obtained by logging in with the current
     * password) and the current password again. The conditional update succeeds strictly before
     * `purge_after`; the purge job wins from that instant on. A NEW session replaces the old
     * one, so the cached "pending" record can never outlive the restoration.
     */
    async restoreAccount(
      session: ResolvedSession,
      password: string,
      source: SourceId,
      hooks: AccountTransitionHooks = {},
    ): Promise<Issued> {
      if (session.kind !== 'registered' || session.userId === undefined || session.sessionId === undefined) {
        throw new IdentityError('registered_only');
      }
      if (session.accountStatus !== 'deletion_pending') throw new IdentityError('conflict', 'nothing to restore');
      await reauthenticate(session, password, source);
      const userId = session.userId;
      const token = generateSessionToken('registered');
      const row = await durable.transaction(async (tx) => {
        if (!(await endDeletion(tx, userId))) throw new IdentityError('conflict', 'restoration window ended');
        if (hooks.onRestored) await hooks.onRestored(tx, userId);
        const created = await insertRegisteredSession(tx, userId, session.ageConfirmedAt, token);
        await revokeRegistered(tx, session.sessionId as string, 'logout');
        await writeOutboxEvent(tx, {
          aggregateType: 'user',
          aggregateId: String(userId),
          eventType: 'account.restored',
          payload: { user_id: String(userId) },
        });
        return created;
      });
      count('restore_account', 'succeeded');
      return finishRegistered(token, userId, session.ageConfirmedAt, row, 'active', null, session);
    },

    /**
     * The purge job's unit of work (task 4.6): one account, one transaction, resumable and idempotent.
     * A crash or a hook failure rolls back that account only; the next sweep repeats it. Returns
     * the ids purged in this call.
     */
    async purgeDueAccounts(limit: number, hooks: AccountTransitionHooks = {}): Promise<readonly number[]> {
      const due = await findPurgeDue(durable, limit);
      const purged: number[] = [];
      for (const userId of due) {
        const done = await durable.transaction(async (tx) => {
          const result = await completePurge(tx, userId);
          if (!result) return null; // restored, or not yet due: nothing to do
          if (hooks.onPurged) await hooks.onPurged(tx, userId);
          await writeOutboxEvent(tx, {
            aggregateType: 'user',
            aggregateId: String(userId),
            eventType: 'account.purged',
            payload: { user_id: String(userId) },
          });
          return result;
        });
        if (!done) continue;
        purged.push(userId);
        for (const hash of done.tokenHashes)
          await afterCommit('evict purged session', () => sessions.evict('registered', hash));
      }
      if (purged.length > 0) {
        count('purge_account', 'succeeded');
        await wake();
      }
      return purged;
    },

    // ------------------------------------------------------------------ Background sweeps (Workers)

    async sweepGuests(limit = 100): Promise<SweepResult> {
      const result = await sweepExpiredGuests(durable, limit, deps.onGuestRetired);
      for (const hash of result.tokenHashes)
        await afterCommit('evict guest cache', () => sessions.evict('guest', hash));
      if (result.retired > 0) await wake();
      return result;
    },
    sweepSessions: () => sweepEndedSessions(durable, policy.sessionRetentionS),
  };
}

export type IdentityService = ReturnType<typeof createIdentityService>;
