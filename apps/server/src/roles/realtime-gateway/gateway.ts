/**
 * Realtime Gateway (AD-01, AD-09, AD-26; realtime-communication.md; Phase 5, tasks 5.1 to 5.3 and 5.9).
 *
 * Reached directly from the entry proxy, never through EdgeFlow. One authenticated WebSocket per page
 * session. The gateway is transport, not business logic: it authenticates the handshake (session cookie,
 * age flag, Origin), registers the connection, keeps the identity's presence lease alive from heartbeats,
 * validates and rate-limits client events, and writes the deliveries that modules publish on the bus.
 *
 * Phase 5 client events: `heartbeat`, `notification.ack`. Matchmaking, call and chat events arrive in
 * Phases 6 and 7; until then they are answered with a generic `error`.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import type { AppEnv } from '../../config/config.js';
import { isAllowedOrigin } from '../../http/request-context.js';
import { CHANNELS, type EventBus } from '../../infra/bus/event-bus.js';
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import type { Logger } from '../../observability/logger.js';
import type { ResolvedSession } from '../../modules/identity-access/index.js';
import type { NotificationService, DeliveryMessage } from '../../modules/notifications/index.js';
import type { PresenceService, Subject, Visibility } from '../../modules/presence/index.js';

export const CLOSE_SERVICE_RESTART = 1012;
/** Application close codes (4000-4999). */
export const CLOSE_SESSION_ENDED = 4401;
export const CLOSE_IDLE = 4408;
export const CLOSE_RATE_LIMITED = 1008;
/** Signaling carries an SDP (several KiB with audio and video); every other event keeps the 4 KiB limit. */
const MAX_PAYLOAD_BYTES = 16 * 1024;
const MAX_PLAIN_BYTES = 4 * 1024;
const PAGE_SESSION_RE = /^[A-Za-z0-9-]{8,64}$/;

export interface GatewaySettings {
  readonly host: string;
  readonly port: number;
  readonly appEnv: AppEnv;
  readonly publicOrigins: readonly string[];
  readonly instanceId: string;
  /** The session cookie name (`__Host-jm_sid` when secure). */
  readonly cookieName: string;
  /** The client sends a heartbeat this often (provisional). */
  readonly heartbeatIntervalMs: number;
  /** No message for this long closes the connection (the lease then runs out through the grace period). */
  readonly idleTimeoutMs: number;
  /** Sessions are re-validated this often, and at once on `session.revoked`. */
  readonly revalidateMs: number;
  /** The store-reset detector and the gateway-instance heartbeat run this often. */
  readonly housekeepingMs: number;
  /** Shared cross-instance limit per identity: messages per minute. */
  readonly identityMessagesPerMinute: number;
  readonly onConnectionCountChange?: (count: number) => void;
}

export const DEFAULT_GATEWAY_TIMING = {
  heartbeatIntervalMs: 15_000,
  idleTimeoutMs: 45_000,
  revalidateMs: 30_000,
  housekeepingMs: 5_000,
  identityMessagesPerMinute: 300,
} as const;

export interface GatewayMetrics {
  opened(outcome: 'new' | 'resumed'): void;
  rejected(reason: string): void;
  event(event: string, outcome: string): void;
  deliveryLatency(seconds: number): void;
  busDelivery(kind: string): void;
  /** The ephemeral store was found reset (the notification quiet window opens now, not at the reset). */
  storeReset?(): void;
}

export interface GatewayDeps {
  resolveSession(cookieValue: string | undefined): Promise<ResolvedSession | null>;
  presence: PresenceService;
  notifications: NotificationService;
  /** The stored visibility of a registered user (null: none, treated as invisible). */
  visibilityOf(userId: number): Promise<Visibility | null>;
  bus: EventBus;
  ephemeral: EphemeralStore;
  logger: Logger;
  metrics?: GatewayMetrics;
  /** Phase 6: matching events. Absent in tests of earlier phases (the events are then `unsupported`). */
  match?: MatchHandlers;
  call?: CallHandlers;
}

