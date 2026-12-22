/**
 * Matchmaking (Phase 6, tasks 6.2 to 6.8; matchmaking.md). Queue admission, the worker pass, the Relaxation
 * Scheduler, delivery of queue events, liveness cleanup and enforcement.
 *
 * Matchmaking never writes participant state (the Call Orchestrator owns reservations). Safety comes only from the
 * atomic reservation (AD-23): any number of workers may run any pass, and a pair is reserved at most once.
 * Privacy: no event carries queue contents, counts or another user's attributes; a blocked pair simply never matches.
 */
import type { DurableStore, Queryable } from '../../infra/durable/durable-store.js';
import { CHANNELS, type DeliveryMessage, type EventBus } from '../../infra/bus/event-bus.js';
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import type { Logger } from '../../observability/logger.js';
import { ReservationError, type CallOrchestrator } from '../call-orchestrator/index.js';
import { identityFacts } from '../identity-access/index.js';
import {
  DEFAULT_MATCHMAKING_PREFERENCES,
  keywordKey,
  validateKeywords,
  validateMatchmaking,
  ValidationError,
  type MatchmakingPreferences,
} from '../profile-preferences/index.js';
import { isMatchmakingRestrictedIn } from '../safety-policy/index.js';
import { lockParticipants, type SocialService } from '../social-graph/index.js';
import {
  createQueueStore,
  DEFAULT_QUEUE_SETTINGS,
  type IndexHash,
  type QueueSettings,
  type QueueStore,
  type StoredEntry,
} from './queue.js';
import {
  DEFAULT_SCORING,
  mutualScore,
  pairKey,
  tierEligible,
  type Gender,
  type QueueEntry,
  type ScoringSettings,
} from './scoring.js';

export type JoinErrorCode = 'invalid' | 'restricted' | 'inactive' | 'in_call' | 'other_tab' | 'unavailable';
export class JoinError extends Error {
  override readonly name = 'JoinError';
  constructor(
    readonly code: JoinErrorCode,
    readonly fields?: Readonly<Record<string, string>>,
  ) {
    super(code);
  }
}

/** All provisional (OD-06): see Phases.md, Phase 6, section H. */
export interface MatchmakingSettings {
  readonly scoring: ScoringSettings;
  readonly queue: QueueSettings;
  /** The immediately previous partner is excluded for this long (rematch cooldown). */
  readonly rematchCooldownMs: number;
  /** Seekers handled per pass. */
  readonly batchSize: number;
  /** Candidates tried per seeker before moving on. */
  readonly attemptsPerSeeker: number;
  /** Search liveness deadline, extended while the user holds a live connection. */
  readonly livenessMs: number;
  /** A normalized keyword that may not be used (the hook managed in Phase 8, OD-32). */
  readonly isKeywordBlocked: (normalizedKey: string) => boolean;
  /** The emergency pause of Safety controls: no new search is admitted and no pair is formed. */
  readonly isPaused?: () => boolean;
}

export const DEFAULT_MATCHMAKING_SETTINGS: MatchmakingSettings = {
  scoring: DEFAULT_SCORING,
  queue: DEFAULT_QUEUE_SETTINGS,
  rematchCooldownMs: 5 * 60_000,
  batchSize: 25,
  attemptsPerSeeker: 3,
  livenessMs: 60_000,
  isKeywordBlocked: () => false,
};

export interface MatchmakingDeps {
  readonly durable: DurableStore;
  readonly ephemeral: EphemeralStore;
  readonly bus: EventBus;
  readonly orchestrator: CallOrchestrator;
  readonly social: Pick<SocialService, 'isBlockedEitherWay'>;
  readonly hash: IndexHash;
  readonly logger: Logger;
  readonly settings?: MatchmakingSettings;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly metrics?: {
    readonly joined: (kind: 'guest' | 'registered') => void;
    readonly matched: (waitMs: number, stage: 'preferred' | 'relaxed') => void;
    readonly relaxed: () => void;
    readonly conflict: (reason: string) => void;
    readonly queueDepth: (n: number) => void;
  };
}

/** Who starts a search, and how to ask whether another owning tab is still there. */
export interface JoinOwnership {
  readonly owner: { readonly page: string; readonly session: string | undefined };
  readonly isLive: (page: string) => Promise<boolean>;
}

