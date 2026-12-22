/**
 * Connection Requests (Phase 6, task 6.9; saved-and-recent-users.md section 6; AD-14, AD-17, AD-18; OD-16).
 *
 * A registered user asks a SAVED user to reconnect. The recipient's acceptance reserves both users through the Call
 * Orchestrator's reservation (the same atomic primitive as matchmaking), in the same transaction that marks the request
 * accepted, so acceptance races safely with matchmaking and with another request.
 *
 * Privacy (AD-14): an Invisible, offline, busy, blocked or deletion-pending recipient all give the SAME response, after
 * the same work and a constant minimum duration, so the requester cannot tell which. A request to a user who did not
 * qualify is never stored and never delivered.
 */
import type { DurableStore, Queryable } from '../../infra/durable/durable-store.js';
import { CHANNELS, type DeliveryMessage, type EventBus } from '../../infra/bus/event-bus.js';
import type { Logger } from '../../observability/logger.js';
import { ReservationError, type CallOrchestrator } from '../call-orchestrator/index.js';
import { identityFacts } from '../identity-access/index.js';
import { getUsernames } from '../profile-preferences/index.js';
import type { PresenceService } from '../presence/index.js';
import { isBlockedEitherWayDurable, lockParticipants, type SocialService } from '../social-graph/index.js';

export type RequestErrorCode = 'forbidden' | 'rate_limited' | 'invalid';
export class RequestError extends Error {
  override readonly name = 'RequestError';
  constructor(readonly code: RequestErrorCode) {
    super(code);
  }
}

/** All provisional (OD-16 is open; the interim assumption of the design is followed). */
export interface RequestSettings {
  /** A pending request expires after this long. */
  readonly ttlMs: number;
  /** At most this many requests per requester per window (counted in PostgreSQL, valkey-design.md 4.8). */
  /** The feature flag `connectionRequests`: false refuses new requests. */
  readonly isEnabled?: () => boolean;
  readonly perRequesterMax: number;
  readonly perRequesterWindowMs: number;
  /** At most this many requests from one requester to one recipient per window. */
  readonly perPairMax: number;
  readonly perPairWindowMs: number;
  /** After a decline the same requester cannot ask the same user for this long. */
  readonly declineCooldownMs: number;
  /** Responses to `send` last at least this long, whatever the outcome (uniform timing). */
  readonly uniformFloorMs: number;
}
export const DEFAULT_REQUEST_SETTINGS: RequestSettings = {
  ttlMs: 2 * 60_000,
  perRequesterMax: 10,
  perRequesterWindowMs: 60 * 60_000,
  perPairMax: 3,
  perPairWindowMs: 60 * 60_000,
  declineCooldownMs: 10 * 60_000,
  uniformFloorMs: 60,
};

export type SendResult = { readonly status: 'sent'; readonly ref: string } | { readonly status: 'unavailable' };
export type RespondResult =
  { readonly status: 'accepted' } | { readonly status: 'declined' } | { readonly status: 'unavailable' };

export interface RequestListItem {
  readonly ref: string;
  readonly username: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface RequestDeps {
  readonly durable: DurableStore;
  readonly bus: EventBus;
  readonly orchestrator: CallOrchestrator;
  readonly presence: Pick<PresenceService, 'isAvailableForRequest' | 'readLease' | 'pageIsLive'>;
  readonly social: Pick<SocialService, 'resolveSaved'>;
  /**
   * Removes the searches of these users inside the acceptance transaction (Matchmaking owns that table) and returns
   * the search ids, so their queue-index entries can be dropped after commit.
   */
  readonly claimSearches: (tx: Queryable, userIds: readonly number[]) => Promise<readonly string[]>;
  readonly releaseSearches: (searchIds: readonly string[]) => Promise<void>;
  readonly logger: Logger;
  readonly settings?: RequestSettings;
  readonly metrics?: { readonly outcome: (outcome: string) => void };
}

interface RequestRow {
  request_id: string;
  public_ref: string;
  requester_page?: string | null;
  requester_session?: string | null;
  requester_user_id: string;
  recipient_user_id: string;
  expires_at: Date;
  created_at: Date;
}

/** The tab and login session that send or accept a request (OD-17). */
export interface RequestOwner {
  readonly page: string;
  readonly session: string | null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createConnectionRequests(deps: RequestDeps) {
  const { durable, bus, orchestrator, presence, social, logger } = deps;
  const settings = deps.settings ?? DEFAULT_REQUEST_SETTINGS;

  const publish = async (userId: number, name: string, data: Record<string, unknown>): Promise<void> => {
    const message: DeliveryMessage = { t: 'event', name, data };
    try {
      await bus.publish(CHANNELS.deliverUser(userId), JSON.stringify(message));
    } catch (error) {
      logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'request delivery failed'); // the list is the source of truth
    }
  };