/** The result of a match event: an error code to send back, or null (the answer arrives as its own event). */
export interface MatchHandlers {
  join(userId: number, data: Record<string, unknown>, owner: ParticipationOwner): Promise<string | null>;
  cancel(userId: number, page: string): Promise<string | null>;
  endCall(userId: number, page: string, data: Record<string, unknown>): Promise<string | null>;
  /** What the server holds for this user now, so that a client can recover events it missed. */
  state(userId: number, data: Record<string, unknown>, page: string): Promise<Record<string, unknown>>;
}

/** The tab (page session) and login session that start a search or accept a call (OD-17). */
export interface ParticipationOwner {
  readonly page: string;
  readonly session: string | undefined;
}

/** Phase 7: signaling, call controls and chat. Every handler re-derives the peer from the call record. */
export interface CallHandlers {
  /** False while another tab of this identity owns its call (OD-17): this tab may then send nothing about it. */
  holds(userId: number, pageSessionId: string): Promise<boolean>;
  signal(
    userId: number,
    kind: 'offer' | 'answer' | 'ice_candidate',
    callId: string,
    payload: Record<string, unknown>,
  ): Promise<boolean>;
  connected(userId: number, callId: string, key: string | undefined, pageSessionId: string): Promise<boolean>;
  /** The page session closed: after the presence grace the call it held ends unless the page resumed. */
  pageClosed(userId: number, pageSessionId: string): void;
  quality(userId: number, report: CallQualityReport): Promise<boolean>;
  mediaState(
    userId: number,
    callId: string,
    state: { cameraOn: boolean; micOn: boolean; videoPaused?: boolean },
  ): Promise<boolean>;
  next(userId: number): Promise<void>;
  refreshIce(userId: number, callId: string): Promise<Record<string, unknown> | null>;
  chatSend(userId: number, data: Record<string, unknown>): Promise<Record<string, unknown>>;
  chatTyping(userId: number, callId: unknown): Promise<void>;
  /** The recipient's page has a message; false when it is not a message of the caller's call. */
  chatDelivered(userId: number, data: Record<string, unknown>): Promise<boolean>;
}

/** An anonymous quality sample a client reports once per call: no ids, no addresses. */
export interface CallQualityReport {
  readonly callId: string;
  readonly path: 'direct' | 'relay';
  readonly connectMs: number;
  readonly rttMs: number | null;
  readonly lossRatio: number | null;
  readonly tier: 0 | 1 | 2 | 3 | null;
}

export interface Gateway {
  readonly server: Server;
  readonly connectionCount: () => number;
  /** Stops accepting, asks every client to reconnect elsewhere (1012), waits, then terminates. */
  drain(graceMs: number): Promise<void>;
}

const clientEvent = z.strictObject({
  event: z.string().min(1).max(40),
  data: z.record(z.string(), z.unknown()).optional(),
});
const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const callOnly = z.strictObject({ callId: UUID });
const offerAnswer = z.strictObject({
  callId: UUID,
  sdp: z.string().min(1).max(12_000),
  restart: z.boolean().optional(),
});
const iceCandidate = z.strictObject({
  callId: UUID,
  candidate: z
    .strictObject({
      candidate: z.string().max(1_000),
      sdpMid: z.string().max(64).nullable().optional(),
      sdpMLineIndex: z.number().int().min(0).max(32).nullable().optional(),
      usernameFragment: z.string().max(64).nullable().optional(),
    })
    .nullable(),
});
const connectedData = z.strictObject({
  callId: UUID,
  key: z
    .string()
    .regex(/^[A-Za-z0-9_-]{8,64}$/)
    .optional(),
});
const qualityData = z.strictObject({
  callId: UUID,
  path: z.enum(['direct', 'relay']),
  connectMs: z.number().min(0).max(300_000),
  rttMs: z.number().min(0).max(60_000).nullable(),
  lossRatio: z.number().min(0).max(1).nullable(),
  tier: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).nullable(),
});
const mediaStateData = z.strictObject({
  callId: UUID,
  cameraOn: z.boolean(),
  micOn: z.boolean(),
  videoPaused: z.boolean().optional(),
});
const ackData = z.strictObject({ id: z.string().min(1).max(64) });

