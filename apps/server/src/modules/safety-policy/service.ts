/**
 * Sanctions registry core (Phase 4, task 4.5; postgresql-schema.md §6.3; reporting-and-moderation.md).
 *
 * A sanction is IN EFFECT when it is not lifted, has started, and has not ended (`ends_at` null or
 * in the future), judged by the database clock. A suspended or banned user cannot log in
 * (`loginVerdict`, wired into Identity & Access as its login gate) and, the moment such a
 * sanction is applied, every registered session of the user is revoked. A matchmaking restriction
 * is only FLAGGED for the matching phase (`isMatchmakingRestricted`). Warnings never block anything.
 * Applying or lifting takes the user's participation lock, so it serializes with a block or a reservation.
 */
import type { DurableStore, Queryable } from '../../infra/durable/durable-store.js';
import { writeOutboxEvent } from '../../infra/outbox/outbox-writer.js';

export const SANCTION_TYPES = ['warning', 'matchmaking_restriction', 'temporary_suspension', 'permanent_ban'] as const;
export type SanctionType = (typeof SANCTION_TYPES)[number];

export class SafetyError extends Error {
  override readonly name = 'SafetyError';
  constructor(readonly code: 'invalid' | 'not_found') {
    super(code);
  }
}

export interface ApplySanctionInput {
  readonly userId: number;
  readonly type: SanctionType;
  /** From the sanction catalogue, a Super Admin policy decision that does not exist yet: lowercase code only. */
  readonly reasonCode: string;
  /** Required for `matchmaking_restriction` and `temporary_suspension`; forbidden for the other two. */
  readonly endsAt?: Date;
  readonly issuedBy: { readonly kind: 'system' } | { readonly kind: 'admin'; readonly adminId: number };
  readonly reportId?: number;
}

export interface ActiveSanction {
  readonly sanctionId: number;
  readonly type: SanctionType;
  readonly reasonCode: string;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
}

export interface SafetyDeps {
  readonly durable: DurableStore;
  /** Revokes the user's registered sessions in the sanction's transaction; returns their token hashes. */
  readonly revokeSessions?: (tx: Queryable, userId: number) => Promise<readonly Buffer[]>;
  /** After commit: drops the cached copies of the revoked sessions. Best effort (the cache TTL is short). */
  readonly evictSessions?: (tokenHashes: readonly Buffer[]) => Promise<void>;
  readonly wakeOutbox?: () => Promise<void>;
}

const BLOCKS_LOGIN = "('temporary_suspension', 'permanent_ban')";
const IN_EFFECT = 'lifted_at IS NULL AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())';

