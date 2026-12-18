/**
 * Outbox consumers of Phase 6 (task 6.11): enforcement events end a user's participation in matching.
 * At least once, so every effect is idempotent. Clients are told only neutral things (`match.cancelled`,
 * `call.ended` with reason `ended`): a block, a sanction or a deletion is never revealed.
 *
 *  - `block.created`              → a reserved/active call between the pair ends; pending requests between them cancel
 *                                   silently. Nobody is notified of the block.
 *  - `sanction.applied`           → if the user is now restricted from matching: search removed, call ended, requests cancelled.
 *  - `account.deletion_requested` → the same, always.
 *  - `session.revoked`            → only what that session owns: its search, its call and the requests it sent (D4).
 */
import type { OutboxHandler } from '../../infra/outbox/outbox-dispatcher.js';
import type { DurableStore } from '../../infra/durable/durable-store.js';
import type { CallOrchestrator } from '../../modules/call-orchestrator/index.js';
import type { ConnectionRequests } from '../../modules/connection-requests/index.js';
import type { Matchmaking } from '../../modules/matchmaking/index.js';
import { isMatchmakingRestrictedIn } from '../../modules/safety-policy/index.js';

const asUserId = (value: unknown): number | undefined => {
  const n = typeof value === 'string' ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

export interface MatchingHandlerDeps {
  readonly durable: DurableStore;
  readonly orchestrator: CallOrchestrator;
  readonly matchmaking: Matchmaking;
  readonly requests: ConnectionRequests;
}

export function matchingOutboxHandlers(deps: MatchingHandlerDeps): readonly OutboxHandler[] {
  const { durable, orchestrator, matchmaking, requests } = deps;
  const removeAllOf = async (userId: number) => {
    await matchmaking.purgeUser(userId);
    await orchestrator.endCallOf(userId, 'ended');
    await requests.cancelAllOf(userId);
  };
  return [
    {
      name: 'matching.block_created',
      eventTypes: ['block.created'],
      async handle(event) {
        const a = asUserId(event.payload['user_id']);
        const b = asUserId(event.payload['blocked_user_id']);
        if (a === undefined || b === undefined) return;
        await orchestrator.endCallBetween(a, b, 'ended');
        await requests.cancelBetween(a, b);
      },
    },
    {
      name: 'matching.sanction_applied',
      eventTypes: ['sanction.applied'],
      async handle(event) {
        const userId = asUserId(event.payload['user_id']);
        if (userId === undefined) return;
        if (await isMatchmakingRestrictedIn(durable, userId)) await removeAllOf(userId);
      },
    },
    {
      name: 'matching.account_deletion',
      eventTypes: ['account.deletion_requested'],
      async handle(event) {
        const userId = asUserId(event.payload['user_id']);
        if (userId !== undefined) await removeAllOf(userId);
      },
    },
    {
      name: 'matching.session_revoked',
      eventTypes: ['session.revoked'],
      async handle(event) {
        const userId = asUserId(event.payload['user_id']);
        const sessionId = event.payload['session_id'];
        if (userId === undefined || typeof sessionId !== 'string') return;
        await matchmaking.purgeSession(userId, sessionId);
        await orchestrator.endCallOfSession(userId, sessionId, 'ended');
        await requests.cancelSentBySession(userId, sessionId);
      },
    },
  ];
}
