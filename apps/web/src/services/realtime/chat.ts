import type { ChatMessage } from '../../domain/types';
import { createObservable } from '../observable';
import type { ChatService, RealtimeConnectionManager } from '../types';

/**
 * The real chat (Phase 7, task 7.9; live-chat.md). Text goes to the server over the gateway socket and is relayed to the
 * other participant. The transcript lives only in this module's memory and is cleared when the call ends.
 *
 * Delivery (D6): a message is `sent` only once the other page confirms it. Until then it is kept here, in memory, and
 * sent again, which carries it over a short disconnect on either side. After the delivery window it is `failed` and can
 * be retried. A repeat carries the same client id, so it is shown once.
 */
export interface RealChatOptions {
  readonly realtime: Pick<RealtimeConnectionManager, 'send' | 'subscribe'>;
  /** How long a message may stay unconfirmed before it is shown as failed. Longer than the reconnect grace. */
  readonly deliveryWindowMs?: number;
}

const TYPING_SHOWN_MS = 3000;
const TYPING_SENT_MIN_MS = 2000;
const RETRANSMIT_MS = 3000;

export function createRealChat(options: RealChatOptions): ChatService {
  const { realtime } = options;
  const deliveryWindow = options.deliveryWindowMs ?? 20_000;
  const messages = createObservable<readonly ChatMessage[]>([]);
  const peerTyping = createObservable(false);
  let callId: string | null = null;
  let counter = 0;
  const unconfirmed = new Map<string, { text: string; timer: ReturnType<typeof setTimeout> }>();
  const received = new Set<string>();
  let retransmitTimer: ReturnType<typeof setInterval> | undefined;
  let typingTimer: ReturnType<typeof setTimeout> | undefined;
  let lastTypingSent = 0;

  const setStatus = (id: string, status: ChatMessage['status']) =>
    messages.update((all) => all.map((m) => (m.id === id ? { ...m, status } : m)));

  function settle(id: string, status?: ChatMessage['status']): void {
    clearTimeout(unconfirmed.get(id)?.timer);
    unconfirmed.delete(id);
    if (unconfirmed.size === 0) {
      clearInterval(retransmitTimer);
      retransmitTimer = undefined;
    }
    if (status) setStatus(id, status);
  }

  const retransmit = () => {
    if (callId === null) return;
    // In the order they were written.
    for (const [id, m] of unconfirmed) realtime.send('chat.send', { callId, clientMsgId: id, text: m.text });
  };

  function transmit(id: string, text: string): void {
    if (callId === null) {
      setStatus(id, 'failed');
      return;
    }
    settle(id);
    unconfirmed.set(id, { text, timer: setTimeout(() => settle(id, 'failed'), deliveryWindow) });
    realtime.send('chat.send', { callId, clientMsgId: id, text });
    retransmitTimer ??= setInterval(retransmit, RETRANSMIT_MS);
  }

  function clear(): void {
    [...unconfirmed.keys()].forEach((id) => settle(id));
    received.clear();
    clearTimeout(typingTimer);
    messages.set([]);
    peerTyping.set(false);
  }

  realtime.subscribe((event, data) => {
    switch (event) {
      case 'match.found':
        clear();
        callId = typeof data['callId'] === 'string' ? data['callId'] : null;
        break;
      case 'call.ended':
        if (data['callId'] === callId) {
          callId = null; // chat is refused by the server from here on
          clear();
        }
        break;
      // A call recovered after a reconnect arrives here, not as `match.found`.
      case 'match.state': {
        const found = (data['match'] as { callId?: unknown } | undefined)?.callId;
        if (typeof found === 'string' && found !== callId) {
          clear();
          callId = found;
        }
        break;
      }
      case 'session.ready':
        retransmit();
        break;
      case 'chat.ack': {
        // `sent` here only means the server accepted it: it stays `sending` until the other page confirms.
        const id = data['clientMsgId'];
        if (typeof id === 'string' && data['status'] !== 'sent') settle(id, 'failed');
        break;
      }
      case 'chat.delivered': {
        const id = data['clientMsgId'];
        if (data['callId'] === callId && typeof id === 'string') settle(id, 'sent');
        break;
      }
      case 'chat.message': {
        if (data['callId'] !== callId || typeof data['text'] !== 'string') break;
        const clientMsgId = data['clientMsgId'];
        if (typeof clientMsgId === 'string') {
          realtime.send('chat.delivered', { callId, clientMsgId }); // again for a repeat: the first may be lost
          if (received.has(clientMsgId)) break;
          received.add(clientMsgId);
        }
        messages.update((all) => [
          ...all,
          {
            id: `peer-${String(data['messageId'] ?? ++counter)}`,
            from: 'peer',
            text: data['text'] as string,
            at: typeof data['serverTs'] === 'number' ? data['serverTs'] : Date.now(),
            status: 'sent',
          },
        ]);
        peerTyping.set(false);
        break;
      }
      case 'chat.typing':
        if (data['callId'] !== callId) break;
        peerTyping.set(true);
        clearTimeout(typingTimer);
        typingTimer = setTimeout(() => peerTyping.set(false), TYPING_SHOWN_MS);
        break;
      default:
        break;
    }
  });

  return {
    messages,
    peerTyping,
    send(text) {
      const body = text.trim();
      if (body === '') return;
      // A client id the server accepts: letters, digits, dash and underscore, 8 to 64 characters.
      const id = `m${Date.now().toString(36)}${(++counter).toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      messages.update((all) => [...all, { id, from: 'me', text: body, at: Date.now(), status: 'sending' }]);
      transmit(id, body);
    },
    retry(id) {
      const m = messages.get().find((x) => x.id === id && x.from === 'me');
      if (!m) return;
      setStatus(id, 'sending');
      transmit(id, m.text);
    },
    notifyTyping() {
      const now = Date.now();
      if (callId === null || now - lastTypingSent < TYPING_SENT_MIN_MS) return;
      lastTypingSent = now;
      realtime.send('chat.typing', { callId });
    },
    clear,
  };
}
