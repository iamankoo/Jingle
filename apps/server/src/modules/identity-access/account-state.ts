/**
 * Account state transitions of identity.users (Phase 4; data-lifecycle.md §6.3; AD-21).
 *
 *   active --(deletion requested)--> deletion_pending --(restored, before purge_after)--> active
 *                                    deletion_pending --(purge_after reached)----------> purged
 *
 * Every transition is ONE conditional UPDATE on the identity row, so concurrent requests are
 * decided by the row lock and the complementary time conditions (restoration needs
 * `now() < purge_after`, the purge needs `purge_after <= now()`): they can never both succeed.
 * Time is always the database clock. The functions run inside the caller's transaction; the
 * caller writes the outbox events and runs the other modules' hooks in the same transaction.
 * The trigger trg_users_transitions (migration 0004) is not changed by Phase 4: it already
 * allows these three moves and refuses leaving `purged` or `expired`.
 */
import type { Queryable } from '../../infra/durable/durable-store.js';
import { writeOutboxEvent } from '../../infra/outbox/outbox-writer.js';

/** Length of the recovery period. An owner-approved product rule (requirement 3.12, AD-21), not a tunable. */
export const RECOVERY_PERIOD_DAYS = 30;

export interface RevokedSession {
  readonly sessionId: string;
  readonly tokenHash: Buffer;
}

/** Revokes every live registered session of a user and records one `session.revoked` event for each. */
export async function revokeAllSessions(
  tx: Queryable,
  userId: number,
  reason: 'deletion_requested' | 'sanction' | 'admin',
): Promise<readonly RevokedSession[]> {
  const rows = (
    await tx.query<{ session_id: string; token_hash: Buffer }>(
      `UPDATE identity.sessions SET revoked_at = now(), revoke_reason = $2
        WHERE user_id = $1 AND revoked_at IS NULL RETURNING session_id, token_hash`,
      [userId, reason],
    )
  ).rows;
  for (const row of rows) {
    await writeOutboxEvent(tx, {
      aggregateType: 'user',
      aggregateId: String(userId),
      eventType: 'session.revoked',
      payload: { user_id: String(userId), session_kind: 'registered', session_id: row.session_id, reason },
    });
  }
  return rows.map((r) => ({ sessionId: r.session_id, tokenHash: r.token_hash }));
}

/** active -> deletion_pending. Null when the account is not an active registered account. */
export async function beginDeletion(tx: Queryable, userId: number): Promise<{ readonly purgeAfter: Date } | null> {
  const row = (
    await tx.query<{ purge_after: Date }>(
      `UPDATE identity.users
          SET account_status = 'deletion_pending', deletion_requested_at = now(),
              purge_after = now() + make_interval(days => $2),
              status_changed_at = now(), row_version = row_version + 1
        WHERE user_id = $1 AND identity_kind = 'registered' AND account_status = 'active'
        RETURNING purge_after`,
      [userId, RECOVERY_PERIOD_DAYS],
    )
  ).rows[0];
  return row ? { purgeAfter: row.purge_after } : null;
}

/** deletion_pending -> active, only strictly before `purge_after`. False otherwise. */
export async function endDeletion(tx: Queryable, userId: number): Promise<boolean> {
  const result = await tx.query(
    `UPDATE identity.users
        SET account_status = 'active', deletion_requested_at = NULL, purge_after = NULL,
            status_changed_at = now(), row_version = row_version + 1
      WHERE user_id = $1 AND identity_kind = 'registered'
        AND account_status = 'deletion_pending' AND now() < purge_after`,
    [userId],
  );
  return (result.rowCount ?? 0) === 1;
}

/**
 * deletion_pending -> purged, only at or after `purge_after`; then deletes the credentials and the
 * session rows (the e-mail address becomes free here, OD-19). The identity row stays forever as
 * the tombstone: no personal data, only the retired ARIL ID (AD-21). Returns the token hashes of
 * the deleted sessions so the caller can drop their cache entries; null when the conditions do not hold.
 */
export async function completePurge(
  tx: Queryable,
  userId: number,
): Promise<{ readonly tokenHashes: readonly Buffer[] } | null> {
  const moved = await tx.query(
    `UPDATE identity.users
        SET account_status = 'purged', retired_at = now(), deletion_requested_at = NULL, purge_after = NULL,
            status_changed_at = now(), row_version = row_version + 1
      WHERE user_id = $1 AND identity_kind = 'registered'
        AND account_status = 'deletion_pending' AND purge_after <= now()`,
    [userId],
  );
  if ((moved.rowCount ?? 0) !== 1) return null;
  await tx.query('DELETE FROM identity.credentials WHERE user_id = $1', [userId]);
  const sessions = await tx.query<{ token_hash: Buffer }>(
    'DELETE FROM identity.sessions WHERE user_id = $1 RETURNING token_hash',
    [userId],
  );
  return { tokenHashes: sessions.rows.map((r) => r.token_hash) };
}