const refuse = (socket: Duplex, status: number, text: string) => {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

/** The value of one cookie from a Cookie header. */
export function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

interface Bucket {
  tokens: number;
  at: number;
}
/** Per-connection token buckets: capacity and refill per second, by event type. */
const LIMITS: Record<string, { capacity: number; perSecond: number }> = {
  heartbeat: { capacity: 4, perSecond: 0.5 },
  'notification.ack': { capacity: 20, perSecond: 2 },
  'match.join': { capacity: 3, perSecond: 0.2 },
  'match.cancel': { capacity: 5, perSecond: 0.5 },
  'call.end': { capacity: 5, perSecond: 0.5 },
  'match.state': { capacity: 5, perSecond: 0.5 },
  'signal.offer': { capacity: 6, perSecond: 1 },
  'signal.answer': { capacity: 6, perSecond: 1 },
  'signal.ice_candidate': { capacity: 80, perSecond: 30 },
  'call.connected': { capacity: 5, perSecond: 0.5 },
  'call.media_state': { capacity: 10, perSecond: 2 },
  'call.next': { capacity: 3, perSecond: 0.2 },
  'call.quality': { capacity: 3, perSecond: 0.05 },
  'call.ice_refresh': { capacity: 3, perSecond: 0.1 },
  'chat.send': { capacity: 15, perSecond: 3 },
  'chat.typing': { capacity: 5, perSecond: 1 },
  'chat.delivered': { capacity: 30, perSecond: 5 },
  default: { capacity: 5, perSecond: 0.5 },
};

interface Conn {
  readonly id: string;
  readonly ws: WebSocket;
  readonly subject: Subject;
  readonly userId: number | undefined;
  readonly sessionKind: 'anonymous' | 'guest' | 'registered';
  /** The id a `session.revoked` event names for this session (registered: session id, guest: guest session id). */
  readonly sessionRef: string | undefined;
  readonly cookie: string;
  readonly pageSessionId: string;
  readonly buckets: Map<string, Bucket>;
  lastSeen: number;
  violations: number;
}

export async function startGateway(settings: GatewaySettings, deps: GatewayDeps): Promise<Gateway> {
  const { presence, notifications, bus, ephemeral, logger } = deps;
  const server = createServer((_req, res) => res.writeHead(426, { connection: 'close' }).end());
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  const clients = new Map<string, Conn>();
  const byUser = new Map<number, Set<Conn>>();
  const userSubs = new Map<number, () => Promise<void>>();
  let accepting = true;
  let draining = false;
  let knownEpoch: string | undefined;

  const send = (ws: WebSocket, event: string, data?: Record<string, unknown>): void => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(data === undefined ? { event } : { event, data }));
  };
  const reply = (conn: Conn, code: string): void => send(conn.ws, 'error', { code });
  const m = deps.metrics;

  // ----------------------------------------------------------------------------- deliveries (bus)

  const onUserMessage = (userId: number) => (raw: string) => {
    let message: DeliveryMessage & { at?: number };
    try {
      message = JSON.parse(raw) as DeliveryMessage & { at?: number };
    } catch {
      return;
    }
    const conns = byUser.get(userId);
    if (!conns) return;
    m?.busDelivery(message.t);
    if (message.t === 'event') {
      const { page, elsewhere } = message as { page?: string; elsewhere?: boolean };
      for (const conn of conns) {
        if (page === undefined || conn.pageSessionId === page) send(conn.ws, message.name, message.data);
        else if (elsewhere !== undefined) send(conn.ws, 'call.elsewhere', { active: elsewhere });
      }
      if (typeof message.at === 'number') m?.deliveryLatency(Math.max(0, (Date.now() - message.at) / 1000));
    } else if (message.t === 'revoke') {
      for (const conn of [...conns]) {
        if (conn.sessionRef === message.sessionId) {
          send(conn.ws, 'session.revoked');
          conn.ws.close(CLOSE_SESSION_ENDED, 'session ended');
        }
      }
    } else if (message.t === 'resync') {
      for (const conn of conns) send(conn.ws, 'session.resync');
    }
  };

  async function attachUser(conn: Conn): Promise<void> {
    if (conn.userId === undefined) return;
    let set = byUser.get(conn.userId);
    if (!set) {
      set = new Set();
      byUser.set(conn.userId, set);
    }
    set.add(conn);
    if (!userSubs.has(conn.userId)) {
      // Reserve the slot first so concurrent connections of the same identity subscribe once.
      userSubs.set(conn.userId, async () => undefined);
      try {
        const off = await bus.subscribe(CHANNELS.deliverUser(conn.userId), onUserMessage(conn.userId));
        userSubs.set(conn.userId, off);
      } catch (error) {
        userSubs.delete(conn.userId);
        set.delete(conn);
        throw error;
      }
    }
  }

  async function detachUser(conn: Conn): Promise<void> {
    if (conn.userId === undefined) return;
    const set = byUser.get(conn.userId);
    set?.delete(conn);
    if (set && set.size === 0) {
      byUser.delete(conn.userId);
      const off = userSubs.get(conn.userId);
      userSubs.delete(conn.userId);
      await off?.().catch(() => undefined);
    }
  }

  const offCount = await bus.subscribe(CHANNELS.broadcastCount, (raw) => {
    const count = Number(raw);
    if (!Number.isInteger(count) || count < 0) return;
    for (const conn of clients.values()) send(conn.ws, 'presence.count', { count });
  });

  // ----------------------------------------------------------------------------- presence

  async function touch(conn: Conn, visibility: Visibility): Promise<{ resumed: boolean }> {
    const result = await presence.connect({
      subject: conn.subject,
      connectionId: conn.id,
      gatewayInstance: settings.instanceId,
      sessionKind: conn.sessionKind,
      pageSessionId: conn.pageSessionId,
      visibility,
    });
    if (result.announce && conn.userId !== undefined) {
      // The Transition Detector says this identity just came Online: tell its watchers (best effort, off the hot path).
      const userId = conn.userId;
      void notifications.onUserOnline(userId, result.epoch).catch((error: unknown) => {
        logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'online notification dispatch failed');
      });
    }
    return { resumed: result.resumed };
  }

  const visibilityFor = async (conn: Conn): Promise<Visibility> =>
    conn.sessionKind === 'registered' && conn.userId !== undefined
      ? ((await deps.visibilityOf(conn.userId)) ?? 'invisible')
      : 'invisible';

  // ----------------------------------------------------------------------------- limits

  function allowedByBucket(conn: Conn, event: string): boolean {
    const spec = LIMITS[event] ?? (LIMITS['default'] as { capacity: number; perSecond: number });
    const now = Date.now();
    const bucket = conn.buckets.get(event) ?? { tokens: spec.capacity, at: now };
    bucket.tokens = Math.min(spec.capacity, bucket.tokens + ((now - bucket.at) / 1000) * spec.perSecond);
    bucket.at = now;
    conn.buckets.set(event, bucket);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  async function allowedByShared(conn: Conn): Promise<boolean> {
    const minute = Math.floor(Date.now() / 60_000);
    try {
      const n = await ephemeral.incr(
        `rate_limit:ws:${conn.userId ?? 'a'}:${conn.pageSessionId.slice(0, 16)}:${minute}`,
        120_000,
      );
      return n <= settings.identityMessagesPerMinute;
    } catch {
      return true; // the limiter is a shield, not a gate: presence itself needs the store anyway
    }
  }

  // ----------------------------------------------------------------------------- messages

  async function handle(conn: Conn, raw: string): Promise<void> {
    conn.lastSeen = Date.now();
    let parsed: z.infer<typeof clientEvent>;
    try {
      parsed = clientEvent.parse(JSON.parse(raw));
    } catch {
      m?.event('invalid', 'rejected');
      reply(conn, 'invalid');
      return;
    }
    const name = parsed.event;
    if (!allowedByBucket(conn, name) || !(await allowedByShared(conn))) {
      m?.event(name in LIMITS ? name : 'other', 'rate_limited');
      reply(conn, 'rate_limited');
      conn.violations += 1;
      if (conn.violations >= 5) conn.ws.close(CLOSE_RATE_LIMITED, 'rate limited');
      return;
    }
    switch (name) {
      case 'heartbeat': {
        await touch(conn, await visibilityFor(conn));
        send(conn.ws, 'heartbeat.ack');
        m?.event('heartbeat', 'ok');
        return;
      }
      case 'notification.ack': {
        const data = ackData.safeParse(parsed.data);
        if (!data.success || conn.userId === undefined) {
          reply(conn, 'invalid');
          return;
        }
        await notifications.acknowledge(conn.userId, data.data.id);
        m?.event('notification.ack', 'ok');
        return;
      }
      case 'match.join':
      case 'match.cancel':
      case 'call.end':
      case 'match.state': {
        const match = deps.match;
        // Matching is for identified sessions only: an anonymous session has no user and cannot queue.
        if (!match || conn.userId === undefined || conn.sessionKind === 'anonymous') {
          m?.event(name, 'refused');
          reply(conn, match ? 'forbidden' : 'unsupported');
          return;
        }
        try {
          let code: string | null = null;
          const page = conn.pageSessionId;
          if (name === 'match.join') {
            code = await match.join(conn.userId, parsed.data ?? {}, { page, session: conn.sessionRef });
          } else if (name === 'match.cancel') code = await match.cancel(conn.userId, page);
          else if (name === 'call.end') code = await match.endCall(conn.userId, page, parsed.data ?? {});
          else send(conn.ws, 'match.state', await match.state(conn.userId, parsed.data ?? {}, page));
          if (code !== null) reply(conn, code);
          m?.event(name, 'ok');
        } catch (error) {
          deps.logger.warn(
            { error: error instanceof Error ? error.name : 'unknown', event: name },
            'match event failed',
          );
          m?.event(name, 'error');
          reply(conn, 'unavailable'); // generic: nothing about the cause reaches the client
        }
        return;
      }
      case 'signal.offer':
      case 'signal.answer':
      case 'signal.ice_candidate':
      case 'call.connected':
      case 'call.media_state':
      case 'call.next':
      case 'call.quality':
      case 'call.ice_refresh':
      case 'chat.send':
      case 'chat.delivered':
      case 'chat.typing': {
        const call = deps.call;
        if (!call || conn.userId === undefined || conn.sessionKind === 'anonymous') {
          m?.event(name, 'refused');
          reply(conn, call ? 'forbidden' : 'unsupported');
          return;
        }
        if (name !== 'signal.offer' && name !== 'signal.answer' && raw.length > MAX_PLAIN_BYTES) {
          m?.event(name, 'rejected');
          reply(conn, 'invalid');
          return;
        }
        try {
          if (!(await call.holds(conn.userId, conn.pageSessionId))) {
            m?.event(name, 'refused');
            reply(conn, 'other_tab');
            return;
          }
          await callEvent(conn, conn.userId, call, name, parsed.data ?? {});
        } catch (error) {
          // Never the payload: only the event name and the error class.
          deps.logger.warn(
            { error: error instanceof Error ? error.name : 'unknown', event: name },
            'call event failed',
          );
          m?.event(name, 'error');
          reply(conn, 'unavailable');
        }
        return;
      }
      default:
        // Match, signaling and chat events belong to Phases 6 and 7. The reply is generic and reveals nothing.
        m?.event('other', 'unsupported');
        reply(conn, 'unsupported');
    }
  }

  /** One validated call, signaling or chat event. Anything not provably the caller's own call is dropped generically. */
  async function callEvent(
    conn: Conn,
    userId: number,
    call: CallHandlers,
    name: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const drop = (): void => {
      m?.event(name, 'rejected');
      reply(conn, 'invalid');
    };
    switch (name) {
      case 'signal.offer':
      case 'signal.answer': {
        const p = offerAnswer.safeParse(data);
        if (!p.success) return drop();
        const kind = name === 'signal.offer' ? 'offer' : 'answer';
        const payload: Record<string, unknown> = { sdp: p.data.sdp };
        if (p.data.restart) payload.restart = true;
        if (!(await call.signal(userId, kind, p.data.callId, payload))) return drop();
        break;
      }
      case 'signal.ice_candidate': {
        const p = iceCandidate.safeParse(data);
        if (!p.success || !(await call.signal(userId, 'ice_candidate', p.data.callId, { candidate: p.data.candidate })))
          return drop();
        break;
      }
      case 'call.connected': {
        const p = connectedData.safeParse(data);
        if (!p.success || !(await call.connected(userId, p.data.callId, p.data.key, conn.pageSessionId))) return drop();
        break;
      }
      case 'call.media_state': {
        const p = mediaStateData.safeParse(data);
        if (
          !p.success ||
          !(await call.mediaState(userId, p.data.callId, {
            cameraOn: p.data.cameraOn,
            micOn: p.data.micOn,
            ...(p.data.videoPaused ? { videoPaused: true } : {}),
          }))
        )
          return drop();
        break;
      }
      case 'call.quality': {
        const p = qualityData.safeParse(data);
        if (!p.success || !(await call.quality(userId, p.data))) return drop();
        break;
      }
      case 'call.next':
        await call.next(userId);
        break;
      case 'call.ice_refresh': {
        const p = callOnly.safeParse(data);
        const ice = p.success ? await call.refreshIce(userId, p.data.callId) : null;
        if (!ice) return drop();
        send(conn.ws, 'call.ice', { callId: (p as { data: { callId: string } }).data.callId, ice });
        break;
      }
      case 'chat.send': {
        send(conn.ws, 'chat.ack', await call.chatSend(userId, data));
        break;
      }
      case 'chat.delivered':
        if (!(await call.chatDelivered(userId, data))) return drop();
        break;
      default: // chat.typing
        await call.chatTyping(userId, data.callId);
    }
    m?.event(name, 'ok');
  }

  // ----------------------------------------------------------------------------- upgrade

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    void upgrade(req, socket, head);
  });

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const reject = (status: number, text: string, reason: string): void => {
      m?.rejected(reason);
      refuse(socket, status, text);
    };
    socket.on('error', () => undefined);
    if (!accepting) return reject(503, 'Service Unavailable', 'draining');
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://gateway');
    } catch {
      return reject(400, 'Bad Request', 'bad_url');
    }
    if (url.pathname !== '/ws') return reject(404, 'Not Found', 'bad_path');
    if (!isAllowedOrigin(req.headers.origin, settings.publicOrigins)) return reject(403, 'Forbidden', 'origin');
    const pageSessionId = url.searchParams.get('ps') ?? '';
    if (!PAGE_SESSION_RE.test(pageSessionId)) return reject(400, 'Bad Request', 'page_session');

    const cookie = cookieValue(req.headers.cookie, settings.cookieName);
    let session: ResolvedSession | null;
    try {
      session = await deps.resolveSession(cookie);
    } catch {
      return reject(503, 'Service Unavailable', 'session_store');
    }
    // No session means no age flag: the handshake is refused (AD-19).
    if (!session || !cookie) return reject(401, 'Unauthorized', 'no_session');
    if (session.accountStatus === 'deletion_pending') return reject(403, 'Forbidden', 'account_state');
    if (!accepting) return reject(503, 'Service Unavailable', 'draining');

    const subject: Subject =
      session.kind === 'anonymous'
        ? { kind: 'anon', hash: session.tokenHash.toString('hex').slice(0, 32) }
        : { kind: 'user', userId: session.userId as number };
    const conn: Conn = {
      id: randomUUID(),
      ws: undefined as unknown as WebSocket,
      subject,
      userId: session.kind === 'anonymous' ? undefined : session.userId,
      sessionKind: session.kind,
      sessionRef:
        session.kind === 'registered'
          ? session.sessionId
          : session.kind === 'guest'
            ? session.guestSessionId
            : undefined,
      cookie,
      pageSessionId,
      buckets: new Map(),
      lastSeen: Date.now(),
      violations: 0,
    };

    wss.handleUpgrade(req, socket, head, (ws) => {
      (conn as { ws: WebSocket }).ws = ws;
      void accept(conn, session as ResolvedSession);
    });
  }

  async function accept(conn: Conn, session: ResolvedSession): Promise<void> {
    const { ws } = conn;
    ws.on('error', () => ws.terminate());
    // Messages that arrive while the handshake bookkeeping runs are queued and handled in order.
    const queue: string[] = [];
    let ready = false;
    let working = false;
    const pump = async (): Promise<void> => {
      if (working) return;
      working = true;
      try {
        for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
          try {
            await handle(conn, next);
          } catch (error) {
            logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'event handling failed');
            reply(conn, 'unavailable');
          }
        }
      } finally {
        working = false;
      }
    };
    ws.on('message', (data) => {
      queue.push(data.toString());
      if (ready) void pump();
    });
    ws.on('close', () => {
      clients.delete(conn.id);
      settings.onConnectionCountChange?.(clients.size);
      void (async () => {
        await detachUser(conn);
        if (conn.userId !== undefined) deps.call?.pageClosed(conn.userId, conn.pageSessionId);
        // During a drain the lease is left to the grace period too: the client resumes on another instance.
        await presence.disconnect(conn.subject, conn.id).catch((error: unknown) => {
          logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'presence disconnect failed');
        });
      })();
    });

    try {
      clients.set(conn.id, conn);
      settings.onConnectionCountChange?.(clients.size);
      await attachUser(conn);
      const visibility = await visibilityFor(conn);
      const { resumed } = await touch(conn, visibility);
      m?.opened(resumed ? 'resumed' : 'new');
      send(ws, 'session.ready', {
        resumed,
        kind: session.kind,
        ...(session.kind === 'guest' ? { username: session.guestUsername } : {}),
      });
      // The current counter (the periodic broadcast keeps it fresh).
      const count = (await presence.cachedCount()) ?? (await presence.recount());
      send(ws, 'presence.count', { count });
      ready = true;
      void pump();
    } catch (error) {
      logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'connection setup failed');
      m?.rejected('setup_failed');
      ws.close(1011, 'unavailable');
    }
  }

  // ----------------------------------------------------------------------------- timers

  const timers: NodeJS.Timeout[] = [];

  // Idle detection and session re-validation.
  timers.push(
    setInterval(
      () => {
        const now = Date.now();
        for (const conn of clients.values()) {
          if (now - conn.lastSeen > settings.idleTimeoutMs) conn.ws.close(CLOSE_IDLE, 'idle');
        }
      },
      Math.max(250, Math.floor(settings.idleTimeoutMs / 4)),
    ),
  );
  let revalidating = false;
  timers.push(
    setInterval(() => {
      if (revalidating) return;
      revalidating = true;
      void (async () => {
        try {
          for (const conn of [...clients.values()]) {
            try {
              const session = await deps.resolveSession(conn.cookie);
              const same =
                session !== null &&
                session.accountStatus !== 'deletion_pending' &&
                (conn.sessionRef === undefined ||
                  (session.kind === 'registered' ? session.sessionId : session.guestSessionId) === conn.sessionRef);
              if (!same) {
                send(conn.ws, 'session.revoked');
                conn.ws.close(CLOSE_SESSION_ENDED, 'session ended');
              }
            } catch {
              // The session store is unreachable: keep the connection, the next round decides.
            }
          }
        } finally {
          revalidating = false;
        }
      })();
    }, settings.revalidateMs),
  );

  // Gateway-instance heartbeat and the store-reset detector (valkey-design.md §4.3, §9).
  let housekeeping = false;
  const housekeep = async (): Promise<void> => {
    if (housekeeping || draining) return;
    housekeeping = true;
    try {
      await ephemeral.setWithTtl(`connection:gateway:${settings.instanceId}`, String(Date.now()), 30_000);
      const current = await ephemeral.storeEpoch();
      if (knownEpoch !== undefined && (current.reset || current.epoch !== knownEpoch)) {
        logger.warn('Valkey store reset detected by the gateway; rebuilding leases and asking clients to resync');
        m?.storeReset?.();
        await notifications.beginRecoveryWindow();
        for (const conn of clients.values()) {
          await touch(conn, await visibilityFor(conn)).catch(() => undefined);
          send(conn.ws, 'session.resync');
        }
      }
      knownEpoch = current.epoch;
    } catch {
      // Valkey is unreachable; the next round tries again and connections keep their grace.
    } finally {
      housekeeping = false;
    }
  };
  await housekeep();
  timers.push(setInterval(() => void housekeep(), settings.housekeepingMs));

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(settings.port, settings.host, () => resolve());
  });

  return {
    server,
    connectionCount: () => clients.size,
    async drain(graceMs) {
      accepting = false;
      draining = true;
      for (const t of timers) clearInterval(t);
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const conn of clients.values()) conn.ws.close(CLOSE_SERVICE_RESTART, 'server restarting');
      const deadline = Date.now() + graceMs;
      while (clients.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
      for (const conn of clients.values()) conn.ws.terminate();
      await offCount().catch(() => undefined);
      for (const off of userSubs.values()) await off().catch(() => undefined);
      userSubs.clear();
      wss.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
