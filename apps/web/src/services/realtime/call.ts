import type { Preferences, UserRef } from '../../domain/types';
import { toWireMatchmaking } from '../../domain/wire';
import { createObservable } from '../observable';
import type { CallController, CallSession, CallState, RealtimeConnectionManager, Services } from '../types';

/**
 * The real Call Controller (Phase 6, tasks 6.2 to 6.8, 6.10; Phase 7, tasks 7.4 and 7.10).
 *
 * It speaks the matching and call events of the Realtime Gateway: `match.join` / `match.cancel` / `call.next` / `call.end` out,
 * and `match.queued`, `match.relaxed`, `match.found`, `call.ended` and `error` in. The page never sees an internal id: the
 * peer is the username and the reference the server issued for this call. `match.found` also carries the ICE configuration,
 * which starts the peer connection (media and signaling are in `peer.ts`).
 *
 * Recent Users: the server puts a viewer-bound recent-entry reference in `call.ended` for a call that was ACTIVE; that entry
 * is appended to the in-memory list. Nothing is added for a call that never connected.
 *
 * Next (OD-07, provisional): `call.next` ends the call with reason `next`; once the server confirms with `call.ended` this
 * client searches again with the same preferences. The other person sees "partner left" and is not requeued.
 */
export interface RealtimeCallOptions {
  readonly realtime: RealtimeConnectionManager;
  readonly peer: Pick<Services['peer'], 'connect' | 'close'>;
  readonly chat: Pick<Services['chat'], 'clear'>;
  readonly recent: Pick<Services['recent'], 'add'>;
}

export function createRealtimeCallController(options: RealtimeCallOptions): CallController {
  const { realtime, peer, chat, recent } = options;
  const state = createObservable<CallState>({ status: 'idle', peer: null, endedReason: null });
  let lastPreferences: Preferences | null = null;
  let callId: string | null = null;
  let rejoinAfterEnd = false;

  const toWire = (p: Preferences): Record<string, unknown> => ({ keywords: p.keywords, ...toWireMatchmaking(p) });

  realtime.subscribe((event, data) => {
    const current = state.get();
    switch (event) {
      case 'match.queued':
        if (current.status === 'idle' || current.status === 'ended') {
          state.set({ status: 'searching', peer: null, endedReason: null });
        }
        break;
      case 'match.found': {
        const who = data['peer'] as { username?: unknown; ref?: unknown } | undefined;
        if (typeof who?.username !== 'string' || typeof who.ref !== 'string') break;
        const user: UserRef = { ref: who.ref, username: who.username };
        const ice = data['ice'] as CallSession['ice'] | undefined;
        callId = typeof data['callId'] === 'string' ? data['callId'] : null;
        const role = data['role'] === 'offerer' ? 'offerer' : 'answerer';
        peer.connect(user, callId && ice ? { callId, role, ice } : undefined);
        state.set({ status: 'active', peer: user, endedReason: null });
        break;
      }
      case 'call.ended': {
        if (typeof data['callId'] === 'string' && callId !== null && data['callId'] !== callId) break; // an older call
        callId = null;
        const entry = data['recent'] as { ref?: unknown; username?: unknown } | undefined;
        if (typeof entry?.ref === 'string' && typeof entry.username === 'string') {
          recent.add({ ref: entry.ref, username: entry.username });
        }
        peer.close();
        chat.clear();
        if (rejoinAfterEnd) {
          // Next: the server has ended the call, now search again with the same preferences.
          rejoinAfterEnd = false;
          if (lastPreferences) realtime.send('match.join', toWire(lastPreferences));
          break;
        }
        if (current.status !== 'active' && current.status !== 'ended') break;
        // The reason is the server's neutral one: only "I left" and "they left" are distinguishable.
        const mine = data['reason'] === 'left' || data['reason'] === 'next';
        if (current.status === 'ended') break; // I already left: the ended screen is showing
        state.set({ status: 'ended', peer: current.peer, endedReason: mine ? 'ended-by-me' : 'peer-left' });
        break;
      }
      case 'error':
        // A refused join (invalid, forbidden, unavailable) returns to idle; the page shows its generic message.
        if (current.status === 'searching') state.set({ status: 'idle', peer: null, endedReason: null });
        break;
      default:
        break;
    }
  });

  return {
    state,
    beginFind(preferences) {
      lastPreferences = preferences;
      state.set({ status: 'searching', peer: null, endedReason: null });
      realtime.send('match.join', toWire(preferences));
    },
    cancelFind() {
      realtime.send('match.cancel');
      state.set({ status: 'idle', peer: null, endedReason: null });
    },
    next() {
      realtime.send('call.next', callId ? { callId } : undefined);
      peer.close();
      chat.clear();
      rejoinAfterEnd = callId !== null;
      state.set({ status: 'searching', peer: null, endedReason: null });
      if (callId === null && lastPreferences) realtime.send('match.join', toWire(lastPreferences));
    },
    endCall() {
      realtime.send('call.end');
      // The ended screen appears at once; the server's `call.ended` follows with the Recent Users entry.
      const who = state.get().peer;
      peer.close();
      chat.clear();
      state.set({ status: 'ended', peer: who, endedReason: 'ended-by-me' });
    },
    reset() {
      // Leaving the call screen withdraws the search or ends the call the server holds for this person.
      const status = state.get().status;
      if (status === 'searching') realtime.send('match.cancel');
      else if (status === 'active') realtime.send('call.end');
      peer.close();
      chat.clear();
      rejoinAfterEnd = false;
      state.set({ status: 'idle', peer: null, endedReason: null });
    },
  };
}
