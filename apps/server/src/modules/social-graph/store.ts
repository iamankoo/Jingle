/**
 * Social Graph storage operations (Phase 4, tasks 4.3 and 4.4). Every function takes the caller's
 * transaction: the service decides the transaction boundary, the outbox event is written inside it.
 *
 * Participation lock: a block (or unblock) serializes with anything else that changes either user's
 * relationships by taking a transaction-scoped advisory lock per user, ALWAYS in ascending id order
 * (no deadlock). This is the interim form of the participation lock of AD-08; the matching phase
 * takes the same lock names when it reserves a call. Transaction-scoped locks are pooler-safe (DBD-51).
 */
import type { Queryable } from '../../infra/durable/durable-store.js';
import { writeOutboxEvent } from '../../infra/outbox/outbox-writer.js';

export async function lockParticipants(tx: Queryable, ...userIds: readonly number[]): Promise<void> {
  const ordered = [...new Set(userIds)].sort((a, b) => a - b);
  for (const id of ordered) {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`participation:${id}`]);
  }
}

export interface SavedEntry {
  readonly ref: string;
  readonly userId: number;
  readonly notifyOnline: boolean;
  readonly createdAt: Date;
}
export interface BlockedEntry {
  readonly ref: string;
  readonly userId: number;
  readonly createdAt: Date;
}

const bumpVersions = async (tx: Queryable, a: number, b: number): Promise<void> => {
  await tx.query(
    `INSERT INTO social.block_set_versions (user_id) SELECT unnest($1::bigint[])
     ON CONFLICT (user_id) DO UPDATE SET version = social.block_set_versions.version + 1`,
    [[...new Set([a, b])].sort((x, y) => x - y)],
  );
};

// ------------------------------------------------------------------ saved users

