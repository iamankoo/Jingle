/** The gateway's Phase 7 handlers (signaling, call controls, chat), shared by the gateway role and the tests. */
import type { DurableStore } from '../../infra/durable/durable-store.js';
import type { PresenceService } from '../../modules/presence/index.js';
import type { ComposedServices } from '../compose.js';
import type { CallHandlers, CallQualityReport } from './gateway.js';

export function callHandlers(
  services: ComposedServices,
  durable: DurableStore,
  options: {
    readonly onQuality?: (report: CallQualityReport) => void;
    /** The presence service this gateway uses (its grace period decides how long a closed page may come back). */
    readonly presence?: Pick<PresenceService, 'settings' | 'pageIsLive'>;
  } = {},
): CallHandlers {
  return {
    holds: (userId, pageSessionId) => services.orchestrator.holds(userId, pageSessionId),
    signal: (userId, kind, callId, payload) => services.orchestrator.relaySignal(userId, kind, callId, payload),
    async connected(userId, callId, key, pageSessionId) {
      const r = await services.orchestrator.markConnected(userId, callId, key);
      if (r.result !== 'ok') return false;
      await services.orchestrator.claimPage(userId, callId, pageSessionId);
      return true;
    },
    pageClosed(userId, pageSessionId) {
      const presence = options.presence ?? services.presence;
      const wait = presence.settings.graceMs + 1000;
      const timer = setTimeout(() => {
        const stillLive = () => presence.pageIsLive(userId, pageSessionId);
        // A search or call owned by the closed tab ends; no other tab inherits it (OD-17).
        void Promise.all([
          services.matchmaking.removeOwnedBy(userId, pageSessionId, stillLive),
          services.orchestrator.endIfPageGone(userId, pageSessionId, stillLive),
        ]).catch(() => undefined); // the presence sweep and the liveness backstop remain
      }, wait);
      timer.unref();
    },
    async quality(userId, report) {
      // Only a participant of that live call may report, and only the anonymous numbers are kept (as metrics).
      if ((await services.orchestrator.participantOf(userId, report.callId)) === null) return false;
      options.onQuality?.(report);
      return true;
    },
    mediaState: (userId, callId, state) => services.orchestrator.relayMediaState(userId, callId, state),
    async next(userId) {
      const call = await services.orchestrator.liveCallOf(durable, userId);
      if (call === null) return;
      // OD-07 (provisional): the call ends with reason `next`. The user who pressed it searches again from the client with
      // the preferences it holds (match.join); the peer sees "partner left" and is not requeued.
      await services.orchestrator.endCall(call.matchId, 'next', userId);
    },
    async refreshIce(userId, callId) {
      const ice = await services.orchestrator.refreshIce(userId, callId);
      return ice === null ? null : { ...ice };
    },
    async chatSend(userId, data) {
      const ack = await services.chat.send(userId, {
        callId: data.callId,
        clientMsgId: data.clientMsgId,
        text: data.text,
      });
      return { clientMsgId: typeof data.clientMsgId === 'string' ? data.clientMsgId : '', ...ack };
    },
    chatDelivered: (userId, data) => services.chat.delivered(userId, data.callId, data.clientMsgId),
    async chatTyping(userId, callId) {
      await services.chat.typing(userId, callId);
    },
  };
}
