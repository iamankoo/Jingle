/**
 * Call Orchestrator core (Phase 6, task 6.1; AD-06, AD-07, AD-08; database-design.md section 8).
 *
 * Participant state is DERIVED from PostgreSQL rows, never stored separately:
 *   IDLE (no search, no reservation), QUEUED (a match_searches row, owned by Matchmaking),
 *   RESERVED / IN_CALL (a match_reservations row whose match is `connecting` / `active`).
 *
 * The reservation is ONE PostgreSQL transaction: it locks both users (participation locks, ascending id), re-reads
 * account state, blocks and sanctions from PostgreSQL, lets the caller claim its own rows (searches or the request)
 * in the same transaction, then inserts the match and the two mutual reservations. The unique index on
 * match_reservations.user_id is the final guard: a participant can never hold two reservations, whatever the number
 * of workers (AD-23). Valkey only holds hints (call:active, reservation hints) and is repaired from PostgreSQL.
 *
 * Nothing about a call's content is stored: no chat, signaling or media, no history. Ending a call DELETES its rows.
 */
import type { DurableStore, Queryable } from '../../infra/durable/durable-store.js';
import { CHANNELS, type DeliveryMessage, type EventBus } from '../../infra/bus/event-bus.js';
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import type { Logger } from '../../observability/logger.js';
import { guestUsernames, identityFacts, type ReferenceService } from '../identity-access/index.js';
import { iceConfigFor, NO_ICE, type IceConfig, type IceSettings } from './ice.js';
import { getUsernames } from '../profile-preferences/index.js';
import { isMatchmakingRestrictedIn } from '../safety-policy/index.js';
import { isBlockedEitherWayDurable, lockParticipants } from '../social-graph/index.js';

export type ParticipantState = 'RESERVED' | 'IN_CALL';
export type CallOrigin = 'matchmaking' | 'connection_request';
/** Reasons sent to clients are neutral: enforcement (block, sanction, deletion) always reads `ended`. */
export type CallEndReason = 'connect_timeout' | 'left' | 'next' | 'peer_left' | 'ended' | 'media_failed';

export type ReservationFailure = 'inactive' | 'blocked' | 'restricted' | 'not_available' | 'conflict';
export class ReservationError extends Error {
  override readonly name = 'ReservationError';
  constructor(readonly reason: ReservationFailure) {
    super(reason);
  }
}

/** All provisional (Phases.md section 6, OD-06). */
export interface CallSettings {
  /** The connection-establishment timeout: a reserved call that never reports connected ends. */
  readonly connectTimeoutMs: number;
  /** Extended while a participant holds a live connection; the backstop of a vanished pair. */
  readonly livenessMs: number;
  /** TTL of the Valkey hints of a live call. */
  readonly hintTtlMs: number;
}
export const DEFAULT_CALL_SETTINGS: CallSettings = { connectTimeoutMs: 30_000, livenessMs: 60_000, hintTtlMs: 120_000 };

export interface ReserveInput {
  readonly a: number;
  readonly b: number;
  readonly origin: CallOrigin;
  /**
   * Runs inside the reservation transaction, after the participation locks and the re-checks. The caller verifies
   * its own expectations (a search with the expected row_version, a pending request) and consumes its rows. It throws
   * `ReservationError('not_available')` when an expectation fails: nothing is then reserved.
   */
  readonly claim: (tx: Queryable) => Promise<ReadonlyMap<number, Owner> | undefined>;
}

/** The tab and login session that own one participant's side of a call (OD-17). */
export interface Owner {
  readonly page: string | null;
  readonly session: string | null;
}

export interface Reserved {
  readonly matchId: string;
  readonly lowUserId: number;
  readonly highUserId: number;
  /** user id -> the reference that user uses to refer to the peer. */
  readonly refs: ReadonlyMap<number, string>;
  readonly owners: ReadonlyMap<number, Owner>;
}

export interface LiveCall {
  readonly matchId: string;
  readonly state: 'connecting' | 'active';
  readonly peerUserId: number;
  readonly lowUserId: number;
  readonly highUserId: number;
  /** Null until known: nothing is then restricted to one tab. */
  readonly ownerPage: string | null;
  readonly ownerSession: string | null;
  readonly peerPage: string | null;
}

