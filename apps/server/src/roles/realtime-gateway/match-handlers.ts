/** The gateway's matching handlers (Phase 6), shared by the gateway role and the tests. */
import type { DurableStore } from '../../infra/durable/durable-store.js';
import type { PresenceService } from '../../modules/presence/index.js';
import { JoinError } from '../../modules/matchmaking/index.js';
import type { ComposedServices } from '../compose.js';
import type { MatchHandlers } from './gateway.js';

export function matchHandlers(
  services: ComposedServices,
  durable: DurableStore,
  presence: Pick<PresenceService, 'pageIsLive'> = services.presence,
): MatchHandlers {
  return {
    async join(userId, data, owner) {
      try {
        await services.matchmaking.join(userId, data, { owner, isLive: (page) => presence.pageIsLive(userId, page) });
        return null;
      } catch (error) {
        if (error instanceof JoinError)
          return error.code === 'inactive' || error.code === 'restricted' ? 'forbidden' : error.code;
        throw error;
      }
    },
    async cancel(userId, page) {
      const search = await services.matchmaking.currentSearch(userId);
      if (search?.ownerPage && search.ownerPage !== page && (await presence.pageIsLive(userId, search.ownerPage)))
        return 'other_tab';
      await services.matchmaking.cancel(userId);
      return null;
    },
    async endCall(userId, page, data) {
      if (!(await services.orchestrator.holds(userId, page))) return 'other_tab';
      if (data.reason !== 'media_failed') {
        await services.orchestrator.endCallOf(userId, 'left', userId);
        return null;
      }
      // D5: nobody "left". It names its call, so that a late repeat can never end a newer one.
      const call = await services.orchestrator.liveCallOf(durable, userId);
      if (call !== null && call.matchId === data.callId)
        await services.orchestrator.endCall(call.matchId, 'media_failed');
      return null;
    },
    async state(userId, data, page) {
      const call = await services.orchestrator.liveCallOf(durable, userId);
      if (call) {
        if (call.ownerPage !== null && call.ownerPage !== page) return { state: 'other_tab' };
        const match = await services.orchestrator.matchOf(userId, call);
        return { state: call.state === 'active' ? 'in_call' : 'reserved', ...(match ? { match } : {}) };
      }
      const ended = await services.orchestrator.endedCallOf(userId, data.callId, page);
      const search = await services.matchmaking.currentSearch(userId);
      if (search) {
        return search.ownerPage !== null && search.ownerPage !== page
          ? { state: 'other_tab' }
          : { state: 'queued', stage: search.stage };
      }
      return { state: 'idle', ...(ended ? { ended } : {}) };
    },
  };
}