interface SearchRow {
  owner_page: string | null;
  search_id: string;
  user_id: string;
  row_version: number;
  relaxation_stage: 'preferred' | 'relaxed';
  preferences: StoredPreferences;
  enqueued_at: Date;
}
interface StoredPreferences {
  readonly keywords: readonly string[];
  readonly genderPreference: MatchmakingPreferences['genderPreference'];
  readonly languages: readonly string[];
  readonly geography: MatchmakingPreferences['geography'];
  readonly kind: 'guest' | 'registered';
}

const toEntry = (row: SearchRow): QueueEntry => ({
  searchId: row.search_id,
  userId: Number(row.user_id),
  version: row.row_version,
  stage: row.relaxation_stage,
  enqueuedAt: row.enqueued_at.getTime(),
  keywords: row.preferences.keywords,
  genderPreference: row.preferences.genderPreference,
  languages: row.preferences.languages,
  geography:
    row.preferences.geography.mode === 'all'
      ? { mode: 'all', continents: [], deselectedCountries: [] }
      : {
          mode: 'continents',
          continents: row.preferences.geography.continents,
          deselectedCountries: row.preferences.geography.deselectedCountries,
        },
  kind: row.preferences.kind,
});

const SEARCH_COLUMNS = 'search_id, user_id::text, row_version, relaxation_stage, preferences, enqueued_at, owner_page';

