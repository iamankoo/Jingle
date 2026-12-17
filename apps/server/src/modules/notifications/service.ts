/**
 * Notifications (Phase 5, task 5.6; presence-and-notifications.md §3, §6.1, §8-§10; AD-18).
 *
 * Saved-user online notifications, in the app only (OD-15, DBD-75). The Dispatcher builds the list of
 * watchers, applies the de-duplication key `(watcher, target, epoch)` and the per-pair cooldown, and
 * RE-CHECKS every eligibility condition at dispatch time, so a late or stale notification is dropped
 * rather than delivered. Delivery is a message on the watcher's bus channel; every gateway that hosts
 * a connection of the watcher forwards it. Nothing here is durable: a notification for a watcher with
 * no live connection is simply not delivered (there is no inbox in this phase).
 */
import { randomUUID } from 'node:crypto';
import { CHANNELS, type EventBus } from '../../infra/bus/event-bus.js';
import type { DurableStore } from '../../infra/durable/durable-store.js';
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import type { Logger } from '../../observability/logger.js';
import { identityFacts } from '../identity-access/index.js';
import type { PresenceService } from '../presence/index.js';
import { getUsernames, usersWithSavedNotifications } from '../profile-preferences/index.js';
import { watchersOf, type SocialService } from '../social-graph/index.js';

/** The message published on `bus:deliver:user:<id>`; the gateway turns it into a socket message. */
export type DeliveryMessage =
  | { readonly t: 'event'; readonly name: string; readonly data: Record<string, unknown> }
  | { readonly t: 'revoke'; readonly sessionId: string }
  | { readonly t: 'resync' };

/** All provisional (presence-and-notifications.md §12). */
export interface NotificationSettings {
  /** The same (watcher, target, epoch) is delivered at most once. */
  readonly dedupTtlMs: number;
  /** Minimum time between two notifications about the same target to the same watcher. */
  readonly cooldownMs: number;
  /** After a detected Valkey reset, no online notification is sent for this long (no burst). */
  readonly recoveryWindowMs: number;
  /** Watchers handled per batch. */
  readonly batchSize: number;
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  dedupTtlMs: 24 * 60 * 60 * 1000,
  cooldownMs: 60_000,
  recoveryWindowMs: 30_000,
  batchSize: 50,
};

export const SUPPRESS_UNTIL_KEY = 'notification:suppress-until';
export const dedupKey = (watcher: number, target: number, epoch: number): string =>
  `notification:sent:${watcher}:${target}:${epoch}`;
export const cooldownKey = (watcher: number, target: number): string => `notification:cool:${watcher}:${target}`;
export const ackKey = (watcher: number, notificationId: string): string =>
  `notification:ack:${watcher}:${notificationId}`;

export type SkipReason =
  | 'suppressed'
  | 'target_offline'
  | 'stale_epoch'
  | 'not_opted_in'
  | 'blocked'
  | 'inactive'
  | 'duplicate'
  | 'cooldown'
  | 'undeliverable';

export interface DispatchOutcome {
  readonly delivered: number;
  readonly skipped: Readonly<Partial<Record<SkipReason, number>>>;
}

export interface NotificationService {
  /** Presence says `target` became Online in `epoch`: notify the eligible watchers. */
  onUserOnline(targetId: number, epoch: number): Promise<DispatchOutcome>;
  /** Starts the recovery window (the Valkey store was reset: leases are being rebuilt). */
  beginRecoveryWindow(): Promise<void>;
  /** `notification.ack` from the client; false when the id is not valid for this watcher. */
  acknowledge(watcherId: number, notificationId: string): Promise<boolean>;
  readonly settings: NotificationSettings;
}

export interface NotificationDeps {
  readonly durable: DurableStore;
  readonly ephemeral: EphemeralStore;
  readonly bus: EventBus;
  readonly presence: PresenceService;
  readonly social: Pick<SocialService, 'isBlockedEitherWay'>;
  readonly logger: Logger;
  readonly settings?: NotificationSettings;
  readonly onSkipped?: (reason: SkipReason) => void;
  readonly onDelivered?: () => void;
}

