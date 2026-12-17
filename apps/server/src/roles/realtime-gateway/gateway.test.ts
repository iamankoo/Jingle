import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { CHANNELS } from '../../infra/bus/event-bus.js';
import type { ResolvedSession } from '../../modules/identity-access/index.js';
import type { ConnectInfo, PresenceService } from '../../modules/presence/index.js';
import type { NotificationService } from '../../modules/notifications/index.js';
import { createLogger } from '../../observability/logger.js';
import { createMemoryBus } from '../../../test/support/memory-bus.js';
import { createMemoryEphemeral } from '../../../test/support/memory-ephemeral.js';
import {
  CLOSE_IDLE,
  CLOSE_RATE_LIMITED,
  CLOSE_SERVICE_RESTART,
  CLOSE_SESSION_ENDED,
  cookieValue,
  DEFAULT_GATEWAY_TIMING,
  startGateway,
  type Gateway,
  type GatewaySettings,
} from './gateway.js';

const ORIGIN = 'http://localhost:5173';
const COOKIE = 'jm_sid';
let gateway: Gateway | undefined;

afterEach(async () => {
  await gateway?.drain(100).catch(() => undefined);
  gateway = undefined;
});

const session = (over: Partial<ResolvedSession> & { kind: ResolvedSession['kind'] }): ResolvedSession => ({
  token: 't',
  tokenHash: createHash('sha256')
    .update(String(over.userId ?? 'anon'))
    .digest(),
  ageConfirmedAt: new Date(),
  csrfToken: 'c',
  ...over,
});
const SESSIONS: Record<string, ResolvedSession> = {
  anon: session({ kind: 'anonymous' }),
  guest: session({ kind: 'guest', userId: 7, guestSessionId: 'g-7', guestUsername: 'Gus' }),
  reg: session({ kind: 'registered', userId: 42, sessionId: 's-42', accountStatus: 'active' }),
  reg2: session({ kind: 'registered', userId: 42, sessionId: 's-42b', accountStatus: 'active' }),
  pending: session({ kind: 'registered', userId: 43, sessionId: 's-43', accountStatus: 'deletion_pending' }),
};

function fakes() {
  const calls: ConnectInfo[] = [];
  const disconnects: string[] = [];
  const presence = {
    settings: {},
    async connect(info: ConnectInfo) {
      calls.push(info);
      return { created: true, epoch: 1, flap: false, resumed: false, visibility: info.visibility, announce: false };
    },
    async disconnect(_s: unknown, id: string) {
      disconnects.push(id);
      return true;
    },
    cachedCount: async () => 5,
    recount: async () => 5,
  } as unknown as PresenceService;
  const acked: string[] = [];
  const notifications = {
    async acknowledge(_w: number, id: string) {
      acked.push(id);
      return true;
    },
    beginRecoveryWindow: async () => undefined,
    onUserOnline: async () => ({ delivered: 0, skipped: {} }),
  } as unknown as NotificationService;
  const bus = createMemoryBus();
  const sessions = new Map(Object.entries(SESSIONS));
  return { calls, disconnects, presence, acked, notifications, bus, sessions };
}

async function start(over: Partial<GatewaySettings> = {}, f = fakes()) {
  const settings: GatewaySettings = {
    host: '127.0.0.1',
    port: 0,
    appEnv: 'development',
    publicOrigins: [ORIGIN],
    instanceId: 'gw-test',
    cookieName: COOKIE,
    ...DEFAULT_GATEWAY_TIMING,
    ...over,
  };
  gateway = await startGateway(settings, {
    resolveSession: async (cookie) => (cookie ? (f.sessions.get(cookie) ?? null) : null),
    presence: f.presence,
    notifications: f.notifications,
    visibilityOf: async () => 'online',
    bus: f.bus,
    ephemeral: createMemoryEphemeral(),
    logger: createLogger({ level: 'silent', role: 'realtime-gateway', instanceId: 'gw-test' }),
  });
  const port = (gateway.server.address() as AddressInfo).port;
  return { f, url: (ps = 'page-session-1') => `ws://127.0.0.1:${port}/ws?ps=${ps}`, port };
}

interface Client {
  ws: WebSocket;
  events: { event: string; data?: Record<string, unknown> }[];
  closed: Promise<number>;
  waitFor(event: string): Promise<{ event: string; data?: Record<string, unknown> }>;
}

