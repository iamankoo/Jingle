/**
 * Outbox consumers of Phase 5 (task 5.8; presence-and-notifications.md §4, §6.1; X-1, X-3).
 * They run in the Background Workers' dispatcher, at least once, so every effect is idempotent.
 *
 *  - `session.revoked`            → tells every gateway to close that session's connections at once.
 *  - `visibility.changed`         → the Visibility Filter: updates a live lease; Invisible → Online while
 *                                   connected starts a new epoch and may notify; Online → Invisible emits nothing.
 *  - `account.deletion_requested` → withdraws the identity's presence with NO notification.
 *  - blocks                       → no consumer on purpose: every notification re-checks the block (fail
 *                                   closed) at dispatch, and nothing is sent to the blocked user, so a block
 *                                   cannot be observed from the real-time channel.
 */
import { CHANNELS, type EventBus } from '../../infra/bus/event-bus.js';
import type { OutboxHandler } from '../../infra/outbox/outbox-dispatcher.js';
import type { NotificationService, DeliveryMessage } from '../../modules/notifications/index.js';
import type { PresenceService } from '../../modules/presence/index.js';
import type { Logger } from '../../observability/logger.js';

export interface RealtimeHandlerDeps {
  readonly bus: EventBus;
  readonly presence: PresenceService;
  readonly notifications: NotificationService;
  readonly logger: Logger;
}

const asUserId = (value: unknown): number | undefined => {
  const n = typeof value === 'string' ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

export function realtimeOutboxHandlers(deps: RealtimeHandlerDeps): readonly OutboxHandler[] {
  const { bus, presence, notifications, logger } = deps;
  const publish = (userId: number, message: DeliveryMessage): Promise<number> =>
    bus.publish(CHANNELS.deliverUser(userId), JSON.stringify({ ...message, at: Date.now() }));

  return [
    {
      name: 'realtime.session_revoked',
      eventTypes: ['session.revoked'],
      async handle(event) {
        const userId = asUserId(event.payload['user_id']);
        const sessionId = event.payload['session_id'];
        if (userId === undefined || typeof sessionId !== 'string') return;
        await publish(userId, { t: 'revoke', sessionId });
      },
    },
    {
      name: 'presence.visibility_changed',
      eventTypes: ['visibility.changed'],
      async handle(event) {
        const userId = asUserId(event.payload['user_id']);
        const mode = event.payload['visibility_mode'];
        if (userId === undefined || (mode !== 'online' && mode !== 'invisible')) return;
        const result = await presence.setVisibility(userId, mode);
        // Switching to Invisible emits nothing: the user simply appears offline.
        if (mode === 'online' && !(result.exists && result.changed)) {
          logger.info(
            { exists: result.exists, changed: result.changed },
            'visibility switch to online: no transition to announce',
          );
        }
        if (result.exists && result.changed && mode === 'online') {
          // Invisible → Online while connected: a new epoch, so watchers may be told (eligibility is re-checked).
          const outcome = await notifications.onUserOnline(userId, result.epoch);
          // Skip reasons are counts only (no identity). They make a missing notification diagnosable after the fact.
          logger.info(
            { delivered: outcome.delivered, skipped: outcome.skipped },
            'visibility switch to online dispatched',
          );
        }
      },
    },
    {
      name: 'presence.account_withdrawn',
      eventTypes: ['account.deletion_requested'],
      async handle(event) {
        const userId = asUserId(event.payload['user_id']);
        if (userId === undefined) return;
        await presence.withdraw(userId);
      },
    },
  ];
}