export function createNotificationService(deps: NotificationDeps): NotificationService {
  const { durable, ephemeral, bus, presence, social, logger } = deps;
  const settings = deps.settings ?? DEFAULT_NOTIFICATION_SETTINGS;
  const UUID = /^[0-9a-f-]{36}$/;

  const inRecoveryWindow = async (): Promise<boolean> => {
    const raw = await ephemeral.get(SUPPRESS_UNTIL_KEY);
    return raw !== null && Number(raw) > Date.now();
  };

  const service: NotificationService = {
    settings,
    async beginRecoveryWindow() {
      await ephemeral.setWithTtl(
        SUPPRESS_UNTIL_KEY,
        String(Date.now() + settings.recoveryWindowMs),
        settings.recoveryWindowMs,
      );
    },
    async onUserOnline(targetId, epoch) {
      const skipped: Partial<Record<SkipReason, number>> = {};
      let delivered = 0;
      const skip = (reason: SkipReason, n = 1): void => {
        skipped[reason] = (skipped[reason] ?? 0) + n;
        for (let i = 0; i < n; i += 1) deps.onSkipped?.(reason);
      };

      // Recovery window after a store reset: every lease is new, so nothing is announced (§10).
      if (await inRecoveryWindow()) {
        skip('suppressed');
        return { delivered, skipped };
      }

      const watchers = await watchersOf(durable, targetId);
      if (watchers.length === 0) return { delivered, skipped };
      const targetName = (await getUsernames(durable, [targetId])).get(targetId);

      for (let i = 0; i < watchers.length; i += settings.batchSize) {
        const batch = watchers.slice(i, i + settings.batchSize);
        const ids = batch.map((w) => w.watcherId);
        const optedIn = await usersWithSavedNotifications(durable, ids);
        const facts = await identityFacts(durable, [targetId, ...ids]);
        for (const watcher of batch) {
          // ---- eligibility, re-checked NOW (not when the event was created) ----
          // 1. The target is still Online-visible in the same epoch (not offline, not Invisible, not a later epoch).
          const lease = await presence.readLease(targetId);
          if (!lease || lease.visibility !== 'online') {
            skip('target_offline');
            continue;
          }
          if (lease.epoch !== epoch) {
            skip('stale_epoch');
            continue;
          }
          // 2. Both accounts active.
          if (
            facts.get(targetId)?.status !== 'active' ||
            facts.get(watcher.watcherId)?.status !== 'active' ||
            !targetName
          ) {
            skip('inactive');
            continue;
          }
          // 3. The watcher's global opt-in (the per-entry opt-in was applied by the watcher index query).
          if (!optedIn.has(watcher.watcherId)) {
            skip('not_opted_in');
            continue;
          }
          // 4. No block either way. Fails closed: when the block state cannot be verified, the pair counts as blocked.
          if (await social.isBlockedEitherWay(watcher.watcherId, targetId)) {
            skip('blocked');
            continue;
          }
          // ---- de-duplication and cooldown (only for notifications that would otherwise be sent) ----
          const dedup = dedupKey(watcher.watcherId, targetId, epoch);
          if (!(await ephemeral.setIfAbsent(dedup, '1', settings.dedupTtlMs))) {
            skip('duplicate');
            continue;
          }
          if (!(await ephemeral.setIfAbsent(cooldownKey(watcher.watcherId, targetId), '1', settings.cooldownMs))) {
            skip('cooldown');
            continue;
          }
          const id = randomUUID();
          const message: DeliveryMessage = {
            t: 'event',
            name: 'notification.saved_user_online',
            // The saved-entry reference and the username only (§9). Never an internal id.
            data: { id, ref: watcher.entryRef, username: targetName },
          };
          try {
            await ephemeral.setWithTtl(ackKey(watcher.watcherId, id), 'pending', 10 * 60 * 1000);
            const receivers = await bus.publish(CHANNELS.deliverUser(watcher.watcherId), JSON.stringify(message));
            if (receivers === 0) {
              // No gateway hosts a connection of this watcher: nothing was delivered, so a later epoch may notify.
              await ephemeral.del(dedup, cooldownKey(watcher.watcherId, targetId), ackKey(watcher.watcherId, id));
              skip('undeliverable');
              continue;
            }
            delivered += 1;
            deps.onDelivered?.();
          } catch (error) {
            // Release the keys so a retry (a later epoch or event) is not suppressed by a failed attempt.
            await ephemeral.del(dedup, cooldownKey(watcher.watcherId, targetId)).catch(() => undefined);
            logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'notification delivery failed');
            skip('undeliverable');
          }
        }
      }
      return { delivered, skipped };
    },
    async acknowledge(watcherId, notificationId) {
      if (!UUID.test(notificationId)) return false;
      const key = ackKey(watcherId, notificationId);
      if ((await ephemeral.get(key)) === null) return false;
      await ephemeral.setWithTtl(key, 'delivered', 10 * 60 * 1000);
      return true;
    },
  };
  return service;
}