/** Accounts whose recovery period has ended, oldest first. */
export async function findPurgeDue(db: Queryable, limit: number): Promise<readonly number[]> {
  const rows = (
    await db.query<{ user_id: string }>(
      `SELECT user_id FROM identity.users
        WHERE account_status = 'deletion_pending' AND purge_after <= now()
        ORDER BY purge_after LIMIT $1`,
      [limit],
    )
  ).rows;
  return rows.map((r) => Number(r.user_id));
}

/** Identity facts other modules need without naming identity.users (AD-02). */
export interface IdentityFacts {
  readonly userId: number;
  readonly kind: 'guest' | 'registered';
  readonly status: 'active' | 'expired' | 'deletion_pending' | 'purged';
}

export async function identityFacts(db: Queryable, userIds: readonly number[]): Promise<Map<number, IdentityFacts>> {
  const out = new Map<number, IdentityFacts>();
  if (userIds.length === 0) return out;
  const rows = (
    await db.query<{ user_id: string; identity_kind: IdentityFacts['kind']; account_status: IdentityFacts['status'] }>(
      'SELECT user_id, identity_kind, account_status FROM identity.users WHERE user_id = ANY($1::bigint[])',
      [userIds],
    )
  ).rows;
  for (const r of rows) {
    out.set(Number(r.user_id), { userId: Number(r.user_id), kind: r.identity_kind, status: r.account_status });
  }
  return out;
}

/** Usernames of ACTIVE guest identities (their sessions hold the name), for lists that show a blocked guest. */
export async function guestUsernames(db: Queryable, userIds: readonly number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (userIds.length === 0) return out;
  const rows = (
    await db.query<{ user_id: string; username: string }>(
      'SELECT user_id, username FROM identity.guest_sessions WHERE user_id = ANY($1::bigint[]) AND expires_at > now()',
      [userIds],
    )
  ).rows;
  for (const r of rows) out.set(Number(r.user_id), r.username);
  return out;
}

/** What permitted staff may see of an identity (admin-dashboard.md §3.1). Never a password hash or a token. */
export interface StaffIdentity {
  readonly userId: number;
  readonly arilId: string;
  readonly kind: IdentityFacts['kind'];
  readonly status: IdentityFacts['status'];
  readonly createdAt: Date;
  readonly purgeAfter: Date | null;
  /** Unverified (AD-25): it proves nothing about who owns the account. Null for guests and purged accounts. */
  readonly email: string | null;
  readonly guestUsername: string | null;
}

export async function staffIdentities(db: Queryable, userIds: readonly number[]): Promise<Map<number, StaffIdentity>> {
  const out = new Map<number, StaffIdentity>();
  if (userIds.length === 0) return out;
  const rows = (
    await db.query<{
      user_id: string;
      aril_id: string;
      identity_kind: IdentityFacts['kind'];
      account_status: IdentityFacts['status'];
      created_at: Date;
      purge_after: Date | null;
      email_address: string | null;
      guest_username: string | null;
    }>(
      `SELECT u.user_id, u.aril_id, u.identity_kind, u.account_status, u.created_at, u.purge_after,
              c.email_address, g.username AS guest_username
         FROM identity.users u
         LEFT JOIN identity.credentials c ON c.user_id = u.user_id
         LEFT JOIN identity.guest_sessions g ON g.user_id = u.user_id
        WHERE u.user_id = ANY($1::bigint[])`,
      [userIds],
    )
  ).rows;
  for (const r of rows) {
    out.set(Number(r.user_id), {
      userId: Number(r.user_id),
      arilId: r.aril_id,
      kind: r.identity_kind,
      status: r.account_status,
      createdAt: r.created_at,
      purgeAfter: r.purge_after,
      email: r.email_address,
      guestUsername: r.guest_username,
    });
  }
  return out;
}

