/**
 * Guest identity lifecycle (data-lifecycle.md §6.2, §159; DBD-55, DBD-63).
 *
 * A guest identity is an `identity.users` row (kind guest, status active) with exactly one
 * `identity.guest_sessions` row. It ends in one of two ways, both in ONE transaction:
 *  - promotion: the session row is deleted and the SAME row becomes registered (identity-service);
 *  - retirement (logout, expiry, or abandonment on login): the session row is deleted and the
 *    identity becomes `expired`, which retires its ARIL ID for good (never reused, AD-21).
 * Later phases extend retirement with the deletions of their own tables (blocks, searches).
 */
import type { DurableStore, Queryable } from '../../infra/durable/durable-store.js';
import { writeOutboxEvent } from '../../infra/outbox/outbox-writer.js';

export type GuestEndReason = 'logout' | 'expired' | 'replaced_by_login' | 'sanction';

/**
 * Retires an active guest inside the caller's transaction. Idempotent: returns null when the
 * identity is no longer an active guest. Locks the identity row first, so it serializes with a
 * concurrent promotion of the same guest.
 */
export type GuestRetiredHook = (tx: Queryable, userId: number) => Promise<void>;

export async function retireGuest(
  tx: Queryable,
  userId: number,
  reason: GuestEndReason,
  onRetired?: GuestRetiredHook,
): Promise<{ readonly tokenHash: Buffer | null } | null> {
  const locked = await tx.query(
    `SELECT 1 FROM identity.users
      WHERE user_id = $1 AND identity_kind = 'guest' AND account_status = 'active' FOR UPDATE`,
    [userId],
  );
  if (locked.rowCount === 0) return null;
  const session = (
    await tx.query<{ guest_session_id: string; token_hash: Buffer }>(
      'DELETE FROM identity.guest_sessions WHERE user_id = $1 RETURNING guest_session_id, token_hash',
      [userId],
    )
  ).rows[0];
  await tx.query(
    `UPDATE identity.users
        SET account_status = 'expired', retired_at = now(), status_changed_at = now(), row_version = row_version + 1
      WHERE user_id = $1 AND identity_kind = 'guest' AND account_status = 'active'`,
    [userId],
  );
  // Phase 4: other modules delete what depends on the retired identity (blocks against it), same transaction.
  if (onRetired) await onRetired(tx, userId);
  if (session) {
    await writeOutboxEvent(tx, {
      aggregateType: 'user',
      aggregateId: String(userId),
      eventType: 'session.revoked',
      payload: {
        user_id: String(userId),
        session_kind: 'guest',
        session_id: session.guest_session_id,
        reason,
      },
    });
  }
  return { tokenHash: session?.token_hash ?? null };
}

export interface SweepResult {
  readonly retired: number;
  /** Cache keys the caller should delete (best effort; the cache TTL ends at expiry anyway). */
  readonly tokenHashes: readonly Buffer[];
}

/**
 * Retires guests whose session has expired, and any active guest found WITHOUT a session row
 * (reconciliation, postgresql-schema.md §2.5). Every guest is its own short transaction, so a
 * failure affects one guest, and several workers may run it at once (the row lock decides).
 */
export async function sweepExpiredGuests(
  durable: DurableStore,
  limit: number,
  onRetired?: GuestRetiredHook,
): Promise<SweepResult> {
  const due = await durable.query<{ user_id: string }>(
    `SELECT user_id FROM identity.guest_sessions WHERE expires_at <= now() ORDER BY expires_at LIMIT $1`,
    [limit],
  );
  const orphans = await durable.query<{ user_id: string }>(
    `SELECT u.user_id FROM identity.users u
      WHERE u.identity_kind = 'guest' AND u.account_status = 'active'
        AND NOT EXISTS (SELECT 1 FROM identity.guest_sessions g WHERE g.user_id = u.user_id)
      LIMIT $1`,
    [limit],
  );
  const hashes: Buffer[] = [];
  let retired = 0;
  for (const row of [...due.rows, ...orphans.rows]) {
    const done = await durable.transaction((tx) => retireGuest(tx, Number(row.user_id), 'expired', onRetired));
    if (done) {
      retired += 1;
      if (done.tokenHash) hashes.push(done.tokenHash);
    }
  }
  return { retired, tokenHashes: hashes };
}

/**
 * Deletes registered-session rows that ended (revoked or expired) longer than `retentionS` ago
 * (DBD-46, provisional). One statement with a condition that is monotonic along a rotation
 * chain, so a replacement is never deleted while an older session that names it remains.
 */
export async function sweepEndedSessions(durable: DurableStore, retentionS: number): Promise<number> {
  const result = await durable.query(
    `DELETE FROM identity.sessions
      WHERE LEAST(COALESCE(revoked_at, 'infinity'::timestamptz), idle_expires_at, absolute_expires_at)
            < now() - make_interval(secs => $1)`,
    [retentionS],
  );
  return result.rowCount ?? 0;
}