  const record = (tx: Queryable, requestId: string, type: string, actor: number | null) =>
    tx.query(
      'INSERT INTO social.connection_request_events (request_id, event_type, actor_user_id) VALUES ($1, $2, $3)',
      [requestId, type, actor],
    );

  /** Marks one pending request resolved. Returns the row, or null when it was not pending (any longer). */
  async function resolve(
    tx: Queryable,
    where: string,
    values: readonly unknown[],
    status: 'declined' | 'cancelled' | 'expired' | 'failed',
    actor: number | null,
  ): Promise<RequestRow | null> {
    const row = (
      await tx.query<RequestRow>(
        `UPDATE social.connection_requests SET status = '${status}', resolved_at = now(), row_version = row_version + 1
          WHERE status = 'pending' AND ${where}
      RETURNING request_id::text, public_ref, requester_user_id::text, recipient_user_id::text, expires_at, created_at`,
        values,
      )
    ).rows[0];
    if (row) await record(tx, row.request_id, status, actor);
    return row ?? null;
  }

  const service = {
    settings,

    /** `SendConnectionRequest`. Every unavailable case returns the same result after the same minimum time. */
    async send(requesterId: number, savedRef: string, owner?: RequestOwner): Promise<SendResult> {
      const started = Date.now();
      const done = async (result: SendResult): Promise<SendResult> => {
        const left = settings.uniformFloorMs - (Date.now() - started);
        if (left > 0) await sleep(left);
        deps.metrics?.outcome(result.status);
        return result;
      };
      if (settings.isEnabled?.() === false) return done({ status: 'unavailable' });

      const self = (await identityFacts(durable, [requesterId])).get(requesterId);
      if (self?.status !== 'active' || self.kind !== 'registered') throw new RequestError('forbidden'); // guests cannot request
      const targetId = await social.resolveSaved(requesterId, savedRef); // only a saved user; null while a block suspends it
      // Availability is read for every case (even when the target is unknown) so the work does not differ.
      const online = targetId === null ? false : await presence.isAvailableForRequest(targetId);
      const selfLive = owner
        ? await presence.pageIsLive(requesterId, owner.page)
        : (await presence.readLease(requesterId)) !== null;
      if (targetId === null) return done({ status: 'unavailable' });

      type Outcome = { kind: 'sent'; row: RequestRow; created: boolean } | { kind: 'unavailable' };
      const outcome = await durable.transaction(async (tx): Promise<Outcome> => {
        await lockParticipants(tx, requesterId, targetId);
        const facts = await identityFacts(tx, [requesterId, targetId]);
        const target = facts.get(targetId);
        // Per-requester and per-pair limits, counted from PostgreSQL under the lock. They say nothing about the target.
        const sent = (
          await tx.query<{ total: string; pair: string }>(
            `SELECT count(*) FILTER (WHERE created_at > now() - ($2 || ' milliseconds')::interval) AS total,
                    count(*) FILTER (WHERE recipient_user_id = $3 AND created_at > now() - ($4 || ' milliseconds')::interval) AS pair
               FROM social.connection_requests WHERE requester_user_id = $1`,
            [requesterId, String(settings.perRequesterWindowMs), targetId, String(settings.perPairWindowMs)],
          )
        ).rows[0];
        if (Number(sent?.total ?? 0) >= settings.perRequesterMax || Number(sent?.pair ?? 0) >= settings.perPairMax) {
          throw new RequestError('rate_limited');
        }
        const declined = await tx.query(
          `SELECT 1 FROM social.connection_requests WHERE requester_user_id = $1 AND recipient_user_id = $2 AND status = 'declined'
              AND resolved_at > now() - ($3 || ' milliseconds')::interval LIMIT 1`,
          [requesterId, targetId, String(settings.declineCooldownMs)],
        );
        const blocked = await isBlockedEitherWayDurable(tx, requesterId, targetId);
        const targetBusy = (await orchestrator.liveCallOf(tx, targetId)) !== null;
        const selfBusy = (await orchestrator.liveCallOf(tx, requesterId)) !== null;
        const eligible =
          online &&
          selfLive &&
          !blocked &&
          !targetBusy &&
          !selfBusy &&
          (declined.rowCount ?? 0) === 0 &&
          target?.status === 'active' &&
          target.kind === 'registered';
        if (!eligible) return { kind: 'unavailable' };
        // One pending request per unordered pair: an existing one (either direction) is returned, never duplicated.
        let existing = (
          await tx.query<RequestRow>(
            `SELECT request_id::text, public_ref, requester_user_id::text, recipient_user_id::text, expires_at, created_at,
                    requester_page
               FROM social.connection_requests
              WHERE pair_low_user_id = $1 AND pair_high_user_id = $2 AND status = 'pending' AND expires_at > now()`,
            [Math.min(requesterId, targetId), Math.max(requesterId, targetId)],
          )
        ).rows[0];
        // My own earlier request from a tab that has since closed cannot be accepted any more: replace it with a new one.
        if (
          existing?.requester_page &&
          owner &&
          Number(existing.requester_user_id) === requesterId &&
          existing.requester_page !== owner.page &&
          !(await presence.pageIsLive(requesterId, existing.requester_page))
        ) {
          await resolve(tx, 'request_id = $1', [existing.request_id], 'cancelled', requesterId);
          existing = undefined;
        }
        if (existing) return { kind: 'sent', row: existing, created: false };
        // An expired-but-unswept pending row would block the unique index: resolve it first.
        await resolve(
          tx,
          `pair_low_user_id = $1 AND pair_high_user_id = $2 AND expires_at <= now()`,
          [Math.min(requesterId, targetId), Math.max(requesterId, targetId)],
          'expired',
          null,
        );
        const row = (
          await tx.query<RequestRow>(
            `INSERT INTO social.connection_requests
               (requester_user_id, recipient_user_id, expires_at, requester_page, requester_session)
             VALUES ($1, $2, now() + ($3 || ' milliseconds')::interval, $4, $5)
          RETURNING request_id::text, public_ref, requester_user_id::text, recipient_user_id::text, expires_at, created_at`,
            [requesterId, targetId, String(settings.ttlMs), owner?.page ?? null, owner?.session ?? null],
          )
        ).rows[0] as RequestRow;
        await record(tx, row.request_id, 'created', requesterId);
        return { kind: 'sent', row, created: true };
      });
      if (outcome.kind === 'unavailable') return done({ status: 'unavailable' });
      if (outcome.created) {
        const names = await getUsernames(durable, [requesterId]);
        await publish(targetId, 'request.received', {
          ref: outcome.row.public_ref,
          username: names.get(requesterId) ?? '',
          expiresAt: outcome.row.expires_at.toISOString(),
        });
      }
      return done({ status: 'sent', ref: outcome.row.public_ref });
    },

    /** `RespondToConnectionRequest`. Only the recipient. A request that is not pending, expired or foreign is `unavailable`. */
    async respond(recipientId: number, ref: string, accept: boolean, owner?: RequestOwner): Promise<RespondResult> {
      const row = (
        await durable.query<RequestRow>(
          `SELECT request_id::text, public_ref, requester_user_id::text, recipient_user_id::text, expires_at, created_at,
                  requester_page, requester_session
             FROM social.connection_requests
            WHERE public_ref = $1 AND recipient_user_id = $2 AND status = 'pending' AND expires_at > now()`,
          [ref, recipientId],
        )
      ).rows[0];
      if (!row) return { status: 'unavailable' };
      const requesterId = Number(row.requester_user_id);

      if (!accept) {
        const declined = await durable.transaction(async (tx) => {
          await lockParticipants(tx, requesterId, recipientId);
          return resolve(
            tx,
            'request_id = $1 AND recipient_user_id = $2',
            [row.request_id, recipientId],
            'declined',
            recipientId,
          );
        });
        if (!declined) return { status: 'unavailable' };
        await publish(requesterId, 'request.updated', { ref, status: 'declined' });
        return { status: 'declined' };
      }

      // Acceptance reserves both users atomically. Both must be connected (the requester asked in real time).
      // The call belongs to the tab that sent the request and the tab that accepts it: both must still be there.
      const present = async (id: number, page: string | null | undefined) =>
        page ? presence.pageIsLive(id, page) : (await presence.readLease(id)) !== null;
      const live = (await present(requesterId, row.requester_page)) && (await present(recipientId, owner?.page));
      let released: readonly string[] = [];
      try {
        if (!live) throw new ReservationError('not_available');
        await orchestrator.reserve({
          a: recipientId,
          b: requesterId,
          origin: 'connection_request',
          claim: async (tx) => {
            // The request is still pending, unexpired and ours (conditional update); acceptance expects IDLE or QUEUED.
            const ok = await tx.query(
              `UPDATE social.connection_requests SET status = 'accepted', resolved_at = now(), row_version = row_version + 1
                WHERE request_id = $1 AND status = 'pending' AND expires_at > now() AND recipient_user_id = $2`,
              [row.request_id, recipientId],
            );
            if ((ok.rowCount ?? 0) !== 1) throw new ReservationError('not_available');
            await record(tx, row.request_id, 'accepted', recipientId);
            released = await deps.claimSearches(tx, [recipientId, requesterId]);
            return new Map([
              [requesterId, { page: row.requester_page ?? null, session: row.requester_session ?? null }],
              [recipientId, { page: owner?.page ?? null, session: owner?.session ?? null }],
            ]);
          },
        });
      } catch (error) {
        if (!(error instanceof ReservationError)) throw error;
        // Neutral failure for both sides: the request ends as `failed`.
        const failed = await durable.transaction(async (tx) => {
          await lockParticipants(tx, requesterId, recipientId);
          return resolve(tx, 'request_id = $1', [row.request_id], 'failed', null);
        });
        if (failed) await publish(requesterId, 'request.updated', { ref, status: 'failed' });
        deps.metrics?.outcome('failed');
        return { status: 'unavailable' };
      }
      await deps.releaseSearches(released).catch(() => undefined);
      await publish(requesterId, 'request.updated', { ref, status: 'accepted' });
      deps.metrics?.outcome('accepted');
      return { status: 'accepted' };
    },

    /** `CancelConnectionRequest`: only the requester. Idempotent in effect. */
    async cancel(requesterId: number, ref: string): Promise<boolean> {
      const row = await durable.transaction(async (tx) => {
        const found = (
          await tx.query<{ recipient: string }>(
            "SELECT recipient_user_id::text AS recipient FROM social.connection_requests WHERE public_ref = $1 AND requester_user_id = $2 AND status = 'pending'",
            [ref, requesterId],
          )
        ).rows[0];
        if (!found) return null;
        await lockParticipants(tx, requesterId, Number(found.recipient));
        return resolve(tx, 'public_ref = $1 AND requester_user_id = $2', [ref, requesterId], 'cancelled', requesterId);
      });
      if (!row) return false;
      await publish(Number(row.recipient_user_id), 'request.updated', { ref, status: 'cancelled' });
      return true;
    },

    /** `ListConnectionRequests`: the viewer's own pending requests, in and out. Blocked pairs never appear. */
    async list(
      userId: number,
    ): Promise<{ readonly incoming: RequestListItem[]; readonly outgoing: RequestListItem[] }> {
      const rows = (
        await durable.query<RequestRow>(
          `SELECT request_id::text, public_ref, requester_user_id::text, recipient_user_id::text, expires_at, created_at
             FROM social.connection_requests
            WHERE (requester_user_id = $1 OR recipient_user_id = $1) AND status = 'pending' AND expires_at > now()
            ORDER BY created_at DESC LIMIT 100`,
          [userId],
        )
      ).rows;
      const others = rows.map((r) =>
        Number(r.requester_user_id) === userId ? Number(r.recipient_user_id) : Number(r.requester_user_id),
      );
      const names = await getUsernames(durable, others);
      const incoming: RequestListItem[] = [];
      const outgoing: RequestListItem[] = [];
      for (const [i, r] of rows.entries()) {
        const other = others[i] as number;
        if (await isBlockedEitherWayDurable(durable, userId, other)) continue; // never shown while blocked
        const item = {
          ref: r.public_ref,
          username: names.get(other) ?? '',
          createdAt: r.created_at.toISOString(),
          expiresAt: r.expires_at.toISOString(),
        };
        (Number(r.recipient_user_id) === userId ? incoming : outgoing).push(item);
      }
      return { incoming, outgoing };
    },

    /**
     * Deletes, in one bounded batch, requests that were resolved more than `retentionDays` ago (OD-20: 90 days), with their
     * events. A pending request is never deleted. Returns how many were deleted; call again until it returns 0.
     */
    async purgeResolved(retentionDays: number, batch: number): Promise<number> {
      const r = await durable.query(
        `DELETE FROM social.connection_requests WHERE request_id IN (
           SELECT request_id FROM social.connection_requests
            WHERE status <> 'pending' AND resolved_at IS NOT NULL
              AND resolved_at < now() - make_interval(days => $1)
            ORDER BY resolved_at LIMIT $2)`,
        [retentionDays, batch],
      );
      return r.rowCount ?? 0;
    },

    /** The Request Expiry Job: pending requests past their expiry end as `expired`; the requester is told. */
    async expireDue(limit = 200): Promise<number> {
      const rows = (
        await durable.query<RequestRow>(
          `UPDATE social.connection_requests SET status = 'expired', resolved_at = now(), row_version = row_version + 1
            WHERE request_id IN (SELECT request_id FROM social.connection_requests WHERE status = 'pending' AND expires_at <= now()
                                  ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED)
        RETURNING request_id::text, public_ref, requester_user_id::text, recipient_user_id::text, expires_at, created_at`,
          [limit],
        )
      ).rows;
      for (const r of rows) {
        await durable.query(
          "INSERT INTO social.connection_request_events (request_id, event_type, actor_user_id) VALUES ($1, 'expired', NULL)",
          [r.request_id],
        );
        await publish(Number(r.requester_user_id), 'request.updated', { ref: r.public_ref, status: 'expired' });
      }
      return rows.length;
    },

    /** A block: pending requests between the two end silently, in both directions, and nobody is told (AD-14). */
    async cancelBetween(a: number, b: number): Promise<number> {
      const rows = await durable.transaction(async (tx) => {
        await lockParticipants(tx, a, b);
        const out: RequestRow[] = [];
        const r = await resolve(
          tx,
          'pair_low_user_id = $1 AND pair_high_user_id = $2',
          [Math.min(a, b), Math.max(a, b)],
          'cancelled',
          null,
        );
        if (r) out.push(r);
        return out;
      });
      return rows.length;
    },

    /** A revoked session withdraws only the requests it sent (D4): their call could no longer have an owner. */
    async cancelSentBySession(userId: number, sessionId: string): Promise<number> {
      const res = await durable.query<{ request_id: string }>(
        `UPDATE social.connection_requests SET status = 'cancelled', resolved_at = now(), row_version = row_version + 1
          WHERE status = 'pending' AND requester_user_id = $1 AND requester_session = $2 RETURNING request_id::text`,
        [userId, sessionId],
      );
      for (const r of res.rows) {
        await durable.query(
          "INSERT INTO social.connection_request_events (request_id, event_type, actor_user_id) VALUES ($1, 'cancelled', NULL)",
          [r.request_id],
        );
      }
      return res.rows.length;
    },

    /** Deletion, sanction or purge of a user: every pending request they are part of ends silently. */
    async cancelAllOf(userId: number): Promise<number> {
      const res = await durable.query<{ request_id: string }>(
        `UPDATE social.connection_requests SET status = 'cancelled', resolved_at = now(), row_version = row_version + 1
          WHERE status = 'pending' AND (requester_user_id = $1 OR recipient_user_id = $1) RETURNING request_id::text`,
        [userId],
      );
      for (const r of res.rows) {
        await durable.query(
          "INSERT INTO social.connection_request_events (request_id, event_type, actor_user_id) VALUES ($1, 'cancelled', NULL)",
          [r.request_id],
        );
      }
      return res.rows.length;
    },
  };
  return service;
}

/** Account purge: removes every request the user is part of (their events cascade). */
export async function purgeRequestsOf(tx: Queryable, userId: number): Promise<void> {
  await tx.query('DELETE FROM social.connection_requests WHERE requester_user_id = $1 OR recipient_user_id = $1', [
    userId,
  ]);
}

export type ConnectionRequests = ReturnType<typeof createConnectionRequests>;
