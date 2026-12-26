/**
 * Social Graph service (Phase 4, tasks 4.3, 4.4, 4.8): SaveUser, RemoveSavedUser, SetSavedUserNotify,
 * BlockUser, UnblockUser and the lists. REGISTERED users only: a guest can neither save nor block
 * permanently (OD-11 decides session-scoped avoidance for guests later). A guest identity can be
 * BLOCKED (blocks target the ARIL ID) but never SAVED.
 *
 * What a caller learns is deliberately small: a refused save or block never says whether the
 * target blocked the caller, is a guest, or is pending deletion beyond the stated codes.
 */
import type { DurableStore } from '../../infra/durable/durable-store.js';
import { ConstraintViolationError } from '../../infra/errors.js';
import type { OutboxHandler } from '../../infra/outbox/outbox-dispatcher.js';
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import type { Logger } from '../../observability/logger.js';
import { createBlockCache, blockSetKey, type BlockCache } from './block-cache.js';
import {
  deleteBlock,
  deleteSavedUser,
  insertBlock,
  insertSavedUser,
  isBlockedEitherWayDurable,
  listBlockedEntries,
  listSavedEntries,
  lockParticipants,
  resolveBlockedEntry,
  resolveSavedEntry,
  setSavedNotify,
  type BlockedEntry,
  type SavedEntry,
} from './store.js';

export type SocialErrorCode =
  /** The target is a guest identity: guests cannot be saved permanently. */
  | 'not_saveable'
  /** The action cannot be done for this target now (blocked pair, unknown reference). Deliberately uniform. */
  | 'not_available'
  | 'invalid';

export class SocialError extends Error {
  override readonly name = 'SocialError';
  constructor(readonly code: SocialErrorCode) {
    super(code);
  }
}

export interface SocialDeps {
  readonly durable: DurableStore;
  readonly ephemeral: EphemeralStore;
  readonly logger: Pick<Logger, 'warn'>;
  readonly wakeOutbox?: () => Promise<void>;
  readonly metrics?: { readonly cacheRepairs?: { inc(labels: { outcome: string }): void } };
}

export function createSocialService(deps: SocialDeps) {
  const { durable, logger } = deps;
  const cache: BlockCache = createBlockCache(deps.ephemeral);

  /** Post-commit, synchronous cache update. A failure is logged: the outbox handler repairs it from the event. */
  async function syncBlockCaches(...userIds: number[]): Promise<void> {
    for (const id of new Set(userIds)) {
      try {
        await cache.refresh(durable, id);
      } catch {
        logger.warn({ what: 'block cache refresh' }, 'synchronous block-set update skipped; the event will repair it');
      }
    }
  }
  const wake = async (): Promise<void> => {
    try {
      await deps.wakeOutbox?.();
    } catch {
      /* hint only */
    }
  };

  return {
    cache,

    // ------------------------------------------------------------------ saved users

    /** SaveUser. `ownerId` is a registered user; `targetId` came from a verified reference. Idempotent. */
    async saveUser(ownerId: number, targetId: number): Promise<{ readonly ref: string; readonly created: boolean }> {
      if (ownerId === targetId) throw new SocialError('not_available');
      try {
        const result = await durable.transaction(async (tx) => {
          await lockParticipants(tx, ownerId, targetId);
          if (await isBlockedEitherWayDurable(tx, ownerId, targetId)) throw new SocialError('not_available');
          return insertSavedUser(tx, ownerId, targetId);
        });
        if (result.created) await wake();
        return result;
      } catch (e) {
        // fk_saved_users_saved: the target is not a registered identity (a guest).
        if (e instanceof ConstraintViolationError && e.kind === 'foreign_key') throw new SocialError('not_saveable');
        throw e;
      }
    },

    async removeSavedUser(ownerId: number, ref: string): Promise<boolean> {
      const removed = await durable.transaction((tx) => deleteSavedUser(tx, ownerId, ref));
      if (removed) await wake();
      return removed;
    },

    async setSavedUserNotify(ownerId: number, ref: string, on: boolean): Promise<void> {
      const ok = await durable.transaction((tx) => setSavedNotify(tx, ownerId, ref, on));
      if (!ok) throw new SocialError('not_available');
    },

    listSaved: (ownerId: number): Promise<readonly SavedEntry[]> => listSavedEntries(durable, ownerId),
    resolveSaved: (ownerId: number, ref: string): Promise<number | null> => resolveSavedEntry(durable, ownerId, ref),

    // ------------------------------------------------------------------ blocks

    /**
     * BlockUser: durable write + version bump + `block.created` in one transaction, then the
     * cached sets of BOTH users are updated before the call returns. Blocking an already blocked
     * user is idempotent (no event, same reference).
     */
    async blockUser(
      blockerId: number,
      blockedId: number,
    ): Promise<{ readonly ref: string; readonly created: boolean }> {
      if (blockerId === blockedId) throw new SocialError('not_available');
      const result = await durable.transaction((tx) => insertBlock(tx, blockerId, blockedId));
      if (result.created) {
        await syncBlockCaches(blockerId, blockedId);
        await wake();
      }
      return result;
    },

    async unblockUser(blockerId: number, ref: string): Promise<boolean> {
      const unblocked = await durable.transaction((tx) => deleteBlock(tx, blockerId, ref));
      if (unblocked === null) return false;
      await syncBlockCaches(blockerId, unblocked);
      await wake();
      return true;
    },

    listBlocked: (blockerId: number): Promise<readonly BlockedEntry[]> => listBlockedEntries(durable, blockerId),
    resolveBlocked: (blockerId: number, ref: string): Promise<number | null> =>
      resolveBlockedEntry(durable, blockerId, ref),

    /**
     * Does either user block the other? FAILS CLOSED (X-5): if neither the cache nor PostgreSQL can
     * answer, the answer is "blocked", so a dependency outage can never let a blocked pair meet.
     */
    async isBlockedEitherWay(a: number, b: number): Promise<boolean> {
      try {
        return await cache.isBlockedEitherWay(durable, a, b);
      } catch {
        logger.warn({ what: 'block lookup' }, 'block lookup failed; treating the pair as blocked (fail closed)');
        return true;
      }
    },

    /** Drops a user's cached block set (it is rebuilt from PostgreSQL on the next read). Used by the lifecycle reconciliation. */
    async evictBlockCache(userId: number): Promise<void> {
      await deps.ephemeral.del(blockSetKey(userId));
    },

    // ------------------------------------------------------------------ outbox consumers (task 4.8)

    /** Repairs the cached block sets from the committed events, then removes a purged user's cache entry. */
    outboxHandlers(): readonly OutboxHandler[] {
      return [
        {
          name: 'social-graph.block_cache_repair',
          eventTypes: ['block.created', 'block.removed'],
          async handle(event) {
            const p = event.payload as { user_id: string; blocked_user_id: string };
            await cache.refresh(durable, Number(p.user_id));
            await cache.refresh(durable, Number(p.blocked_user_id));
          },
        },
        {
          name: 'social-graph.account_purged',
          eventTypes: ['account.purged'],
          async handle(event) {
            const p = event.payload as { user_id: string };
            await deps.ephemeral.del(blockSetKey(Number(p.user_id)));
          },
        },
      ];
    },
  };
}

export type SocialService = ReturnType<typeof createSocialService>;
