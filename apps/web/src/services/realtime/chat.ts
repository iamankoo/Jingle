import type { ChatMessage } from '../../domain/types';
import { createObservable } from '../observable';
import type { ChatService, RealtimeConnectionManager } from '../types';

/**
 * The real chat (Phase 7, task 7.9; live-chat.md). Text goes to the server over the gateway socket and is relayed to the
 * other participant. The transcript lives only in this module's memory and is cleared when the call ends. Each message has
 * a client id: a retry reuses it, so the server delivers it once.
 */
export interface RealChatOptions {
  readonly realtime: Pick<RealtimeConnectionManager, 'send' | 'subscribe'>;
  /** How long a message may stay `sending` before it is shown as failed. */
  readonly ackTimeoutMs?: number;
}

const TYPING_SHOWN_MS = 3000;
const TYPING_SENT_MIN_MS = 2000;

export function createRealChat(options: RealChatOptions): ChatService {
  const { realtime } = options;
  const ackTimeout = options.ackTimeoutMs ?? 8000;
  const messages = createObservable<readonly ChatMessage[]>([]);
  const peerTyping = createObservable(false);
  let callId: string | null = null;
  let counter = 0;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let typingTimer: ReturnType<typeof setTimeout> | undefined;
  let lastTypingSent = 0;

  const setStatus = (id: string, status: ChatMessage['status']) =>
    messages.update((all) => all.map((m) => (m.id === id ? { ...m, status } : m)));

  function transmit(id: string, text: string): void {
    if (callId === null) {
      setStatus(id, 'failed');
      return;
    }
    realtime.send('chat.send', { callId, clientMsgId: id, text });
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => setStatus(id, 'failed'), ackTimeout),
    );
  }

  function clear(): void {
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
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
      case 'chat.ack': {
        const id = data['clientMsgId'];
        if (typeof id !== 'string') break;
        clearTimeout(timers.get(id));
        timers.delete(id);
        setStatus(id, data['status'] === 'sent' ? 'sent' : 'failed');
        break;
      }
      case 'chat.message':
        if (data['callId'] !== callId || typeof data['text'] !== 'string') break;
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