export function createSafetyService(deps: SafetyDeps) {
  const { durable } = deps;
  const wake = async (): Promise<void> => {
    try {
      await deps.wakeOutbox?.();
    } catch {
      /* hint only */
    }
  };
  const lock = (tx: Queryable, userId: number) =>
    tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`participation:${userId}`]);

  return {
    /** Stores a sanction and emits `sanction.applied`. Returns its id. */
    async applySanction(input: ApplySanctionInput): Promise<{ readonly sanctionId: number }> {
      if (!SANCTION_TYPES.includes(input.type)) throw new SafetyError('invalid');
      const needsEnd = input.type === 'matchmaking_restriction' || input.type === 'temporary_suspension';
      if (needsEnd !== (input.endsAt !== undefined)) throw new SafetyError('invalid');
      if (!/^[a-z][a-z0-9_]{1,63}$/.test(input.reasonCode)) throw new SafetyError('invalid');
      const blocksLogin = input.type === 'temporary_suspension' || input.type === 'permanent_ban';
      const done = await durable.transaction(async (tx) => {
        await lock(tx, input.userId);
        const row = (
          await tx.query<{ sanction_id: string }>(
            `INSERT INTO moderation.user_sanctions
               (user_id, sanction_type, reason_code, report_id, issued_by_kind, issued_by_admin_id, ends_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING sanction_id`,
            [
              input.userId,
              input.type,
              input.reasonCode,
              input.reportId ?? null,
              input.issuedBy.kind,
              input.issuedBy.kind === 'admin' ? input.issuedBy.adminId : null,
              input.endsAt ?? null,
            ],
          )
        ).rows[0];
        if (!row) throw new SafetyError('invalid');
        const hashes = blocksLogin && deps.revokeSessions ? await deps.revokeSessions(tx, input.userId) : [];
        await writeOutboxEvent(tx, {
          aggregateType: 'sanction',
          aggregateId: row.sanction_id,
          eventType: 'sanction.applied',
          payload: { sanction_id: row.sanction_id, user_id: String(input.userId), sanction_type: input.type },
        });
        return { sanctionId: Number(row.sanction_id), hashes };
      });
      if (done.hashes.length > 0) await deps.evictSessions?.(done.hashes).catch(() => undefined);
      await wake();
      return { sanctionId: done.sanctionId };
    },

    /** Lifts a sanction early (staff action; the staff id is recorded). Idempotent: false when already lifted or unknown. */
    async liftSanction(
      sanctionId: number,
      lift: { readonly adminId: number; readonly reason: string },
    ): Promise<boolean> {
      if (lift.reason.trim() === '' || lift.reason.length > 500) throw new SafetyError('invalid');
      const lifted = await durable.transaction(async (tx) => {
        const row = (
          await tx.query<{ user_id: string; sanction_type: SanctionType }>(
            `UPDATE moderation.user_sanctions
                SET lifted_at = now(), lifted_by_admin_id = $2, lift_reason = $3
              WHERE sanction_id = $1 AND lifted_at IS NULL RETURNING user_id, sanction_type`,
            [sanctionId, lift.adminId, lift.reason],
          )
        ).rows[0];
        if (!row) return false;
        await lock(tx, Number(row.user_id));
        await writeOutboxEvent(tx, {
          aggregateType: 'sanction',
          aggregateId: String(sanctionId),
          eventType: 'sanction.lifted',
          payload: { sanction_id: String(sanctionId), user_id: row.user_id, sanction_type: row.sanction_type },
        });
        return true;
      });
      if (lifted) await wake();
      return lifted;
    },

    /** Sanctions in effect now (judged by the database clock). */
    async activeSanctions(userId: number): Promise<readonly ActiveSanction[]> {
      const rows = (
        await durable.query<{
          sanction_id: string;
          sanction_type: SanctionType;
          reason_code: string;
          starts_at: Date;
          ends_at: Date | null;
        }>(
          `SELECT sanction_id, sanction_type, reason_code, starts_at, ends_at FROM moderation.user_sanctions
            WHERE user_id = $1 AND ${IN_EFFECT} ORDER BY sanction_id`,
          [userId],
        )
      ).rows;
      return rows.map((r) => ({
        sanctionId: Number(r.sanction_id),
        type: r.sanction_type,
        reasonCode: r.reason_code,
        startsAt: r.starts_at,
        endsAt: r.ends_at,
      }));
    },

    /** The login gate: `restricted` while a suspension or a ban is in effect. Throws on a database failure (callers fail closed). */
    async loginVerdict(userId: number): Promise<'allowed' | 'restricted'> {
      const r = await durable.query(
        `SELECT 1 FROM moderation.user_sanctions
          WHERE user_id = $1 AND sanction_type IN ${BLOCKS_LOGIN} AND ${IN_EFFECT} LIMIT 1`,
        [userId],
      );
      return (r.rowCount ?? 0) > 0 ? 'restricted' : 'allowed';
    },

    /** Flag for the queue checks of Phase 6: a restriction, suspension or ban is in effect. */
    async isMatchmakingRestricted(userId: number): Promise<boolean> {
      const r = await durable.query(
        `SELECT 1 FROM moderation.user_sanctions
          WHERE user_id = $1 AND sanction_type IN ('matchmaking_restriction', 'temporary_suspension', 'permanent_ban')
            AND ${IN_EFFECT} LIMIT 1`,
        [userId],
      );
      return (r.rowCount ?? 0) > 0;
    },
  };
}

/** The same question as `isMatchmakingRestricted`, on the caller's connection (the reservation re-checks inside its transaction, AD-08). */
export async function isMatchmakingRestrictedIn(db: Queryable, userId: number): Promise<boolean> {
  const r = await db.query(
    `SELECT 1 FROM moderation.user_sanctions
      WHERE user_id = $1 AND sanction_type IN ('matchmaking_restriction', 'temporary_suspension', 'permanent_ban')
        AND ${IN_EFFECT} LIMIT 1`,
    [userId],
  );
  return (r.rowCount ?? 0) > 0;
}

export type SafetyService = ReturnType<typeof createSafetyService>;
