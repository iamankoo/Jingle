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
  readonly peer: Pick<Services['peer'], 'connect' | 'close' | 'resume' | 'onMediaFailed'>;
  readonly chat: Pick<Services['chat'], 'clear'>;
  readonly recent: Pick<Services['recent'], 'add'>;
}

export function createRealtimeCallController(options: RealtimeCallOptions): CallController {
  const { realtime, peer, chat, recent } = options;
  const state = createObservable<CallState>({ status: 'idle', peer: null, endedReason: null });
  let lastPreferences: Preferences | null = null;
  let callId: string | null = null;
  let rejoinAfterEnd = false;
  // What this page asked for last, in case the request was lost with the connection.
  let left: {
    readonly via: 'call.end' | 'call.next' | 'match.cancel';
    readonly callId: string | null;
    readonly reason?: 'media_failed';
  } | null = null;

  const toWire = (p: Preferences): Record<string, unknown> => ({ keywords: p.keywords, ...toWireMatchmaking(p) });

  const onFound = (data: Record<string, unknown>) => {
    const who = data['peer'] as { username?: unknown; ref?: unknown } | undefined;
    if (typeof who?.username !== 'string' || typeof who.ref !== 'string') return;
    const user: UserRef = { ref: who.ref, username: who.username };
    const ice = data['ice'] as CallSession['ice'] | undefined;
    callId = typeof data['callId'] === 'string' ? data['callId'] : null;
    const role = data['role'] === 'offerer' ? 'offerer' : 'answerer';
    peer.connect(user, callId && ice ? { callId, role, ice } : undefined);
    state.set({ status: 'active', peer: user, endedReason: null });
  };

  const onEnded = (data: Record<string, unknown>) => {
    const current = state.get();
    if (typeof data['callId'] === 'string' && callId !== null && data['callId'] !== callId) return; // an older call
    callId = null;
    left = null;
    const entry = data['recent'] as { ref?: unknown; username?: unknown; saveable?: unknown } | undefined;
    if (typeof entry?.ref === 'string' && typeof entry.username === 'string') {
      const saveable = entry.saveable === true ? { saveable: true } : {};
      recent.add({ ref: entry.ref, username: entry.username, ...saveable });
    }
    peer.close();
    chat.clear();
    if (rejoinAfterEnd) {
      // Next: the server has ended the call, now search again with the same preferences.
      rejoinAfterEnd = false;
      if (lastPreferences) realtime.send('match.join', toWire(lastPreferences));
      return;
    }
    // Nothing more to show when I already left (the ended screen is up) or was not in a call.
    if (current.status !== 'active') return;
    // The reason is the server's neutral one: only "I left" and "they left" are distinguishable.
    const mine = data['reason'] === 'left' || data['reason'] === 'next';
    const endedReason =
      data['reason'] === 'media_failed' ? 'connection-lost' : mine ? 'ended-by-me' : ('peer-left' as const);
    state.set({ status: 'ended', peer: current.peer, endedReason });
  };

  /**
   * After a reconnect (or a server resync) the server says what it holds, and this page catches up: a missed
   * `match.found` or `call.ended` is applied, and a request lost with the old connection is sent again.
   */
  /** Another tab of this person owns the search or call (OD-17): this one only says so. */
  const heldElsewhere = () => {
    rejoinAfterEnd = false;
    left = null;
    callId = null;
    peer.close();
    chat.clear();
    state.set({ status: 'elsewhere', peer: null, endedReason: null });
  };

  const recover = (data: Record<string, unknown>) => {
    const current = state.get();
    const server = data['state'];
    if (current.status === 'elsewhere' && server === 'idle') {
      state.set({ status: 'idle', peer: null, endedReason: null });
    } else if (server === 'other_tab') {
      if (current.status !== 'ended') heldElsewhere();
    } else if (server === 'reserved' || server === 'in_call') {
      const match = data['match'] as Record<string, unknown> | undefined;
      if (typeof match?.['callId'] !== 'string') return;
      if (left && (left.callId === match['callId'] || (left.callId === null && current.status === 'idle'))) {
        if (left.via === 'call.next') realtime.send('call.next');
        else realtime.send('call.end', left.reason ? { callId: match['callId'], reason: left.reason } : undefined);
      } else if (current.status === 'active' && callId === match['callId']) {
        peer.resume?.(); // `call.connected` may have been lost
      } else {
        rejoinAfterEnd = false;
        left = null;
        peer.close();
        chat.clear();
        onFound(match);
      }
    } else if (server === 'queued') {
      if (current.status === 'idle' || current.status === 'ended') realtime.send('match.cancel');
    } else if (server === 'idle') {
      const ended = data['ended'] as Record<string, unknown> | undefined;
      left = null;
      if (current.status === 'searching') {
        // The join, or the end of the call before it, was lost: search (again) with the same preferences.
        rejoinAfterEnd = false;
        if (ended) onEnded(ended);
        callId = null;
        if (lastPreferences) realtime.send('match.join', toWire(lastPreferences));
      } else if (current.status === 'active') {
        onEnded(ended ?? { reason: 'peer_left' });
      } else if (ended) {
        onEnded(ended);
      }
    }
  };

  peer.onMediaFailed?.((failed) => {
    const current = state.get();
    if (current.status !== 'active' || failed !== callId) return;
    // Kept in `left`: signaling may be down too, and then this is sent again after the reconnect.
    left = { via: 'call.end', callId, reason: 'media_failed' };
    rejoinAfterEnd = false;
    realtime.send('call.end', { callId, reason: 'media_failed' });
    peer.close();
    chat.clear();
    state.set({ status: 'ended', peer: current.peer, endedReason: 'connection-lost' });
  });

  realtime.subscribe((event, data) => {
    const current = state.get();
    switch (event) {
      case 'session.ready':
      case 'session.resync': {
        if (data['kind'] === 'anonymous') break; // no identity, nothing to recover
        const known = callId ?? left?.callId;
        realtime.send('match.state', known ? { callId: known } : {});
        break;
      }
      case 'match.state':
        recover(data);
        break;
      case 'call.elsewhere':
        // Content-free notice. A tab that owns a call never receives it for that call.
        if (data['active'] === true) {
          if (current.status !== 'active') heldElsewhere();
        } else if (current.status === 'elsewhere') {
          state.set({ status: 'idle', peer: null, endedReason: null });
        }
        break;
      case 'match.queued':
        if (current.status === 'idle' || current.status === 'ended') {
          state.set({ status: 'searching', peer: null, endedReason: null });
        }
        break;
      case 'match.cancelled':
        // Confirmed: it must not be repeated later against a different search or call.
        if (left?.via === 'match.cancel') left = null;
        break;
      case 'match.found':
        onFound(data);
        break;
      case 'call.ended':
        onEnded(data);
        break;
      case 'error':
        if (data['code'] === 'other_tab') {
          heldElsewhere();
          break;
        }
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
      left = null;
      state.set({ status: 'searching', peer: null, endedReason: null });
      realtime.send('match.join', toWire(preferences));
    },
    cancelFind() {
      left = { via: 'match.cancel', callId: null };
      realtime.send('match.cancel');
      state.set({ status: 'idle', peer: null, endedReason: null });
    },
    next() {
      left = callId === null ? null : { via: 'call.next', callId };
      realtime.send('call.next', callId ? { callId } : undefined);
      peer.close();
      chat.clear();
      rejoinAfterEnd = callId !== null;
      state.set({ status: 'searching', peer: null, endedReason: null });
      if (callId === null && lastPreferences) realtime.send('match.join', toWire(lastPreferences));
    },
    endCall() {
      left = { via: 'call.end', callId };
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
      if (status === 'searching') {
        left = { via: 'match.cancel', callId: null };
        realtime.send('match.cancel');
      } else if (status === 'active') {
        left = { via: 'call.end', callId };
        realtime.send('call.end');
      }
      peer.close();
      chat.clear();
      rejoinAfterEnd = false;
      state.set({ status: 'idle', peer: null, endedReason: null });
    },
  };
}
