import type { Preferences, UserRef } from '../../domain/types';
import { toWireMatchmaking } from '../../domain/wire';
import { createObservable } from '../observable';
import type { CallController, CallState, RealtimeConnectionManager, Services } from '../types';

/**
 * The real Call Controller for matching (Phase 6, tasks 6.2 to 6.8, 6.10).
 *
 * It speaks the matching events of the Realtime Gateway: `match.join` / `match.cancel` / `call.end` out, and
 * `match.queued`, `match.relaxed`, `match.found`, `call.ended` and `error` in. The page never sees an internal id:
 * the peer is the username and the reference the server issued for this call.
 *
 * Media, signaling and chat are Phase 7: the peer connection manager stays the mock until then, so an active
 * call here shows the reservation outcome (who you were matched with), not live video.
 */
export interface RealtimeCallOptions {
  readonly realtime: RealtimeConnectionManager;
  /** Mock media pieces kept until Phase 7. */
  readonly peer: Pick<Services['peer'], 'connect' | 'close'>;
  readonly chat: Pick<Services['chat'], 'clear'>;
  readonly recent: Pick<Services['recent'], 'add'>;
}

export function createRealtimeCallController(options: RealtimeCallOptions): CallController {
  const { realtime, peer, chat, recent } = options;
  const state = createObservable<CallState>({ status: 'idle', peer: null, endedReason: null });
  let lastPreferences: Preferences | null = null;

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
        peer.connect(user);
        state.set({ status: 'active', peer: user, endedReason: null });
        break;
      }
      case 'call.ended': {
        if (current.status !== 'active') break;
        if (current.peer) recent.add(current.peer);
        peer.close();
        chat.clear();
        // The reason is the server's neutral one: only "I left" and "they left" are distinguishable.
        state.set({
          status: 'ended',
          peer: current.peer,
          endedReason: data['reason'] === 'left' ? 'ended-by-me' : 'peer-left',
        });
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
      realtime.send('call.end');
      peer.close();
      chat.clear();
      state.set({ status: 'searching', peer: null, endedReason: null });
      if (lastPreferences) realtime.send('match.join', toWire(lastPreferences));
    },
    endCall() {
      realtime.send('call.end');
      // The ended screen appears when the server confirms `call.ended`; the local state follows at once if offline.
      const who = state.get().peer;
      if (who) recent.add(who);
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
      state.set({ status: 'idle', peer: null, endedReason: null });
    },
  };
}