export function createMatchmaking(deps: MatchmakingDeps) {
  const { durable, ephemeral, bus, orchestrator, social, logger } = deps;
  const settings = deps.settings ?? DEFAULT_MATCHMAKING_SETTINGS;
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;
  const queue: QueueStore = createQueueStore(ephemeral, deps.hash, settings.queue);

  const publish = async (userId: number, message: DeliveryMessage): Promise<void> => {
    try {
      await bus.publish(CHANNELS.deliverUser(userId), JSON.stringify(message));
    } catch (error) {
      logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'queue delivery failed');
    }
  };
  const sleepless = <T>(items: T[]): T[] => {
    // A small shuffle so that equal scores break ties randomly (matchmaking.md 3.3).
    for (let i = items.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [items[i], items[j]] = [items[j] as T, items[i] as T];
    }
    return items;
  };

  function parsePreferences(raw: unknown): { keywords: string[]; prefs: MatchmakingPreferences } {
    const o = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const allowed = ['keywords', 'genderPreference', 'languages', 'geography'];
    if (Object.keys(o).some((k) => !allowed.includes(k))) throw new JoinError('invalid', { preferences: 'invalid' });
    try {
      const keywords = validateKeywords(o['keywords'] ?? []).map((k) => k.key);
      for (const k of keywords)
        if (settings.isKeywordBlocked(k)) throw new JoinError('invalid', { keywords: 'invalid' });
      const prefs = validateMatchmaking({
        genderPreference: o['genderPreference'] ?? DEFAULT_MATCHMAKING_PREFERENCES.genderPreference,
        languages: o['languages'] ?? DEFAULT_MATCHMAKING_PREFERENCES.languages,
        geography: o['geography'] ?? DEFAULT_MATCHMAKING_PREFERENCES.geography,
      });
      return { keywords, prefs };
    } catch (error) {
      if (error instanceof ValidationError) throw new JoinError('invalid', error.fields as Record<string, string>);
      throw error;
    }
  }

  /** A search event for the owning tab; the other tabs are told whether a search is held elsewhere. */
  const searchEvent = (
    userId: number,
    page: string | null | undefined,
    name: string,
    data: Record<string, unknown> = {},
    elsewhere?: boolean,
  ) =>
    publish(userId, {
      t: 'event',
      name,
      data,
      ...(page ? { page, ...(elsewhere === undefined ? {} : { elsewhere }) } : {}),
    });

  async function removeSearch(userId: number): Promise<{ readonly page: string | null } | null> {
    const row = (
      await durable.query<{ search_id: string; owner_page: string | null }>(
        'DELETE FROM matching.match_searches WHERE user_id = $1 RETURNING search_id, owner_page',
        [userId],
      )
    ).rows[0];
    if (!row) return null;
    await queue.remove(row.search_id).catch(() => undefined); // an index entry left over is harmless and expires
    return { page: row.owner_page };
  }

  /** Removes the search only if the given tab or session owns it. */
  async function removeOwned(userId: number, column: 'owner_page' | 'owner_session', value: string): Promise<boolean> {
    const row = (
      await durable.query<{ search_id: string; owner_page: string | null }>(
        `DELETE FROM matching.match_searches WHERE user_id = $1
          AND (${column} = $2 ${column === 'owner_session' ? 'OR owner_session IS NULL' : ''})
        RETURNING search_id, owner_page`,
        [userId, value],
      )
    ).rows[0];
    if (!row) return false;
    await queue.remove(row.search_id).catch(() => undefined);
    await searchEvent(userId, row.owner_page, 'match.cancelled', {}, false);
    return true;
  }

  const service = {
    settings,
    queue,

    // ------------------------------------------------------------------------------ admission (6.2)

    /**
     * `match.join`. Validates, then IDLE -> QUEUED under the participation lock. Idempotent for a user who is
     * already queued (the existing search stays; preferences are not silently replaced).
     */
    async join(
      userId: number,
      rawPreferences: unknown,
      ownership?: JoinOwnership,
    ): Promise<{ readonly stage: 'preferred' | 'relaxed'; readonly resumed: boolean }> {
      if (settings.isPaused?.()) throw new JoinError('unavailable');
      const { keywords, prefs } = parsePreferences(rawPreferences);
      const admitted = await durable.transaction(async (tx) => {
        await lockParticipants(tx, userId);
        const facts = (await identityFacts(tx, [userId])).get(userId);
        if (facts?.status !== 'active') throw new JoinError('inactive');
        if (await isMatchmakingRestrictedIn(tx, userId)) throw new JoinError('restricted');
        const call = await orchestrator.reservationState(tx, userId);
        if (call !== null) {
          const held = await orchestrator.liveCallOf(tx, userId);
          const elsewhere = ownership && held?.ownerPage && held.ownerPage !== ownership.owner.page;
          throw new JoinError(elsewhere ? 'other_tab' : 'in_call');
        }
        const existing = (
          await tx.query<SearchRow>(`SELECT ${SEARCH_COLUMNS} FROM matching.match_searches WHERE user_id = $1`, [
            userId,
          ])
        ).rows[0];
        if (existing) {
          const page = existing.owner_page;
          if (!ownership || page === null || page === ownership.owner.page) return { row: existing, created: false };
          if (await ownership.isLive(page)) throw new JoinError('other_tab');
          // The owning tab is gone: its search is cancelled, never inherited. This tab starts its own.
          await tx.query('DELETE FROM matching.match_searches WHERE search_id = $1', [existing.search_id]);
          await queue.remove(existing.search_id).catch(() => undefined);
        }
        const stored: StoredPreferences = {
          keywords,
          genderPreference: prefs.genderPreference,
          languages: prefs.languages,
          geography: prefs.geography,
          kind: facts.kind === 'guest' ? 'guest' : 'registered',
        };
        const row = (
          await tx.query<SearchRow>(
            `INSERT INTO matching.match_searches (user_id, preferences, liveness_deadline_at, owner_page, owner_session)
             VALUES ($1, $2, now() + ($3 || ' milliseconds')::interval, $4, $5) RETURNING ${SEARCH_COLUMNS}`,
            [
              userId,
              JSON.stringify(stored),
              String(settings.livenessMs),
              ownership?.owner.page ?? null,
              ownership?.owner.session ?? null,
            ],
          )
        ).rows[0] as SearchRow;
        return { row, created: true };
      });
      const entry = toEntry(admitted.row);
      try {
        await queue.add(entry);
      } catch (error) {
        // Real-time operations fail closed while the shared store cannot answer (valkey-design.md 4.8): the search
        // just created is withdrawn so nothing is left half-admitted.
        logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'queue index not written');
        if (admitted.created) await removeSearch(userId).catch(() => undefined);
        throw new JoinError('unavailable');
      }
      if (admitted.created) deps.metrics?.joined(entry.kind);
      await searchEvent(userId, admitted.row.owner_page, 'match.queued', { stage: entry.stage }, true);
      return { stage: entry.stage, resumed: !admitted.created };
    },

    /** `match.cancel`. Idempotent. */
    async cancel(userId: number): Promise<boolean> {
      const removed = await removeSearch(userId);
      await searchEvent(userId, removed?.page, 'match.cancelled', {}, false);
      return removed !== null;
    },

    async currentSearch(
      userId: number,
    ): Promise<{ readonly stage: 'preferred' | 'relaxed'; readonly ownerPage: string | null } | null> {
      const row = (
        await durable.query<{ relaxation_stage: 'preferred' | 'relaxed'; owner_page: string | null }>(
          'SELECT relaxation_stage, owner_page FROM matching.match_searches WHERE user_id = $1',
          [userId],
        )
      ).rows[0];
      return row ? { stage: row.relaxation_stage, ownerPage: row.owner_page } : null;
    },

    /** The owning tab closed and did not come back: its search is cancelled (D3). */
    async removeOwnedBy(userId: number, page: string, stillLive: () => Promise<boolean>): Promise<boolean> {
      if (await stillLive()) return false;
      return removeOwned(userId, 'owner_page', page);
    },

    /** A revoked session cancels only its own search (D4). */
    async purgeSession(userId: number, sessionId: string): Promise<boolean> {
      return removeOwned(userId, 'owner_session', sessionId);
    },

    /** The user's current search (resume after a reconnect), without any information about other users. */
    async currentStage(userId: number): Promise<'preferred' | 'relaxed' | null> {
      const r = await durable.query<{ relaxation_stage: 'preferred' | 'relaxed' }>(
        'SELECT relaxation_stage FROM matching.match_searches WHERE user_id = $1',
        [userId],
      );
      return r.rows[0]?.relaxation_stage ?? null;
    },

    // ------------------------------------------------------------------------------ the worker pass (6.4 to 6.7)

    /** Hard constraints and tier eligibility for one candidate (cached or cheap checks; the reservation re-checks). */
    async eligible(seeker: QueueEntry, candidate: QueueEntry): Promise<boolean> {
      if (candidate.userId === seeker.userId) return false;
      if (await queue.cooldownActive(pairKey(seeker.userId, candidate.userId))) return false;
      if (!tierEligible(seeker, candidate)) return false;
      // Block checks fail closed: an unverifiable pair counts as blocked, so it is skipped.
      return !(await social.isBlockedEitherWay(seeker.userId, candidate.userId));
    },

    /** Ranks the tier-eligible candidates of a seeker, best first. Pure given its inputs. */
    async rank(seeker: QueueEntry, candidates: readonly QueueEntry[]): Promise<QueueEntry[]> {
      const at = now();
      const windowA = await queue.genderWindow(seeker.userId).catch(() => [] as Gender[]);
      const scored: { entry: QueueEntry; score: number }[] = [];
      for (const c of sleepless([...candidates])) {
        if (!(await service.eligible(seeker, c))) continue;
        const windowB = await queue.genderWindow(c.userId).catch(() => [] as Gender[]);
        scored.push({ entry: c, score: mutualScore(seeker, c, { now: at, windowA, windowB }, settings.scoring) });
      }
      scored.sort((x, y) => y.score - x.score); // stable after the shuffle: ties stay random
      return scored.map((s) => s.entry);
    },

    /** Tries to reserve `seeker` with `candidate`. True when the pair was reserved. */
    async tryReserve(seeker: StoredEntry, candidate: StoredEntry): Promise<boolean> {
      try {
        await orchestrator.reserve({
          a: seeker.userId,
          b: candidate.userId,
          origin: 'matchmaking',
          claim: async (tx: Queryable) => {
            // Both searches must still exist with the expected versions: a cancelled, relaxed (version bumped) or
            // already-consumed search fails the claim and nothing is reserved.
            const owners = new Map<number, { page: string | null; session: string | null }>();
            for (const e of [seeker, candidate]) {
              const gone = await tx.query<{ owner_page: string | null; owner_session: string | null }>(
                `DELETE FROM matching.match_searches WHERE search_id = $1 AND row_version = $2 AND user_id = $3
                 RETURNING owner_page, owner_session`,
                [e.searchId, e.version, e.userId],
              );
              const row = gone.rows[0];
              if (!row) throw new ReservationError('not_available');
              owners.set(e.userId, { page: row.owner_page, session: row.owner_session });
            }
            return owners;
          },
        });
        await Promise.allSettled([queue.remove(seeker.searchId), queue.remove(candidate.searchId)]);
        const pair = pairKey(seeker.userId, candidate.userId);
        await queue.setCooldown(pair, settings.rematchCooldownMs).catch(() => undefined);
        await queue
          .recordPartner(seeker.userId, candidate.attrs?.gender ?? 'u', settings.scoring.genderWindow)
          .catch(() => undefined);
        await queue
          .recordPartner(candidate.userId, seeker.attrs?.gender ?? 'u', settings.scoring.genderWindow)
          .catch(() => undefined);
        const at = now();
        deps.metrics?.matched(at - seeker.enqueuedAt, seeker.stage);
        deps.metrics?.matched(at - candidate.enqueuedAt, candidate.stage);
        return true;
      } catch (error) {
        if (!(error instanceof ReservationError)) throw error;
        deps.metrics?.conflict(error.reason);
        if (error.reason === 'not_available' || error.reason === 'conflict') {
          // Drop index entries whose search no longer exists in PostgreSQL (stale entries are harmless but wasteful).
          for (const e of [seeker, candidate]) {
            const alive = await durable.query('SELECT 1 FROM matching.match_searches WHERE search_id = $1', [
              e.searchId,
            ]);
            if ((alive.rowCount ?? 0) === 0) await queue.remove(e.searchId).catch(() => undefined);
          }
        }
        return false;
      }
    },

    /**
     * One worker pass: the oldest seekers first, each tried against its best candidates in order. Returns the number
     * of pairs reserved. Correctness never depends on how many workers run this concurrently.
     */
    async runPass(): Promise<{ readonly reserved: number; readonly seekers: number }> {
      if (settings.isPaused?.()) return { reserved: 0, seekers: 0 };
      const seekers = await queue.seekers(settings.batchSize);
      let reserved = 0;
      const taken = new Set<string>();
      for (const seeker of seekers) {
        if (taken.has(seeker.searchId)) continue;
        const pool = (await queue.candidates(seeker)).filter((c) => !taken.has(c.searchId));
        const ranked = (await service.rank(seeker, pool)).slice(0, settings.attemptsPerSeeker);
        for (const candidate of ranked) {
          if (await service.tryReserve(seeker, candidate as StoredEntry)) {
            taken.add(seeker.searchId);
            taken.add(candidate.searchId);
            reserved += 1;
            break;
          }
        }
      }
      return { reserved, seekers: seekers.length };
    },

    // ------------------------------------------------------------------------------ relaxation (6.6)

    /** Entries older than the preferred window move to `relaxed` (version bumped); each client is told once. */
    async relaxDue(): Promise<number> {
      const rows = (
        await durable.query<SearchRow>(
          `UPDATE matching.match_searches SET relaxation_stage = 'relaxed', row_version = row_version + 1, stage_changed_at = now()
            WHERE relaxation_stage = 'preferred' AND enqueued_at <= now() - ($1 || ' milliseconds')::interval
        RETURNING ${SEARCH_COLUMNS}`,
          [String(settings.scoring.relaxAfterMs)],
        )
      ).rows;
      for (const r of rows) {
        // The index entry is rewritten whole (version and stage), never patched in place.
        await queue.add(toEntry(r)).catch(() => undefined); // the reconciliation repairs a failed write
        deps.metrics?.relaxed();
        await searchEvent(Number(r.user_id), r.owner_page, 'match.relaxed', { stage: 'relaxed' });
      }
      return rows.length;
    },

    // ------------------------------------------------------------------------------ cleanup and recovery (6.8, 6.11)

    /** Liveness backstop: searches past their deadline are removed unless the user is still connected. */
    async sweepLiveness(
      isConnected: (userId: number, ownerPage: string | null) => Promise<boolean>,
      limit = 200,
    ): Promise<number> {
      const due = (
        await durable.query<{ search_id: string; user_id: string; owner_page: string | null }>(
          'SELECT search_id, user_id::text, owner_page FROM matching.match_searches WHERE liveness_deadline_at < now() ORDER BY liveness_deadline_at LIMIT $1',
          [limit],
        )
      ).rows;
      let removed = 0;
      for (const r of due) {
        const userId = Number(r.user_id);
        if (await isConnected(userId, r.owner_page)) {
          await durable.query(
            `UPDATE matching.match_searches SET liveness_deadline_at = now() + ($2 || ' milliseconds')::interval WHERE search_id = $1`,
            [r.search_id, String(settings.livenessMs)],
          );
          await queue.touch(r.search_id).catch(() => undefined);
        } else if (await removeSearch(userId)) removed += 1;
      }
      return removed;
    },

    /**
     * Inside another module's transaction (a request acceptance): removes these users' searches and returns their ids.
     * Matchmaking owns the table, so the caller never names it.
     */
    async claimSearches(tx: Queryable, userIds: readonly number[]): Promise<readonly string[]> {
      const rows = (
        await tx.query<{ search_id: string }>(
          'DELETE FROM matching.match_searches WHERE user_id = ANY($1::bigint[]) RETURNING search_id',
          [[...userIds]],
        )
      ).rows;
      return rows.map((r) => r.search_id);
    },

    async releaseSearches(searchIds: readonly string[]): Promise<void> {
      for (const id of searchIds) await queue.remove(id).catch(() => undefined);
    },

    /** The users whose connections are gone (reported by the presence sweep): their searches end at once. */
    async removeSearchesOf(userIds: readonly number[]): Promise<number> {
      let n = 0;
      for (const id of userIds) if (await removeSearch(id)) n += 1;
      return n;
    },

    /** Enforcement (a sanction, a deletion request, a revoked session): the search is removed, the client told neutrally. */
    async purgeUser(userId: number): Promise<boolean> {
      const removed = await removeSearch(userId);
      if (removed) await searchEvent(userId, removed.page, 'match.cancelled', {}, false);
      return removed !== null;
    },

    /**
     * Rebuilds the candidate indexes from PostgreSQL after a Valkey reset or when drift is found, and removes index
     * entries whose search no longer exists. Returns {added, removed}.
     */
    async reconcile(): Promise<{ readonly added: number; readonly removed: number }> {
      const rows = (
        await durable.query<SearchRow>(`SELECT ${SEARCH_COLUMNS} FROM matching.match_searches ORDER BY enqueued_at`)
      ).rows;
      const live = new Set(rows.map((r) => r.search_id));
      let added = 0;
      for (const row of rows) {
        const present = await queue.entry(row.search_id);
        if (present === null || present.version !== row.row_version || present.stage !== row.relaxation_stage) {
          await queue.add(toEntry(row));
          added += 1;
        }
      }
      let removed = 0;
      for (const id of await queue.queuedIds()) {
        if (!live.has(id)) {
          await queue.remove(id);
          removed += 1;
        }
      }
      deps.metrics?.queueDepth(rows.length);
      return { added, removed };
    },
  };
  return service;
}

/** Account purge: removes the user's search, if any. */
export async function purgeSearchOf(tx: Queryable, userId: number): Promise<void> {
  await tx.query('DELETE FROM matching.match_searches WHERE user_id = $1', [userId]);
}

export type Matchmaking = ReturnType<typeof createMatchmaking>;
export { keywordKey };

/** Aggregate queue figures for staff monitoring: counts only, no identity. */
export async function queueStats(db: Queryable): Promise<{ waiting: number; relaxed: number; oldestWaitS: number }> {
  const r = (
    await db.query<{ waiting: string; relaxed: string; oldest: string | null }>(
      `SELECT count(*)::text AS waiting,
              count(*) FILTER (WHERE relaxation_stage = 'relaxed')::text AS relaxed,
              floor(extract(epoch FROM now() - min(enqueued_at)))::text AS oldest
         FROM matching.match_searches`,
    )
  ).rows[0];
  return { waiting: Number(r?.waiting ?? 0), relaxed: Number(r?.relaxed ?? 0), oldestWaitS: Number(r?.oldest ?? 0) };
}
