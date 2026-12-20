import type {
  AppNotification,
  ConnectionStatus,
  NotificationService,
  OnlineCountSource,
  RealtimeConnectionManager,
} from '../types';
import { createObservable } from '../observable';

/**
 * The real Realtime Connection Manager (Phase 5, tasks 5.1 to 5.6).
 *
 * One WebSocket per page session to the same-origin `/ws` path. The browser sends the session cookie itself, so no token is
 * ever in the URL or in script-visible storage. The page-session id in the URL is random and identifies this tab for
 * resume only. The socket goes to the Realtime Gateway through the entry proxy, never through EdgeFlow.
 *
 * It reconnects with backoff while a connection is wanted. A revoked session (login, logout, registration, sanction)
 * is closed by the server with 4401; the next attempt carries the new cookie, so identity changes need no extra wiring.
 */

export interface RealtimeOptions {
  readonly notifications: Pick<NotificationService, 'push'>;
  /** Defaults to the same-origin /ws URL. */
  readonly url?: () => string;
  /** The count fallback while the socket is not connected. */
  readonly fetchCount?: () => Promise<number | null>;
  readonly WebSocketImpl?: typeof WebSocket;
  readonly heartbeatMs?: number;
  readonly backoffMs?: { readonly base: number; readonly cap: number };
}

const defaultUrl = (pageSession: string) => () => {
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${window.location.host}/ws?ps=${pageSession}`;
};

const defaultFetchCount = async (): Promise<number | null> => {
  try {
    const res = await fetch('/v1/presence/count', { credentials: 'same-origin' });
    if (!res.ok) return null;
    const body = (await res.json()) as { count?: unknown };
    return typeof body.count === 'number' ? body.count : null;
  } catch {
    return null;
  }
};

export function createRealtimeManager(options: RealtimeOptions): RealtimeConnectionManager {
  const pageSession = crypto.randomUUID();
  const urlOf = options.url ?? defaultUrl(pageSession);
  const fetchCount = options.fetchCount ?? defaultFetchCount;
  const Socket = options.WebSocketImpl ?? WebSocket;
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const backoff = options.backoffMs ?? { base: 1000, cap: 30_000 };

  const status = createObservable<ConnectionStatus>('disconnected');
  const countListeners = new Set<(count: number | null) => void>();
  const eventListeners = new Set<(event: string, data: Record<string, unknown>) => void>();
  let count: number | null = null;
  let socket: WebSocket | null = null;
  let wanted = false;
  let attempts = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let beatTimer: ReturnType<typeof setInterval> | undefined;

  const setCount = (next: number | null) => {
    count = next;
    countListeners.forEach((l) => l(next));
  };
  const refreshCount = () => {
    void fetchCount().then((c) => {
      if (c !== null && wanted) setCount(c); // a late answer after disconnect must not resurrect the count
    });
  };

  const send = (event: string, data?: Record<string, unknown>) => {
    if (socket?.readyState === Socket.OPEN)
      socket.send(JSON.stringify(data === undefined ? { event } : { event, data }));
  };

  function onMessage(raw: unknown) {
    let message: { event?: unknown; data?: unknown };
    try {
      message = JSON.parse(String(raw)) as typeof message;
    } catch {
      return;
    }
    const data = (message.data ?? {}) as Record<string, unknown>;
    if (typeof message.event === 'string') eventListeners.forEach((l) => l(message.event as string, data));
    switch (message.event) {
      case 'session.ready':
        attempts = 0;
        status.set('connected');
        break;
      case 'presence.count':
        if (typeof data['count'] === 'number') setCount(data['count']);
        break;
      case 'notification.saved_user_online': {
        const id = data['id'];
        const username = data['username'];
        const ref = data['ref'];
        if (typeof id === 'string' && typeof username === 'string') {
          const item: AppNotification = {
            id,
            kind: 'saved-user-online',
            text: `${username} is online.`,
            ...(typeof ref === 'string' ? { ref } : {}),
          };
          options.notifications.push(item);
          send('notification.ack', { id });
        }
        break;
      }
      case 'request.received': {
        const ref = data['ref'];
        const username = data['username'];
        if (typeof ref === 'string' && typeof username === 'string') {
          options.notifications.push({
            id: `request-${ref}`,
            kind: 'connection-request',
            text: `${username} sent you a connection request.`,
            ref,
          });
        }
        break;
      }
      case 'session.resync':
        // The server lost ephemeral state (or the lease moved): re-announce ourselves and re-read the count.
        send('heartbeat');
        refreshCount();
        break;
      default:
        break;
    }
  }

  function scheduleRetry() {
    if (!wanted || retryTimer !== undefined) return;
    status.set('reconnecting');
    const delay = Math.min(backoff.cap, backoff.base * 2 ** Math.min(attempts, 10));
    attempts += 1;
    // Full jitter keeps a fleet of tabs from reconnecting in step after a gateway restart.
    retryTimer = setTimeout(
      () => {
        retryTimer = undefined;
        open();
      },
      Math.round(delay / 2 + Math.random() * (delay / 2)),
    );
  }

  function open() {
    if (!wanted || socket !== null) return;
    const ws = new Socket(urlOf());
    socket = ws;
    ws.onmessage = (e) => onMessage(e.data);
    ws.onopen = () => {
      clearInterval(beatTimer);
      beatTimer = setInterval(() => send('heartbeat'), heartbeatMs);
    };
    ws.onclose = () => {
      if (socket === ws) socket = null;
      clearInterval(beatTimer);
      if (wanted) {
        refreshCount();
        scheduleRetry();
      } else {
        status.set('disconnected');
      }
    };
    ws.onerror = () => undefined; // the close event follows and drives the retry
  }

  const onlineCount: OnlineCountSource = {
    subscribe(listener) {
      countListeners.add(listener);
      listener(count);
      return () => void countListeners.delete(listener);
    },
  };

  return {
    status,
    pageSessionId: pageSession,
    onlineCount,
    send,
    subscribe(listener) {
      eventListeners.add(listener);
      return () => void eventListeners.delete(listener);
    },
    connect() {
      if (wanted) return;
      wanted = true;
      attempts = 0;
      refreshCount();
      open();
    },
    reconnect() {
      if (!wanted) return;
      clearTimeout(retryTimer);
      retryTimer = undefined;
      clearInterval(beatTimer);
      const old = socket;
      socket = null;
      if (old) {
        old.onclose = null;
        old.close(1000);
      }
      attempts = 0;
      open();
    },
    disconnect() {
      wanted = false;
      clearTimeout(retryTimer);
      retryTimer = undefined;
      clearInterval(beatTimer);
      const ws = socket;
      socket = null;
      if (ws) {
        ws.onclose = null;
        ws.close(1000);
      }
      setCount(null);
      status.set('disconnected');
    },
  };
}