function open(url: string, opts: { cookie?: string; origin?: string | null } = {}): Promise<Client> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (opts.cookie) headers['cookie'] = `${COOKIE}=${opts.cookie}`;
    const ws = new WebSocket(url, { headers, origin: opts.origin === null ? undefined : (opts.origin ?? ORIGIN) });
    const events: Client['events'] = [];
    const waiters: { event: string; resolve: (e: Client['events'][number]) => void }[] = [];
    ws.on('message', (raw) => {
      const e = JSON.parse(raw.toString()) as Client['events'][number];
      events.push(e);
      for (const w of [...waiters]) {
        if (w.event === e.event) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(e);
        }
      }
    });
    const closed = new Promise<number>((r) => ws.once('close', (c) => r(c)));
    ws.once('open', () =>
      resolve({
        ws,
        events,
        closed,
        waitFor: (event) => {
          const seen = events.find((e) => e.event === event);
          if (seen) return Promise.resolve(seen);
          return new Promise((res, rej) => {
            waiters.push({ event, resolve: res });
            setTimeout(() => rej(new Error(`timed out waiting for ${event}`)), 3000);
          });
        },
      }),
    );
    ws.once('unexpected-response', (_req, res) => reject(new Error(`status ${res.statusCode}`)));
    ws.once('error', reject);
  });
}

describe('cookie parsing', () => {
  it('reads one cookie by name and ignores others and malformed values', () => {
    expect(cookieValue('a=1; jm_sid=abc.def; b=2', 'jm_sid')).toBe('abc.def');
    expect(cookieValue('jm_sid=%E0%A4%A', 'jm_sid')).toBeUndefined();
    expect(cookieValue(undefined, 'jm_sid')).toBeUndefined();
    expect(cookieValue('x=1', 'jm_sid')).toBeUndefined();
  });
});

describe('Realtime Gateway handshake (task 5.1)', () => {
  it('refuses a foreign or missing Origin with 403', async () => {
    const { url } = await start();
    await expect(open(url(), { cookie: 'reg', origin: 'https://evil.example' })).rejects.toThrow('status 403');
    await expect(open(url(), { cookie: 'reg', origin: null })).rejects.toThrow('status 403');
  });

  it('refuses a connection with no session (no age flag) with 401, and an unknown session too', async () => {
    const { url } = await start();
    await expect(open(url())).rejects.toThrow('status 401');
    await expect(open(url(), { cookie: 'nope' })).rejects.toThrow('status 401');
  });

  it('refuses a bad path and a bad page-session id', async () => {
    const { url, port } = await start();
    await expect(open(`ws://127.0.0.1:${port}/other?ps=page-session-1`, { cookie: 'reg' })).rejects.toThrow(
      'status 404',
    );
    await expect(open(url('x'), { cookie: 'reg' })).rejects.toThrow('status 400');
    await expect(open(`ws://127.0.0.1:${port}/ws`, { cookie: 'reg' })).rejects.toThrow('status 400');
  });

  it('refuses an account that is pending deletion (ordinary activity is blocked)', async () => {
    const { url } = await start();
    await expect(open(url(), { cookie: 'pending' })).rejects.toThrow('status 403');
  });

  it('accepts a registered session: session.ready, the current count, a lease for the identity', async () => {
    const { url, f } = await start();
    const c = await open(url(), { cookie: 'reg' });
    const ready = await c.waitFor('session.ready');
    expect(ready.data).toMatchObject({ resumed: false, kind: 'registered' });
    expect(JSON.stringify(ready)).not.toMatch(/42|s-42/); // no internal id, no session id
    expect((await c.waitFor('presence.count')).data).toEqual({ count: 5 });
    expect(f.calls[0]).toMatchObject({
      subject: { kind: 'user', userId: 42 },
      visibility: 'online',
      sessionKind: 'registered',
      pageSessionId: 'page-session-1',
    });
    c.ws.close();
  });

  it('an anonymous session (no username) receives the count and has no identity, no user channel', async () => {
    const { url, f } = await start();
    const c = await open(url(), { cookie: 'anon' });
    await c.waitFor('session.ready');
    expect((await c.waitFor('presence.count')).data).toEqual({ count: 5 });
    expect(f.calls[0]?.subject.kind).toBe('anon');
    expect(f.bus.channels().some((ch) => ch.startsWith('bus:deliver:user:'))).toBe(false);
    c.ws.close();
  });

  it('a guest is never announced: its presence is registered as invisible, whatever the profile says', async () => {
    const { url, f } = await start();
    const c = await open(url(), { cookie: 'guest' });
    await c.waitFor('session.ready');
    expect(f.calls[0]).toMatchObject({ visibility: 'invisible', sessionKind: 'guest' });
    c.ws.close();
  });
});