/** Exact match by ARIL ID, e-mail address or active guest name. Staff search only; nothing is matched partially. */
export async function findStaffSubject(db: Queryable, term: string): Promise<readonly number[]> {
  const rows = (
    await db.query<{ user_id: string }>(
      `SELECT user_id FROM identity.users WHERE aril_id = upper($1)
        UNION SELECT user_id FROM identity.credentials WHERE email_normalized = lower(btrim($1))
        UNION SELECT user_id FROM identity.guest_sessions WHERE lower(username) = lower($1) AND expires_at > now()
        LIMIT 20`,
      [term],
    )
  ).rows;
  return rows.map((r) => Number(r.user_id));
}

export async function countIdentities(
  db: Queryable,
): Promise<{ registered: number; guests: number; pendingDeletion: number }> {
  const r = (
    await db.query<{ registered: string; guests: string; pending: string }>(
      `SELECT count(*) FILTER (WHERE identity_kind = 'registered' AND account_status = 'active')::text AS registered,
              count(*) FILTER (WHERE identity_kind = 'guest' AND account_status = 'active')::text AS guests,
              count(*) FILTER (WHERE account_status = 'deletion_pending')::text AS pending
         FROM identity.users`,
    )
  ).rows[0];
  return {
    registered: Number(r?.registered ?? 0),
    guests: Number(r?.guests ?? 0),
    pendingDeletion: Number(r?.pending ?? 0),
  };
}

export type TrendBucket = 'day' | 'week' | 'month';

/** New registered accounts per UTC day, week or month since a date. Counts only: no identity in the result. */
export async function registrationsByBucket(
  db: Queryable,
  bucket: TrendBucket,
  since: Date,
): Promise<readonly { readonly bucket: string; readonly count: number }[]> {
  const rows = (
    await db.query<{ bucket: string; n: string }>(
      `SELECT to_char(date_trunc($1, registered_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket, count(*)::text AS n
         FROM identity.users WHERE registered_at >= $2 GROUP BY 1 ORDER BY 1`,
      [bucket, since],
    )
  ).rows;
  return rows.map((r) => ({ bucket: r.bucket, count: Number(r.n) }));
}

/** Other modules' part in a staff transition (the same hooks the user's own transitions run). */
export interface StaffTransitionHooks {
  readonly onDeletionRequested?: (tx: Queryable, userId: number) => Promise<void>;
  readonly onRestored?: (tx: Queryable, userId: number) => Promise<void>;
  readonly onPurged?: (tx: Queryable, userId: number) => Promise<void>;
}

/** Staff restoration of a pending account, inside the recovery period only. False otherwise. */
export async function restoreByStaff(
  tx: Queryable,
  userId: number,
  hooks: StaffTransitionHooks = {},
): Promise<boolean> {
  if (!(await endDeletion(tx, userId))) return false;
  if (hooks.onRestored) await hooks.onRestored(tx, userId);
  await writeOutboxEvent(tx, {
    aggregateType: 'user',
    aggregateId: String(userId),
    eventType: 'account.restored',
    payload: { user_id: String(userId) },
  });
  return true;
}

/**
 * Permanent deletion ordered by staff, without waiting out the recovery period. The row's request time is moved back
 * by the recovery period so the same purge runs (the audit log holds the real time). Returns the token hashes to
 * evict after commit, or null when the identity is not a registered account that still exists.
 */
export async function deleteByStaff(
  tx: Queryable,
  userId: number,
  hooks: StaffTransitionHooks = {},
): Promise<{ readonly tokenHashes: readonly Buffer[] } | null> {
  const begun = await beginDeletion(tx, userId);
  if (begun) {
    await revokeAllSessions(tx, userId, 'admin');
    if (hooks.onDeletionRequested) await hooks.onDeletionRequested(tx, userId);
    await writeOutboxEvent(tx, {
      aggregateType: 'user',
      aggregateId: String(userId),
      eventType: 'account.deletion_requested',
      payload: { user_id: String(userId), purge_after: begun.purgeAfter.toISOString() },
    });
  }
  await tx.query(
    `UPDATE identity.users
        SET deletion_requested_at = now() - make_interval(days => $2), purge_after = now(), row_version = row_version + 1
      WHERE user_id = $1 AND identity_kind = 'registered' AND account_status = 'deletion_pending'`,
    [userId, RECOVERY_PERIOD_DAYS],
  );
  const purged = await completePurge(tx, userId);
  if (!purged) return null;
  if (hooks.onPurged) await hooks.onPurged(tx, userId);
  await writeOutboxEvent(tx, {
    aggregateType: 'user',
    aggregateId: String(userId),
    eventType: 'account.purged',
    payload: { user_id: String(userId) },
  });
  return purged;
}