export async function isBlockedEitherWayDurable(db: Queryable, a: number, b: number): Promise<boolean> {
  const r = await db.query(
    `SELECT 1 FROM social.blocked_users
      WHERE (blocker_user_id = $1 AND blocked_user_id = $2) OR (blocker_user_id = $2 AND blocked_user_id = $1) LIMIT 1`,
    [a, b],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * Idempotent. Returns the entry reference and whether it was created now. The caller has already
 * checked that both users are registered and active (the database also enforces "registered" and
 * "not self" by constraints). A saved entry of a blocked pair is refused by the caller.
 */
export async function insertSavedUser(
  tx: Queryable,
  ownerId: number,
  savedId: number,
): Promise<{ readonly ref: string; readonly created: boolean }> {
  const inserted = (
    await tx.query<{ public_ref: string }>(
      `INSERT INTO social.saved_users (owner_user_id, saved_user_id) VALUES ($1, $2)
       ON CONFLICT (owner_user_id, saved_user_id) DO NOTHING RETURNING public_ref`,
      [ownerId, savedId],
    )
  ).rows[0];
  if (inserted) {
    await writeOutboxEvent(tx, {
      aggregateType: 'user',
      aggregateId: String(ownerId),
      eventType: 'saved.created',
      payload: { user_id: String(ownerId), saved_user_id: String(savedId) },
    });
    return { ref: inserted.public_ref, created: true };
  }
  const existing = (
    await tx.query<{ public_ref: string }>(
      'SELECT public_ref FROM social.saved_users WHERE owner_user_id = $1 AND saved_user_id = $2',
      [ownerId, savedId],
    )
  ).rows[0];
  return { ref: existing?.public_ref as string, created: false };
}

/** Removes an entry the caller owns. Idempotent: an unknown or foreign reference is a no-op (false). */
export async function deleteSavedUser(tx: Queryable, ownerId: number, ref: string): Promise<boolean> {
  const row = (
    await tx.query<{ saved_user_id: string }>(
      'DELETE FROM social.saved_users WHERE public_ref = $1 AND owner_user_id = $2 RETURNING saved_user_id',
      [ref, ownerId],
    )
  ).rows[0];
  if (!row) return false;
  await writeOutboxEvent(tx, {
    aggregateType: 'user',
    aggregateId: String(ownerId),
    eventType: 'saved.removed',
    payload: { user_id: String(ownerId), saved_user_id: row.saved_user_id },
  });
  return true;
}

export async function setSavedNotify(tx: Queryable, ownerId: number, ref: string, on: boolean): Promise<boolean> {
  const r = await tx.query(
    'UPDATE social.saved_users SET notify_online = $3 WHERE public_ref = $1 AND owner_user_id = $2',
    [ref, ownerId, on],
  );
  return (r.rowCount ?? 0) === 1;
}

/**
 * The owner's saved entries, EXCLUDING any pair with a block in either direction (suspension is
 * computed, so it can never drift from the block). Account-state filtering (pending, purged) is
 * done by the caller, which knows identity facts (modules never join each other's tables).
 */
export async function listSavedEntries(db: Queryable, ownerId: number): Promise<readonly SavedEntry[]> {
  const rows = (
    await db.query<{ public_ref: string; saved_user_id: string; notify_online: boolean; created_at: Date }>(
      `SELECT s.public_ref, s.saved_user_id, s.notify_online, s.created_at
         FROM social.saved_users s
        WHERE s.owner_user_id = $1
          AND NOT EXISTS (SELECT 1 FROM social.blocked_users b
                           WHERE (b.blocker_user_id = s.owner_user_id AND b.blocked_user_id = s.saved_user_id)
                              OR (b.blocker_user_id = s.saved_user_id AND b.blocked_user_id = s.owner_user_id))
        ORDER BY s.created_at, s.saved_user_entry_id`,
      [ownerId],
    )
  ).rows;
  return rows.map((r) => ({
    ref: r.public_ref,
    userId: Number(r.saved_user_id),
    notifyOnline: r.notify_online,
    createdAt: r.created_at,
  }));
}

export interface Watcher {
  readonly watcherId: number;
  readonly entryRef: string;
}

/**
 * The owners who saved `targetId` and switched on notifications for that entry, with no block in
 * either direction (Phase 5, task 5.6: the Watcher Index). Opt-in at the profile level and account
 * status are checked by the caller (other modules own that data).
 */
export async function watchersOf(db: Queryable, targetId: number): Promise<readonly Watcher[]> {
  const rows = (
    await db.query<{ owner_user_id: string; public_ref: string }>(
      `SELECT s.owner_user_id, s.public_ref
         FROM social.saved_users s
        WHERE s.saved_user_id = $1 AND s.notify_online
          AND NOT EXISTS (SELECT 1 FROM social.blocked_users b
                           WHERE (b.blocker_user_id = s.owner_user_id AND b.blocked_user_id = s.saved_user_id)
                              OR (b.blocker_user_id = s.saved_user_id AND b.blocked_user_id = s.owner_user_id))
        ORDER BY s.saved_user_entry_id`,
      [targetId],
    )
  ).rows;
  return rows.map((r) => ({ watcherId: Number(r.owner_user_id), entryRef: r.public_ref }));
}

/** The user a saved-entry reference of this owner points to, or null (unknown, foreign or suspended by a block). */
export async function resolveSavedEntry(db: Queryable, ownerId: number, ref: string): Promise<number | null> {
  const r = (
    await db.query<{ saved_user_id: string }>(
      'SELECT saved_user_id FROM social.saved_users WHERE public_ref = $1 AND owner_user_id = $2',
      [ref, ownerId],
    )
  ).rows[0];
  return r ? Number(r.saved_user_id) : null;
}

// ------------------------------------------------------------------ blocks

/** Idempotent. Takes both participation locks, writes the block, bumps both versions, emits `block.created`. */
export async function insertBlock(
  tx: Queryable,
  blockerId: number,
  blockedId: number,
): Promise<{ readonly ref: string; readonly created: boolean }> {
  await lockParticipants(tx, blockerId, blockedId);
  const inserted = (
    await tx.query<{ public_ref: string }>(
      `INSERT INTO social.blocked_users (blocker_user_id, blocked_user_id) VALUES ($1, $2)
       ON CONFLICT (blocker_user_id, blocked_user_id) DO NOTHING RETURNING public_ref`,
      [blockerId, blockedId],
    )
  ).rows[0];
  if (!inserted) {
    const existing = (
      await tx.query<{ public_ref: string }>(
        'SELECT public_ref FROM social.blocked_users WHERE blocker_user_id = $1 AND blocked_user_id = $2',
        [blockerId, blockedId],
      )
    ).rows[0];
    return { ref: existing?.public_ref as string, created: false };
  }
  await bumpVersions(tx, blockerId, blockedId);
  await writeOutboxEvent(tx, {
    aggregateType: 'user',
    aggregateId: String(blockerId),
    eventType: 'block.created',
    payload: { user_id: String(blockerId), blocked_user_id: String(blockedId) },
  });
  return { ref: inserted.public_ref, created: true };
}

/** Removes a block the caller owns. Returns the unblocked user id, or null for an unknown or foreign reference. */
export async function deleteBlock(tx: Queryable, blockerId: number, ref: string): Promise<number | null> {
  const found = (
    await tx.query<{ blocked_user_id: string }>(
      'SELECT blocked_user_id FROM social.blocked_users WHERE public_ref = $1 AND blocker_user_id = $2',
      [ref, blockerId],
    )
  ).rows[0];
  if (!found) return null;
  const blockedId = Number(found.blocked_user_id);
  await lockParticipants(tx, blockerId, blockedId);
  const removed = await tx.query('DELETE FROM social.blocked_users WHERE public_ref = $1 AND blocker_user_id = $2', [
    ref,
    blockerId,
  ]);
  if ((removed.rowCount ?? 0) === 0) return null; // lost a race with another unblock: idempotent
  await bumpVersions(tx, blockerId, blockedId);
  await writeOutboxEvent(tx, {
    aggregateType: 'user',
    aggregateId: String(blockerId),
    eventType: 'block.removed',
    payload: { user_id: String(blockerId), blocked_user_id: String(blockedId) },
  });
  return blockedId;
}

export async function listBlockedEntries(db: Queryable, blockerId: number): Promise<readonly BlockedEntry[]> {
  const rows = (
    await db.query<{ public_ref: string; blocked_user_id: string; created_at: Date }>(
      `SELECT public_ref, blocked_user_id, created_at FROM social.blocked_users
        WHERE blocker_user_id = $1 ORDER BY created_at, block_id`,
      [blockerId],
    )
  ).rows;
  return rows.map((r) => ({ ref: r.public_ref, userId: Number(r.blocked_user_id), createdAt: r.created_at }));
}

/** The user a blocked-entry reference of this blocker points to. */
export async function resolveBlockedEntry(db: Queryable, blockerId: number, ref: string): Promise<number | null> {
  const r = (
    await db.query<{ blocked_user_id: string }>(
      'SELECT blocked_user_id FROM social.blocked_users WHERE public_ref = $1 AND blocker_user_id = $2',
      [ref, blockerId],
    )
  ).rows[0];
  return r ? Number(r.blocked_user_id) : null;
}

// ------------------------------------------------------------------ lifecycle deletions

/** Blocks against a guest identity that can never return (guest expiry; data-lifecycle.md §6.2). Returns the blockers. */
export async function deleteBlocksAgainst(tx: Queryable, userId: number): Promise<readonly number[]> {
  await lockParticipants(tx, userId);
  const rows = (
    await tx.query<{ blocker_user_id: string }>(
      'DELETE FROM social.blocked_users WHERE blocked_user_id = $1 RETURNING blocker_user_id',
      [userId],
    )
  ).rows;
  for (const r of rows) await bumpVersions(tx, Number(r.blocker_user_id), userId);
  return rows.map((r) => Number(r.blocker_user_id));
}

/**
 * The purge (task 4.8; OD-19 decided for Phase 4): removes the user's saved relationships in BOTH
 * directions and the user's blocks in BOTH directions, and their version rows. Returns the other
 * users whose block sets changed, so the caller can refresh their caches. Idempotent.
 */
export async function purgeUserData(tx: Queryable, userId: number): Promise<readonly number[]> {
  await lockParticipants(tx, userId);
  await tx.query('DELETE FROM social.saved_users WHERE owner_user_id = $1 OR saved_user_id = $1', [userId]);
  const rows = (
    await tx.query<{ blocker_user_id: string; blocked_user_id: string }>(
      `DELETE FROM social.blocked_users WHERE blocker_user_id = $1 OR blocked_user_id = $1
       RETURNING blocker_user_id, blocked_user_id`,
      [userId],
    )
  ).rows;
  const others = new Set<number>();
  for (const r of rows) {
    const other = Number(r.blocker_user_id) === userId ? Number(r.blocked_user_id) : Number(r.blocker_user_id);
    others.add(other);
  }
  for (const other of others) await bumpVersions(tx, other, other);
  await tx.query('DELETE FROM social.block_set_versions WHERE user_id = $1', [userId]);
  return [...others];
}