describe('events, heartbeats and limits (tasks 5.2, 5.3)', () => {
  it('a heartbeat refreshes the lease and is acknowledged', async () => {
    const { url, f } = await start();
    const c = await open(url(), { cookie: 'reg' });
    await c.waitFor('presence.count');
    const before = f.calls.length;
    c.ws.send(JSON.stringify({ event: 'heartbeat' }));
    await c.waitFor('heartbeat.ack');
    expect(f.calls.length).toBe(before + 1);
    c.ws.close();
  });

  it('answers malformed, unknown and over-long events with a generic error and never crashes', async () => {
    const { url } = await start();
    const c = await open(url(), { cookie: 'reg' });
    await c.waitFor('presence.count');
    c.ws.send('not json');
    c.ws.send(JSON.stringify({ event: 'match.join', data: { x: 1 } }));
    c.ws.send(JSON.stringify({ event: 'heartbeat', extra: true }));
    await new Promise((r) => setTimeout(r, 150));
    const errors = c.events.filter((e) => e.event === 'error').map((e) => e.data?.['code']);
    expect(errors).toEqual(['invalid', 'unsupported', 'invalid']);
    // Only signaling may carry more than 4 KiB (an SDP); any other event over that size is refused, the socket stays.
    c.ws.send(JSON.stringify({ event: 'notification.ack', data: { id: 'x'.repeat(5000) } }));
    await new Promise((r) => setTimeout(r, 100));
    expect(c.events.filter((e) => e.event === 'error')).toHaveLength(errors.length + 1);
    c.ws.send('x'.repeat(20_000)); // beyond the payload limit
    expect(await c.closed).toBe(1009);
  });

  it('acknowledges a notification only through the authenticated identity', async () => {
    const { url, f } = await start();
    const c = await open(url(), { cookie: 'reg' });
    await c.waitFor('presence.count');
    c.ws.send(JSON.stringify({ event: 'notification.ack', data: { id: 'abc' } }));
    c.ws.send(JSON.stringify({ event: 'notification.ack', data: { id: 'abc', userId: 1 } })); // a claimed identity is refused
    await new Promise((r) => setTimeout(r, 150));
    expect(f.acked).toEqual(['abc']);
    expect(c.events.filter((e) => e.event === 'error')).toHaveLength(1);
    c.ws.close();
  });

  it('rate-limits a flood, then closes the connection', async () => {
    const { url } = await start();
    const c = await open(url(), { cookie: 'reg' });
    await c.waitFor('presence.count');
    for (let i = 0; i < 30; i += 1) c.ws.send(JSON.stringify({ event: 'heartbeat' }));
    expect(await c.closed).toBe(CLOSE_RATE_LIMITED);
    expect(c.events.some((e) => e.event === 'error' && e.data?.['code'] === 'rate_limited')).toBe(true);
  });

  it('closes a silent connection after the idle timeout', async () => {
    const { url } = await start({ idleTimeoutMs: 400 });
    const c = await open(url(), { cookie: 'reg' });
    expect(await c.closed).toBe(CLOSE_IDLE);
  });

  it('releases the presence connection when the client leaves (the grace period then applies)', async () => {
    const { url, f } = await start();
    const c = await open(url(), { cookie: 'reg' });
    await c.waitFor('presence.count');
    c.ws.close();
    await c.closed;
    await new Promise((r) => setTimeout(r, 100));
    expect(f.disconnects).toHaveLength(1);
    expect(gateway?.connectionCount()).toBe(0);
  });
});