export interface CallDeps {
  readonly durable: DurableStore;
  readonly ephemeral: EphemeralStore;
  readonly bus: EventBus;
  readonly logger: Logger;
  readonly settings?: CallSettings;
  /** ICE servers and TURN credentials delivered in `match.found` (Phase 7). */
  readonly ice?: IceSettings;
  /** Issues the Recent Users entries at the end of a call that was active (Phase 7). */
  readonly references?: ReferenceService;
  /** Called after a call's rows are gone, so call-scoped state of other modules (chat) is destroyed. */
  readonly onEnded?: (matchId: string) => Promise<void>;
  readonly metrics?: {
    readonly reservation: (outcome: ReservationFailure | 'ok') => void;
    /** `connectedSeconds` is set when the call had connected: its length, for the aggregate call statistics (OD-29). */
    readonly callEnded: (reason: CallEndReason, connectedSeconds?: number) => void;
    readonly signal?: (kind: string, outcome: 'relayed' | 'rejected') => void;
    readonly connectSeconds?: (seconds: number) => void;
  };
}

export const callActiveKey = (matchId: string) => `call:active:${matchId}`;
export const reservationHintKey = (userId: number) => `match:reservation:user:${userId}`;

/** How a participant's call ended, kept briefly so that a client which missed `call.ended` can recover it. */
export const callEndedKey = (matchId: string, userId: number) => `call:ended:${matchId}:${userId}`;
const ENDED_TTL_MS = 10 * 60_000;
const HINT_RETRY_MS = 5_000;
const CALL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createCallOrchestrator(deps: CallDeps) {
  const { durable, ephemeral, bus, logger } = deps;
  const settings = deps.settings ?? DEFAULT_CALL_SETTINGS;
  const ice = deps.ice ?? NO_ICE;
  const RECENT_TTL_MS = 6 * 60 * 60 * 1000; // a page session: the references die with it

  /** A call ended but its hints could not be removed: try again while they can still exist. */
  const retryHints = (userIds: readonly number[], until: number): void => {
    setTimeout(() => {
      void service.reconcileHints(userIds).catch(() => {
        if (Date.now() < until) retryHints(userIds, until);
      });
    }, HINT_RETRY_MS).unref();
  };

  const publish = async (userId: number, message: DeliveryMessage): Promise<void> => {
    try {
      await bus.publish(CHANNELS.deliverUser(userId), JSON.stringify(message));
    } catch (error) {
      logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'call delivery failed');
    }
  };

  /** A call-scoped event: only the owning tab gets it; `elsewhere` is what the other tabs are told instead. */
  const publishCall = (
    userId: number,
    page: string | null | undefined,
    name: string,
    data: Record<string, unknown>,
    elsewhere?: boolean,
  ): Promise<void> =>
    publish(userId, {
      t: 'event',
      name,
      data,
      ...(page ? { page, ...(elsewhere === undefined ? {} : { elsewhere }) } : {}),
    });

  async function usernamesOf(ids: readonly number[]): Promise<Map<number, string>> {
    const names = await getUsernames(durable, ids);
    const missing = ids.filter((id) => !names.has(id));
    if (missing.length > 0) for (const [id, name] of await guestUsernames(durable, missing)) names.set(id, name);
    return names;
  }

  /** Which of these can be saved: registered identities. A failed lookup offers no Save rather than a failing one. */
  async function registeredOf(ids: readonly number[]): Promise<Set<number>> {
    const facts = await identityFacts(durable, [...ids]).catch(() => null);
    return new Set(ids.filter((id) => facts?.get(id)?.kind === 'registered'));
  }

  /** The `match.found` payload of one participant (also what a reconnecting client is given again). */
  const foundData = (matchId: string, offerer: boolean, peerName: string, ref: string): Record<string, unknown> => ({
    callId: matchId,
    // Deterministic roles: the lower id offers (never chosen by the client).
    role: offerer ? 'offerer' : 'answerer',
    peer: { username: peerName, ref },
    ice: iceConfigFor(ice, { callId: matchId, participantRef: ref, now: Date.now() }),
  });

  async function afterReserve(r: Reserved): Promise<void> {
    try {
      const deadline = Date.now() + settings.connectTimeoutMs;
      await ephemeral.setWithTtl(
        callActiveKey(r.matchId),
        JSON.stringify({ state: 'connecting', users: [r.lowUserId, r.highUserId], deadline }),
        settings.hintTtlMs,
      );
      for (const id of [r.lowUserId, r.highUserId]) {
        await ephemeral.setWithTtl(reservationHintKey(id), r.matchId, settings.hintTtlMs);
      }
    } catch (error) {
      logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'call hints not written'); // PostgreSQL decides
    }
    const names = await usernamesOf([r.lowUserId, r.highUserId]).catch(() => new Map<number, string>());
    for (const [self, peer] of [
      [r.lowUserId, r.highUserId],
      [r.highUserId, r.lowUserId],
    ] as const) {
      await publishCall(
        self,
        r.owners.get(self)?.page,
        'match.found',
        foundData(r.matchId, self === r.lowUserId, names.get(peer) ?? '', r.refs.get(self) ?? ''),
        true,
      );
    }
  }

  const service = {
    settings,

    /** The user's reservation or active call, from PostgreSQL. */
    async liveCallOf(db: Queryable, userId: number): Promise<LiveCall | null> {
      const row = (
        await db.query<{
          match_id: string;
          state: 'connecting' | 'active';
          peer: string;
          low: string;
          high: string;
          owner_page: string | null;
          owner_session: string | null;
          peer_page: string | null;
        }>(
          `SELECT r.match_id, m.state, r.peer_user_id AS peer, m.low_user_id AS low, m.high_user_id AS high,
                  r.owner_page, r.owner_session, p.owner_page AS peer_page
             FROM matching.match_reservations r JOIN matching.matches m USING (match_id)
             JOIN matching.match_reservations p ON p.match_id = r.match_id AND p.user_id = r.peer_user_id
            WHERE r.user_id = $1`,
          [userId],
        )
      ).rows[0];
      return row
        ? {
            matchId: row.match_id,
            state: row.state,
            peerUserId: Number(row.peer),
            lowUserId: Number(row.low),
            highUserId: Number(row.high),
            ownerPage: row.owner_page,
            ownerSession: row.owner_session,
            peerPage: row.peer_page,
          }
        : null;
    },

    /** RESERVED or IN_CALL, or null when the user holds no reservation. */
    async reservationState(db: Queryable, userId: number): Promise<ParticipantState | null> {
      const call = await service.liveCallOf(db, userId);
      return call === null ? null : call.state === 'active' ? 'IN_CALL' : 'RESERVED';
    },

    /**
     * The atomic dual reservation. Throws ReservationError (nothing changed) or returns the new match.
     * Hard constraints are re-checked here from PostgreSQL, under the locks (AD-08).
     */
    async reserve(input: ReserveInput): Promise<Reserved> {
      if (input.a === input.b) throw new ReservationError('conflict'); // no self-matching
      const low = Math.min(input.a, input.b);
      const high = Math.max(input.a, input.b);
      let reserved: Reserved;
      try {
        reserved = await durable.transaction(async (tx) => {
          await lockParticipants(tx, low, high);
          const facts = await identityFacts(tx, [low, high]);
          for (const id of [low, high]) {
            if (facts.get(id)?.status !== 'active') throw new ReservationError('inactive');
          }
          if (await isBlockedEitherWayDurable(tx, low, high)) throw new ReservationError('blocked');
          for (const id of [low, high]) {
            if (await isMatchmakingRestrictedIn(tx, id)) throw new ReservationError('restricted');
          }
          const busy = await tx.query('SELECT 1 FROM matching.match_reservations WHERE user_id = ANY($1::bigint[])', [
            [low, high],
          ]);
          if ((busy.rowCount ?? 0) > 0) throw new ReservationError('not_available');
          const owners = (await input.claim(tx)) ?? new Map<number, Owner>();
          const matchRow = (
            await tx.query<{ match_id: string }>(
              `INSERT INTO matching.matches (origin, low_user_id, high_user_id, connect_deadline_at, liveness_deadline_at)
               VALUES ($1, $2, $3, now() + ($4 || ' milliseconds')::interval, now() + ($5 || ' milliseconds')::interval)
               RETURNING match_id`,
              [input.origin, low, high, String(settings.connectTimeoutMs), String(settings.livenessMs)],
            )
          ).rows[0];
          if (!matchRow) throw new ReservationError('conflict');
          const match = matchRow.match_id;
          const rows = (
            await tx.query<{ user_id: string; participant_ref: string }>(
              `INSERT INTO matching.match_reservations (match_id, user_id, peer_user_id, owner_page, owner_session)
               VALUES ($1, $2, $3, $4, $5), ($1, $3, $2, $6, $7) RETURNING user_id, participant_ref`,
              [
                match,
                low,
                high,
                owners.get(low)?.page ?? null,
                owners.get(low)?.session ?? null,
                owners.get(high)?.page ?? null,
                owners.get(high)?.session ?? null,
              ],
            )
          ).rows;
          await tx.query(
            `INSERT INTO matching.match_events (match_id, user_id, event_type) VALUES ($1, NULL, 'reserved')`,
            [match],
          );
          return {
            matchId: match,
            lowUserId: low,
            highUserId: high,
            refs: new Map(rows.map((r) => [Number(r.user_id), r.participant_ref])),
            owners,
          };
        });
      } catch (error) {
        const reason =
          error instanceof ReservationError
            ? error.reason
            : /uq_match_reservations_user|uq_match_reservations_peer|deadlock|lock timeout|could not serialize/i.test(
                  `${(error as { constraint?: string }).constraint ?? ''} ${(error as Error).message}`,
                )
              ? 'conflict'
              : null;
        if (reason === null) throw error;
        deps.metrics?.reservation(reason);
        throw error instanceof ReservationError ? error : new ReservationError(reason);
      }
      deps.metrics?.reservation('ok');
      await afterReserve(reserved);
      return reserved;
    },

    /**
     * Ends a call and DELETES its rows (idempotent: false when there is no such match). `actor` is the participant who
     * left, if any: the actor hears `left`, the peer `peer_left`; every other reason is delivered as given.
     */
    async endCall(matchId: string, reason: CallEndReason, actor?: number): Promise<boolean> {
      const ended = await durable.transaction(async (tx) => {
        const row = (
          await tx.query<{ low: string; high: string; was_active: boolean; seconds: number | null }>(
            `SELECT low_user_id AS low, high_user_id AS high, activated_at IS NOT NULL AS was_active,
                    floor(extract(epoch FROM now() - activated_at))::int AS seconds
               FROM matching.matches WHERE match_id = $1`,
            [matchId],
          )
        ).rows[0];
        if (!row) return null;
        const low = Number(row.low);
        const high = Number(row.high);
        await lockParticipants(tx, low, high);
        const parts = (
          await tx.query<{ user_id: string; owner_page: string | null; participant_ref: string }>(
            'SELECT user_id::text, owner_page, participant_ref FROM matching.match_reservations WHERE match_id = $1',
            [matchId],
          )
        ).rows;
        const pages = new Map(parts.map((r) => [Number(r.user_id), r.owner_page]));
        const refs = parts.map((r) => ({ userId: Number(r.user_id), ref: r.participant_ref }));
        const deleted = await tx.query('DELETE FROM matching.matches WHERE match_id = $1', [matchId]);
        return (deleted.rowCount ?? 0) > 0
          ? { low, high, wasActive: row.was_active, seconds: row.seconds, pages, refs }
          : null;
      });
      if (ended === null) return false;
      deps.metrics?.callEnded(reason, ended.wasActive ? Math.max(0, ended.seconds ?? 0) : undefined);
      // A report must stay possible after the other person has gone: each participant's reference to the other is
      // kept, unreadable to clients, for as long as a recent entry would live. Nothing else about the call is kept.
      for (const p of ended.refs) {
        const peer = p.userId === ended.low ? ended.high : ended.low;
        await ephemeral
          .setWithTtl(`social:reportref:${p.ref}`, `${p.userId}:${peer}`, RECENT_TTL_MS)
          .catch(() => logger.warn('report reference not kept'));
      }
      try {
        await ephemeral.del(callActiveKey(matchId), reservationHintKey(ended.low), reservationHintKey(ended.high));
      } catch (error) {
        logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'call hints not removed'); // TTL bounds them
        retryHints([ended.low, ended.high], Date.now() + settings.hintTtlMs);
      }
      await deps.onEnded?.(matchId).catch((error: unknown) => {
        logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'call-scoped cleanup failed'); // TTLs bound it
      });
      // Recent Users (task 7.10): only for a call that reached ACTIVE and ended by a participant (never by enforcement,
      // which is delivered as the neutral `ended`), so a block cannot be inferred from a missing or present entry.
      const wantsRecent =
        ended.wasActive &&
        (reason === 'left' || reason === 'next' || reason === 'peer_left' || reason === 'media_failed');
      const names = wantsRecent
        ? await usernamesOf([ended.low, ended.high]).catch((error: unknown) => {
            // Without the names no Recent Users entry can be issued: say so (Phase 9.4: a silent gap was suspected in J13).
            logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'recent entry names unavailable');
            return new Map<number, string>();
          })
        : null;
      const saveable = wantsRecent ? await registeredOf([ended.low, ended.high]) : new Set<number>();
      for (const [id, peer] of [
        [ended.low, ended.high],
        [ended.high, ended.low],
      ] as const) {
        const own: CallEndReason =
          actor === undefined ? reason : id === actor ? (reason === 'next' ? 'next' : 'left') : 'peer_left';
        const data: Record<string, unknown> = { callId: matchId, reason: own };
        const peerName = names?.get(peer);
        let recentRef: string | undefined;
        if (deps.references && peerName) {
          try {
            const ref = await deps.references.issue({
              scope: 'recent-entry',
              viewer: `user:${id}`,
              target: String(peer),
              ttlMs: RECENT_TTL_MS,
              page: ended.pages.get(id) ?? undefined,
            });
            data['recent'] = { ref, username: peerName, saveable: saveable.has(peer) };
            recentRef = ref;
          } catch (error) {
            logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'recent entry not issued');
          }
        }
        try {
          await ephemeral.setWithTtl(
            callEndedKey(matchId, id),
            JSON.stringify({ reason: own, page: ended.pages.get(id), ...(recentRef ? { ref: recentRef, peer } : {}) }),
            ENDED_TTL_MS,
          );
        } catch (error) {
          logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'call outcome not kept');
        }
        await publishCall(id, ended.pages.get(id), 'call.ended', data, false);
      }
      return true;
    },

    /** The current call of a user as `match.found` described it, for a client that may have missed it. */
    async matchOf(userId: number, call: LiveCall): Promise<Record<string, unknown> | null> {
      const ref = (
        await durable.query<{ participant_ref: string }>(
          'SELECT participant_ref FROM matching.match_reservations WHERE match_id = $1 AND user_id = $2',
          [call.matchId, userId],
        )
      ).rows[0]?.participant_ref;
      if (ref === undefined) return null;
      const name = (await usernamesOf([call.peerUserId])).get(call.peerUserId) ?? '';
      return foundData(call.matchId, userId === call.lowUserId, name, ref);
    },

    /** How the named call ended for this user, or null (still live, unknown, foreign or long ago). */
    async endedCallOf(userId: number, callId: unknown, page: string): Promise<Record<string, unknown> | null> {
      if (typeof callId !== 'string' || !CALL_ID_RE.test(callId)) return null;
      const raw = await ephemeral.get(callEndedKey(callId, userId));
      if (raw === null) return null;
      const kept = JSON.parse(raw) as { reason: string; page?: string | null; ref?: string; peer?: number };
      if (kept.page && kept.page !== page) return null; // another tab's call
      const name = kept.peer === undefined ? undefined : (await usernamesOf([kept.peer])).get(kept.peer);
      return {
        callId,
        reason: kept.reason,
        ...(kept.ref && name && kept.peer !== undefined
          ? { recent: { ref: kept.ref, username: name, saveable: (await registeredOf([kept.peer])).has(kept.peer) } }
          : {}),
      };
    },

    /** Ends whatever call the user is in (their own `call.end`, enforcement, a vanished user). */
    async endCallOf(userId: number, reason: CallEndReason, actor?: number): Promise<boolean> {
      const call = await service.liveCallOf(durable, userId);
      return call === null ? false : service.endCall(call.matchId, reason, actor);
    },

    /** True unless another tab of this user owns their current call. */
    async holds(userId: number, page: string): Promise<boolean> {
      const call = await service.liveCallOf(durable, userId);
      return call === null || call.ownerPage === null || call.ownerPage === page;
    },

    /** A revoked session ends only the call it owns (D4); other sessions of the identity keep theirs. */
    async endCallOfSession(userId: number, sessionId: string, reason: CallEndReason): Promise<boolean> {
      const call = await service.liveCallOf(durable, userId);
      if (call === null || (call.ownerSession !== null && call.ownerSession !== sessionId)) return false;
      return service.endCall(call.matchId, reason);
    },

    /** Ends the call two users share, if any (a block between them). */
    async endCallBetween(a: number, b: number, reason: CallEndReason): Promise<boolean> {
      const call = await service.liveCallOf(durable, a);
      return call !== null && call.peerUserId === b ? service.endCall(call.matchId, reason) : false;
    },

    /** `connecting` calls past their deadline end with `connect_timeout`. Returns how many ended. */
    async sweepConnectTimeouts(limit = 100): Promise<number> {
      const due = (
        await durable.query<{ match_id: string }>(
          `SELECT match_id FROM matching.matches WHERE state = 'connecting' AND connect_deadline_at < now()
            ORDER BY connect_deadline_at LIMIT $1`,
          [limit],
        )
      ).rows;
      let n = 0;
      for (const { match_id } of due) if (await service.endCall(match_id, 'connect_timeout')) n += 1;
      return n;
    },

    /**
     * The liveness backstop: a match past its liveness deadline ends unless a participant still holds a live
     * connection, in which case the deadline is extended. Works without Valkey being asked about the match itself.
     */
    async sweepLiveness(isConnected: (userId: number) => Promise<boolean>, limit = 100): Promise<number> {
      const due = (
        await durable.query<{ match_id: string; low: string; high: string }>(
          `SELECT match_id, low_user_id AS low, high_user_id AS high FROM matching.matches
            WHERE liveness_deadline_at < now() ORDER BY liveness_deadline_at LIMIT $1`,
          [limit],
        )
      ).rows;
      let ended = 0;
      for (const m of due) {
        const live = (await isConnected(Number(m.low))) || (await isConnected(Number(m.high)));
        if (live) {
          await durable.query(
            `UPDATE matching.matches SET liveness_deadline_at = now() + ($2 || ' milliseconds')::interval WHERE match_id = $1`,
            [m.match_id, String(settings.livenessMs)],
          );
        } else if (await service.endCall(m.match_id, 'ended')) ended += 1;
      }
      return ended;
    },

    /** Records which tab holds the media of this participant (a reload is a different page session). */
    async bindPage(userId: number, matchId: string, page: string): Promise<void> {
      await durable.query(
        'UPDATE matching.match_reservations SET owner_page = $3 WHERE match_id = $1 AND user_id = $2',
        [matchId, userId, page],
      );
    },

    /** The same, only when no tab owns it yet: ownership never moves from one tab to another. */
    async claimPage(userId: number, matchId: string, page: string): Promise<void> {
      await durable.query(
        `UPDATE matching.match_reservations SET owner_page = $3
          WHERE match_id = $1 AND user_id = $2 AND owner_page IS NULL`,
        [matchId, userId, page],
      );
    },

    /**
     * The tab that owned a participant's call has closed. When it is still gone (`stillLive` false: the presence grace
     * has passed and the page did not resume) the call ends, whether it was connecting or active: the media lives in
     * that page. Another tab of the same user, or a reload of the page, does not keep the call alive.
     */
    async endIfPageGone(userId: number, page: string, stillLive: () => Promise<boolean>): Promise<boolean> {
      const call = await service.liveCallOf(durable, userId);
      if (call === null || call.ownerPage !== page) return false;
      if (await stillLive()) return false;
      return service.endCall(call.matchId, 'left', userId);
    },

    /** The matches of users whose connections are gone (the presence sweep reports them): ended at once. */
    async endCallsOfGoneUsers(userIds: readonly number[]): Promise<number> {
      let n = 0;
      // A vanished user left the call (their tab closed or their connection ended). Ending it as the neutral `ended` made the
      // partner's Recent Users entry depend on a race with the page-gone handler (J13 flake, Phase 9.6): the same event now
      // always ends as `left` by that user, so the partner gets `peer_left` and the entry. A call that never became active
      // still issues no entry (`wasActive`).
      for (const id of userIds) if (await service.endCallOf(id, 'left', id)) n += 1;
      return n;
    },

    /** A participant reports that the media connection is established (Phase 7 drives this; idempotent). */
    async markConnected(
      userId: number,
      matchId: string,
      idempotencyKey?: string,
    ): Promise<{ readonly result: 'ok' | 'unknown'; readonly activated: boolean }> {
      const out = await durable.transaction(async (tx) => {
        const res = await tx.query<{ low: string; high: string }>(
          `SELECT m.low_user_id AS low, m.high_user_id AS high FROM matching.matches m
             JOIN matching.match_reservations r USING (match_id) WHERE m.match_id = $1 AND r.user_id = $2`,
          [matchId, userId],
        );
        const row = res.rows[0];
        if (!row) return { result: 'unknown' as const, activated: false, low: 0, high: 0 };
        await lockParticipants(tx, Number(row.low), Number(row.high));
        await tx.query(
          'UPDATE matching.match_reservations SET connected_at = COALESCE(connected_at, now()) WHERE match_id = $1 AND user_id = $2',
          [matchId, userId],
        );
        if (idempotencyKey !== undefined) {
          await tx.query(
            `INSERT INTO matching.match_events (match_id, user_id, event_type, idempotency_key)
             VALUES ($1, $2, 'participant_connected', $3) ON CONFLICT DO NOTHING`,
            [matchId, userId, idempotencyKey],
          );
        }
        const both = await tx.query(
          'SELECT 1 FROM matching.match_reservations WHERE match_id = $1 AND connected_at IS NULL',
          [matchId],
        );
        let activated = false;
        if ((both.rowCount ?? 0) === 0) {
          const up = await tx.query(
            `UPDATE matching.matches SET state = 'active', activated_at = COALESCE(activated_at, now()),
                    row_version = row_version + 1 WHERE match_id = $1 AND state = 'connecting'`,
            [matchId],
          );
          activated = (up.rowCount ?? 0) > 0;
        }
        return { result: 'ok' as const, activated, low: Number(row.low), high: Number(row.high) };
      });
      if (out.activated) {
        for (const id of [out.low, out.high]) {
          const own = await service.liveCallOf(durable, id);
          await publishCall(id, own?.ownerPage, 'call.active', { callId: matchId });
        }
      }
      return { result: out.result, activated: out.activated };
    },

    // ------------------------------------------------------------------------------ signaling (task 7.1)

    /**
     * The participant's view of the call named by the client, or null for an unknown, foreign or ended call. The peer
     * is ALWAYS derived from the call record, never from anything the client sends (AD-09).
     */
    async participantOf(userId: number, callId: string): Promise<(LiveCall & { readonly offerer: boolean }) | null> {
      const call = await service.liveCallOf(durable, userId);
      if (call === null || call.matchId !== callId) return null;
      return { ...call, offerer: userId === call.lowUserId };
    },

    /**
     * Relays `signal.offer`, `signal.answer` or `signal.ice_candidate` to the other participant. The payload is passed
     * through untouched (it is validated by the caller) and is never logged. Roles are enforced: only the offerer sends an
     * offer and only the answerer an answer. Returns false (dropped) for anything else.
     */
    async relaySignal(
      userId: number,
      kind: 'offer' | 'answer' | 'ice_candidate',
      callId: string,
      payload: Record<string, unknown>,
    ): Promise<boolean> {
      const me = await service.participantOf(userId, callId);
      const allowed = me !== null && (kind === 'ice_candidate' || (kind === 'offer' ? me.offerer : !me.offerer));
      deps.metrics?.signal?.(kind, allowed ? 'relayed' : 'rejected');
      if (!allowed || me === null) return false;
      await publishCall(me.peerUserId, me.peerPage, `signal.${kind}`, { callId, ...payload });
      return true;
    },

    /** `call.media_state`: camera and microphone switches are told to the peer (never the other way round). */
    async relayMediaState(
      userId: number,
      callId: string,
      state: { cameraOn: boolean; micOn: boolean; videoPaused?: boolean },
    ): Promise<boolean> {
      const me = await service.participantOf(userId, callId);
      if (me === null) return false;
      await publishCall(me.peerUserId, me.peerPage, 'call.peer_media_state', { callId, ...state });
      return true;
    },

    /**
     * The other participant of the caller's CURRENT call, named by the call-participant reference the caller was given in
     * `match.found` (the block button inside a call). Bound to the caller: another user's reference resolves to nothing.
     */
    async peerOfRef(userId: number, ref: string): Promise<number | null> {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)) return null;
      const row = (
        await durable.query<{ peer: string }>(
          'SELECT peer_user_id::text AS peer FROM matching.match_reservations WHERE participant_ref = $1 AND user_id = $2',
          [ref, userId],
        )
      ).rows[0];
      return row ? Number(row.peer) : null;
    },

    /** The person a participant reference pointed to, during the call or after it ended. For reports only. */
    async reportablePeer(userId: number, ref: string): Promise<number | null> {
      const live = await service.peerOfRef(userId, ref);
      if (live !== null) return live;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)) return null;
      const [owner, peer] = ((await ephemeral.get(`social:reportref:${ref.toLowerCase()}`)) ?? '').split(':');
      return Number(owner) === userId && peer !== undefined ? Number(peer) : null;
    },

    /** Fresh TURN credentials for a long call, over call-scoped signaling (a participant of that call only). */
    async refreshIce(userId: number, callId: string): Promise<IceConfig | null> {
      const me = await service.participantOf(userId, callId);
      if (me === null) return null;
      const ref = (
        await durable.query<{ participant_ref: string }>(
          'SELECT participant_ref FROM matching.match_reservations WHERE match_id = $1 AND user_id = $2',
          [callId, userId],
        )
      ).rows[0]?.participant_ref;
      return iceConfigFor(ice, { callId, participantRef: ref ?? '', now: Date.now() });
    },

    /**
     * Reconciliation (task 6.11): Valkey call hints whose match no longer exists are deleted; the answer is always
     * PostgreSQL's. Returns how many hints were removed.
     */
    async reconcileHints(userIds: readonly number[]): Promise<number> {
      let removed = 0;
      for (const id of userIds) {
        const hint = await ephemeral.get(reservationHintKey(id));
        if (hint === null) continue;
        const call = await service.liveCallOf(durable, id);
        if (call === null || call.matchId !== hint) {
          await ephemeral.del(reservationHintKey(id), callActiveKey(hint));
          removed += 1;
        }
      }
      return removed;
    },
  };
  return service;
}

/** Account purge: removes every match the user is part of (reservations and events cascade). */
export async function purgeCallsOf(tx: Queryable, userId: number): Promise<void> {
  await tx.query('DELETE FROM matching.matches WHERE low_user_id = $1 OR high_user_id = $1', [userId]);
}

export type CallOrchestrator = ReturnType<typeof createCallOrchestrator>;

/** Aggregate figures of the calls that exist now, for staff monitoring: counts and durations only. */
export async function callStats(
  db: Queryable,
): Promise<{ connecting: number; active: number; longestActiveS: number }> {
  const r = (
    await db.query<{ connecting: string; active: string; longest: string | null }>(
      `SELECT count(*) FILTER (WHERE state = 'connecting')::text AS connecting,
              count(*) FILTER (WHERE state = 'active')::text AS active,
              floor(extract(epoch FROM now() - min(activated_at)))::text AS longest
         FROM matching.matches`,
    )
  ).rows[0];
  return {
    connecting: Number(r?.connecting ?? 0),
    active: Number(r?.active ?? 0),
    longestActiveS: Number(r?.longest ?? 0),
  };
}