describe('deliveries from the event bus (task 5.2)', () => {
  it('delivers to every connection of the identity and to nobody else', async () => {
    const { url, f } = await start();
    const a1 = await open(url('page-session-1'), { cookie: 'reg' });
    const a2 = await open(url('page-session-2'), { cookie: 'reg2' }); // same identity (42), another tab
    const other = await open(url('page-session-3'), { cookie: 'guest' });
    await Promise.all([a1, a2, other].map((c) => c.waitFor('presence.count')));
    const receivers = await f.bus.publish(
      CHANNELS.deliverUser(42),
      JSON.stringify({
        t: 'event',
        name: 'notification.saved_user_online',
        data: { id: 'x', ref: 'r', username: 'Maya' },
      }),
    );
    expect(receivers).toBe(1); // one subscription per identity on this instance
    expect((await a1.waitFor('notification.saved_user_online')).data).toMatchObject({ username: 'Maya' });
    await a2.waitFor('notification.saved_user_online');
    await new Promise((r) => setTimeout(r, 100));
    expect(other.events.some((e) => e.event === 'notification.saved_user_online')).toBe(false);
    [a1, a2, other].forEach((c) => c.ws.close());
  });

  it('closes only the revoked session, at once, with session.revoked', async () => {
    const { url, f } = await start();
    const a1 = await open(url('page-session-1'), { cookie: 'reg' });
    const a2 = await open(url('page-session-2'), { cookie: 'reg2' });
    await Promise.all([a1, a2].map((c) => c.waitFor('presence.count')));
    await f.bus.publish(CHANNELS.deliverUser(42), JSON.stringify({ t: 'revoke', sessionId: 's-42' }));
    expect(await a1.closed).toBe(CLOSE_SESSION_ENDED);
    expect(a1.events.some((e) => e.event === 'session.revoked')).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    expect(a2.ws.readyState).toBe(WebSocket.OPEN);
    a2.ws.close();
  });

  it('broadcasts the counter to every connection, anonymous ones included', async () => {
    const { url, f } = await start();
    const a = await open(url('page-session-1'), { cookie: 'anon' });
    const b = await open(url('page-session-2'), { cookie: 'reg' });
    await Promise.all([a, b].map((c) => c.waitFor('presence.count')));
    await f.bus.publish(CHANNELS.broadcastCount, '12');
    await new Promise((r) => setTimeout(r, 100));
    for (const c of [a, b])
      expect(c.events.filter((e) => e.event === 'presence.count').at(-1)?.data).toEqual({ count: 12 });
    await f.bus.publish(CHANNELS.broadcastCount, 'not a number');
    await new Promise((r) => setTimeout(r, 50));
    expect(a.events.filter((e) => e.event === 'presence.count')).toHaveLength(2);
    [a, b].forEach((c) => c.ws.close());
  });

  it('stops listening for an identity when its last connection closes', async () => {
    const { url, f } = await start();
    const c = await open(url(), { cookie: 'reg' });
    await c.waitFor('presence.count');
    expect(f.bus.channels()).toContain(CHANNELS.deliverUser(42));
    c.ws.close();
    await c.closed;
    await new Promise((r) => setTimeout(r, 100));
    expect(f.bus.channels()).not.toContain(CHANNELS.deliverUser(42));
  });
});

describe('re-validation and draining (tasks 5.1, 5.3)', () => {
  it('closes a connection whose session stopped being valid at the next re-validation', async () => {
    const { url, f } = await start({ revalidateMs: 150 });
    const c = await open(url(), { cookie: 'reg' });
    await c.waitFor('presence.count');
    f.sessions.delete('reg');
    expect(await c.closed).toBe(CLOSE_SESSION_ENDED);
  });

  it('drains: stops accepting, sends 1012 to clients, and closes', async () => {
    const { url, f } = await start();
    const clients = await Promise.all([
      open(url('page-session-1'), { cookie: 'reg' }),
      open(url('page-session-2'), { cookie: 'anon' }),
    ]);
    const g = gateway as Gateway;
    await g.drain(2000);
    gateway = undefined;
    expect(await Promise.all(clients.map((c) => c.closed))).toEqual([CLOSE_SERVICE_RESTART, CLOSE_SERVICE_RESTART]);
    expect(g.connectionCount()).toBe(0);
    expect(f.bus.channels()).toEqual([]);
    await expect(open(url(), { cookie: 'reg' })).rejects.toThrow();
  });
});
