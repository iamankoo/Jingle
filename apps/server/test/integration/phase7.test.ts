/* eslint-disable @typescript-eslint/no-non-null-assertion -- test lookups of rows the same test just created */
/**
 * Phase 7: signaling, TURN credentials, call lifecycle, chat and Recent Users against REAL PostgreSQL and Valkey.
 *
 * Real WebSocket connections reach gateway instances running in this process, a real outbox dispatcher runs the
 * enforcement consumers, and several composed service instances (each with its own Valkey connection) run the
 * matching pass concurrently, as several worker processes would. Sessions come from the real HTTP API.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createFileLedger } from '../../src/infra/aril-ledger/file-ledger.js';
import { buildHttpApi } from '../../src/http/app.js';
import type { EphemeralStore } from '../../src/infra/ephemeral/ephemeral-store.js';
import { OutboxDispatcher } from '../../src/infra/outbox/outbox-dispatcher.js';
import {
  createArgon2Hasher,
  createKeyedHash,
  extendCeilingIfNeeded,
  type IdentityPolicy,
} from '../../src/modules/identity-access/index.js';
import {
  createNotificationService,
  type NotificationService,
  type NotificationSettings,
} from '../../src/modules/notifications/index.js';
import {
  createPresenceService,
  type PresenceService,
  type PresenceSettings,
} from '../../src/modules/presence/index.js';
import { readVisibility } from '../../src/modules/profile-preferences/index.js';
import { createLogger } from '../../src/observability/logger.js';
import { composeServices, type ComposedServices } from '../../src/roles/compose.js';
import { DEFAULT_GATEWAY_TIMING, startGateway, type Gateway } from '../../src/roles/realtime-gateway/gateway.js';
import { callHandlers } from '../../src/roles/realtime-gateway/call-handlers.js';
import { matchHandlers } from '../../src/roles/realtime-gateway/match-handlers.js';
import { realtimeOutboxHandlers } from '../../src/roles/realtime/outbox-handlers.js';
import { matchingOutboxHandlers } from '../../src/roles/realtime/matching-handlers.js';
import { verifyTurnCredential, type IceSettings } from '../../src/modules/call-orchestrator/index.js';
import { appStore, bus, eventually, ownerStore, resetDatabase, sleep, valkey } from './helpers.js';
import { findLeaks } from '../support/identifier-scan.js';

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct horse battery staple';
const COOKIE = 'jm_sid';

const POLICY: IdentityPolicy = {
  anonymousTtlS: 3600,
  guestTtlS: 3600,
  registeredIdleTtlS: 3600,
  registeredAbsoluteTtlS: 86_400,
  cacheTtlS: 300,
  touchIntervalS: 1,
  sessionRetentionS: 0,
  throttle: {
    loginAccountFree: 3,
    loginSourceFree: 1000,
    baseDelayS: 2,
    maxDelayS: 8,
    failureWindowS: 900,
    agePerSource10Min: 10_000,
    guestPerSourceHour: 10_000,
    registerPerSourceHour: 10_000,
  },
};
/** Shortened but proportionate: lease 2.5 s, grace 0.9 s, debounce 0.4 s. */
const PRESENCE: PresenceSettings = {
  leaseTtlMs: 2500,
  connectionTtlMs: 5000,
  graceMs: 900,
  debounceMs: 400,
  epochTtlMs: 10_000,
  countTtlMs: 5000,
};
const NOTIFY: NotificationSettings = { dedupTtlMs: 10_000, cooldownMs: 2500, recoveryWindowMs: 1500, batchSize: 50 };

const TURN_SECRET = 'integration-turn-shared-secret';
const ICE: IceSettings = {
  stunUrls: ['stun:stun.test:3478'],
  turnUrls: ['turn:turn.test:3478?transport=udp'],
  turnSecret: TURN_SECRET,
  credentialTtlS: 600,
  relayOnly: false,
};

const logLines: string[] = [];
const transcript: string[] = [];
/** Every WebSocket frame any test client received, exactly as it came over the wire. */
const wireFrames: string[] = [];
/** The internal identifiers of every identity the suite created (read from the database after each test). */
const seededArils = new Map<number, string>();
const logger = createLogger(
  { level: 'debug', role: 'realtime-gateway', instanceId: 'test' },
  { write: (l: string) => void logLines.push(l) },
);
const app = appStore(10);
const owner = ownerStore();
let dir: string;
let nextIp = (Math.floor(Math.random() * 60_000) + 1) | 0;
let nextEmail = 1;
let nextName = 1;
const uniqueEmail = () => `p7.${process.pid}.${Date.now()}.${nextEmail++}@Example.com`;
const uniqueName = () => `P7u${process.pid % 1000}${Date.now() % 100_000}${nextName++}`.slice(0, 20);

// ----------------------------------------------------------------------------------------- the stack

interface Instance {
  readonly gateway: Gateway;
  readonly port: number;
  readonly eph: EphemeralStore;
  readonly presence: PresenceService;
  readonly notifications: NotificationService;
  readonly services: ComposedServices;
  close(): Promise<void>;
}

const closers: (() => Promise<void>)[] = [];
let primary: Instance;
let api: Awaited<ReturnType<typeof buildHttpApi>>;
let probe: EphemeralStore; // an independent Valkey connection for assertions

function composeFor(eph: EphemeralStore) {
  const eventBus = bus(eph);
  const services = composeServices({
    durable: app,
    ephemeral: eph,
    bus: eventBus,
    policy: POLICY,
    hasher: createArgon2Hasher({ memoryKiB: 1024, timeCost: 1, parallelism: 1, maxConcurrency: 4 }),
    keyedHash: createKeyedHash('integration-keyed-hash-secret'),
    logger,
    ice: ICE,
  });
  const presence = createPresenceService(eph, PRESENCE);
  const notifications = createNotificationService({
    durable: app,
    ephemeral: eph,
    bus: eventBus,
    presence,
    social: services.social,
    logger,
    settings: NOTIFY,
  });
  return { eventBus, services, presence, notifications };
}

async function startInstance(name: string, over: Partial<Parameters<typeof startGateway>[0]> = {}): Promise<Instance> {
  const eph = valkey(`phase7-${name}`);
  const { eventBus, services, presence, notifications } = composeFor(eph);
  const gateway = await startGateway(
    {
      host: '127.0.0.1',
      port: 0,
      appEnv: 'test',
      publicOrigins: [ORIGIN],
      instanceId: name,
      cookieName: COOKIE,
      ...DEFAULT_GATEWAY_TIMING,
      heartbeatIntervalMs: 300,
      idleTimeoutMs: 20_000,
      revalidateMs: 60_000,
      housekeepingMs: 200,
      ...over,
    },
    {
      resolveSession: (cookie) => services.identity.resolve(cookie),
      presence,
      notifications,
      visibilityOf: (userId) => readVisibility(app, userId),
      bus: eventBus,
      ephemeral: eph,
      logger,
      match: matchHandlers(services, app, presence),
      call: callHandlers(services, app, { presence }),
    },
  );
  const instance: Instance = {
    gateway,
    port: (gateway.server.address() as AddressInfo).port,
    eph,
    presence,
    notifications,
    services,
    async close() {
      await gateway.drain(500).catch(() => undefined);
      await eventBus.close();
      await eph.close();
    },
  };
  closers.push(() => instance.close());
  return instance;
}

// ----------------------------------------------------------------------------------------- a browser

class Browser {
  readonly jar = new Map<string, string>();
  csrf: string | undefined;
  email = '';
  username = '';
  userId = 0;
  /** The tab that sends this browser's HTTP requests (the last one connected, unless a test sets it). */
  page = '';
  readonly ip = `10.${(nextIp >> 16) & 255}.${(nextIp >> 8) & 255}.${nextIp++ & 255}`;

  async request(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) {
    const headers: Record<string, string> = { origin: ORIGIN };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.jar.size > 0) headers['cookie'] = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.csrf) headers['x-csrf-token'] = this.csrf;
    if (this.page) headers['x-page-session'] = this.page;
    const res = await api.inject({
      method,
      url,
      headers,
      remoteAddress: this.ip,
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    transcript.push(`${method} ${url} -> ${res.statusCode} ${res.body}`);
    const raw = res.headers['set-cookie'];
    for (const line of Array.isArray(raw) ? raw : raw ? [raw] : []) {
      const [pair = ''] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (value === '' || /Max-Age=0\b/i.test(line)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(res.body) as Record<string, unknown>;
    } catch {
      /* empty */
    }
    if (typeof parsed['csrfToken'] === 'string') this.csrf = parsed['csrfToken'];
    return { status: res.statusCode, body: parsed };
  }
  get cookie(): string {
    return this.jar.get(COOKIE) ?? '';
  }
  static async anonymous(): Promise<Browser> {
    const b = new Browser();
    expect((await b.request('POST', '/v1/session/age', { adult: true })).status).toBe(200);
    return b;
  }
  static async registered(): Promise<Browser> {
    const b = await Browser.anonymous();
    b.email = uniqueEmail();
    b.username = uniqueName();
    const r = await b.request('POST', '/v1/account/register', {
      username: b.username,
      email: b.email,
      password: PASSWORD,
      confirmPassword: PASSWORD,
    });
    expect(r.status).toBe(200);
    b.userId = Number(
      (
        await owner.query<{ user_id: string }>(
          'SELECT user_id::text FROM identity.credentials WHERE email_normalized = $1',
          [b.email.toLowerCase()],
        )
      ).rows[0]!.user_id,
    );
    await track(b.userId);
    return b;
  }
  static async guest(): Promise<Browser> {
    const b = await Browser.anonymous();
    b.username = uniqueName();
    expect((await b.request('POST', '/v1/session/guest', { username: b.username })).status).toBe(200);
    b.userId = Number(
      (
        await owner.query<{ user_id: string }>(
          'SELECT user_id::text FROM identity.guest_sessions WHERE username = $1',
          [b.username],
        )
      ).rows[0]!.user_id,
    );
    await track(b.userId);
    return b;
  }
}

// ----------------------------------------------------------------------------------------- a socket

interface Msg {
  event: string;
  data?: Record<string, unknown>;
}
interface Client {
  ws: WebSocket;
  events: Msg[];
  closed: Promise<number>;
  waitFor(event: string, timeoutMs?: number): Promise<Msg>;
  count(event: string): number;
  send(event: string, data?: Record<string, unknown>): void;
  close(): Promise<void>;
}
const sockets: Client[] = [];
const created: number[] = [];
/** The key names of one identity (ids restart at each database reset, so a previous run may have left some behind). */
const identityKeys = (id: number) => [
  `presence:lease:${id}`,
  `presence:epoch:${id}`,
  `presence:flap:${id}`,
  `connection:by-user:${id}`,
  `connection:grace:${id}`,
];
async function track(id: number): Promise<void> {
  await probe.del(...identityKeys(id));
  created.push(id);
}
let pageCounter = 0;

async function clearMatchKeys(): Promise<void> {
  for (const pattern of ['match:*', 'call:*']) {
    let cursor = '0';
    do {
      const [next, keys] = await probe.client.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
      cursor = next;
      if (keys.length > 0) await probe.del(...keys);
    } while (cursor !== '0');
  }
}

function connect(
  inst: Instance,
  browser: Browser | { cookie: string },
  opts: { origin?: string | null; ps?: string } = {},
): Promise<Client> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (browser.cookie) headers['cookie'] = `${COOKIE}=${browser.cookie}`;
    const ps = opts.ps ?? `page-${process.pid}-${++pageCounter}`;
    if (browser instanceof Browser) browser.page = ps;
    const ws = new WebSocket(`ws://127.0.0.1:${inst.port}/ws?ps=${ps}`, {
      headers,
      origin: opts.origin === null ? undefined : (opts.origin ?? ORIGIN),
    });
    const events: Msg[] = [];
    const waiters: { event: string; resolve: (m: Msg) => void }[] = [];
    ws.on('message', (raw) => {
      wireFrames.push(raw.toString());
      const m = JSON.parse(raw.toString()) as Msg;
      events.push(m);
      for (const w of [...waiters]) {
        if (w.event === m.event) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(m);
        }
      }
    });
    const closed = new Promise<number>((r) => ws.once('close', (c) => r(c)));
    ws.once('open', () => {
      const client: Client = {
        ws,
        events,
        closed,
        waitFor: (event, timeoutMs = 5000) => {
          const seen = events.find((e) => e.event === event);
          if (seen) return Promise.resolve(seen);
          return new Promise((res, rej) => {
            waiters.push({ event, resolve: res });
            setTimeout(() => rej(new Error(`timed out waiting for ${event}`)), timeoutMs);
          });
        },
        count: (event) => events.filter((e) => e.event === event).length,
        send: (event, data) => ws.send(JSON.stringify(data === undefined ? { event } : { event, data })),
        async close() {
          if (ws.readyState === WebSocket.OPEN) ws.close();
          await closed;
        },
      };
      sockets.push(client);
      resolve(client);
    });
    ws.once('unexpected-response', (_req, res) => reject(new Error(`status ${res.statusCode}`)));
    ws.once('error', reject);
  });
}

/** Connected and past the handshake (session.ready and the first count received). */
async function ready(inst: Instance, browser: Browser, opts: { ps?: string } = {}): Promise<Client> {
  const c = await connect(inst, browser, opts);
  await c.waitFor('session.ready');
  await c.waitFor('presence.count');
  return c;
}

/** The browser's 15 s heartbeat, scaled to the shortened lease: keeps `c` alive until it closes. */
function keepAlive(c: Client, everyMs = 1500): void {
  const timer = setInterval(() => {
    if (c.ws.readyState === WebSocket.OPEN) c.send('heartbeat');
  }, everyMs);
  void c.closed.then(() => clearInterval(timer));
}

const goOnline = async (b: Browser) => void (await primary.services.profiles.setVisibility(b.userId, 'online'));

beforeAll(async () => {
  await resetDatabase();
  dir = await mkdtemp(join(tmpdir(), 'jingle-phase7-'));
  await extendCeilingIfNeeded(app, createFileLedger(join(dir, 'ledger')));
  probe = valkey('phase7-probe');
  primary = await startInstance('gw-a');
  await clearMatchKeys(); // a previous run (or a browser test) may have left queue entries behind
  api = await buildHttpApi({
    config: { PUBLIC_ORIGINS: [ORIGIN], CLIENT_IP_XFF_POSITION: 0 },
    logger,
    readiness: { report: async () => ({ role: 'http-api', status: 'ready', checks: [] }) },
    identity: {
      service: primary.services.identity,
      durable: app,
      cookieSecure: false,
      under18CookieTtlS: 86_400,
      account: {
        profiles: primary.services.profiles,
        social: primary.services.social,
        references: primary.services.references,
        presence: primary.presence,
        requests: primary.services.requests,
        calls: primary.services.orchestrator,
        lifecycleHooks: primary.services.lifecycleHooks,
      },
    },
  });
  // The Phase 5 consumers, as the Background Workers run them (their own Valkey connection and bus).
  const workerEph = valkey('phase7-worker');
  const w = composeFor(workerEph);
  const dispatcher = new OutboxDispatcher(
    {
      instanceId: 'worker-test',
      batchSize: 20,
      leaseMs: 30_000,
      pollIntervalMs: 50,
      backoffBaseMs: 20,
      backoffCapMs: 100,
      maxAttempts: 5,
    },
    { store: app, bus: w.eventBus, logger },
    [
      ...w.services.social.outboxHandlers(),
      ...matchingOutboxHandlers({
        durable: app,
        orchestrator: w.services.orchestrator,
        matchmaking: w.services.matchmaking,
        requests: w.services.requests,
      }),
      ...realtimeOutboxHandlers({ bus: w.eventBus, presence: w.presence, notifications: w.notifications, logger }),
    ],
  );
  await dispatcher.start();
  closers.push(async () => {
    await dispatcher.stop();
    await w.eventBus.close();
    await workerEph.close();
  });
}, 120_000);

afterEach(async () => {
  for (const s of sockets.splice(0)) await s.close().catch(() => undefined);
  for (const row of (
    await owner.query<{ user_id: string; aril_id: string }>('SELECT user_id, aril_id FROM identity.users')
  ).rows)
    seededArils.set(Number(row.user_id), row.aril_id);
  await sleep(150); // the servers finish their close handling (it may re-score leases) before the wipe
  // The ACL denies KEYS (as in production), so the keys of the users this test made are named explicitly.
  const stale = ['presence:live', 'presence:anon', 'presence:count', 'notification:suppress-until'];
  for (const id of created.splice(0)) stale.push(...identityKeys(id));
  await probe.del(...stale);
  await owner.query('DELETE FROM matching.matches');
  await owner.query('DELETE FROM matching.match_searches');
  await owner.query('DELETE FROM social.connection_requests');
  await clearMatchKeys();
});

afterAll(async () => {
  await api.close();
  for (const close of closers.reverse()) await close().catch(() => undefined);
  await probe.close();
  await app.close();
  await owner.close();
  await rm(dir, { recursive: true, force: true });
});

// ----------------------------------------------------------------------------------------- helpers

const mm = () => primary.services.matchmaking;
const enqueue = (b: Browser, prefs: Record<string, unknown> = {}) => mm().join(b.userId, prefs);
const cnt = async (sql: string, values: unknown[] = []): Promise<number> =>
  Number((await owner.query<{ n: string }>(sql, values)).rows[0]!.n);
const reservationCount = (userId: number) =>
  cnt('SELECT count(*)::text AS n FROM matching.match_reservations WHERE user_id = $1', [userId]);
const searchCount = (userId: number) =>
  cnt('SELECT count(*)::text AS n FROM matching.match_searches WHERE user_id = $1', [userId]);
const matchesTotal = () => cnt('SELECT count(*)::text AS n FROM matching.matches');

/** Runs passes until one reserves something (or gives up). */
async function passUntil(min = 1, tries = 8): Promise<number> {
  let total = 0;
  for (let i = 0; i < tries && total < min; i += 1) total += (await mm().runPass()).reserved;
  return total;
}

/** A registered user with a live socket that keeps its lease alive and has chosen to be visible. */
async function online(): Promise<{ b: Browser; c: Client }> {
  const b = await Browser.registered();
  await goOnline(b);
  const c = await ready(primary, b);
  keepAlive(c);
  return { b, c };
}

// ----------------------------------------------------------------------------------------- a matched call

interface Matched {
  readonly a: { b: Browser; c: Client };
  readonly b: { b: Browser; c: Client };
  readonly callId: string;
  readonly offerer: { b: Browser; c: Client };
  readonly answerer: { b: Browser; c: Client };
  readonly found: Map<Client, Msg>;
}

async function matched(): Promise<Matched> {
  const a = await online();
  const b = await online();
  await enqueue(a.b);
  await enqueue(b.b);
  expect(await passUntil()).toBe(1);
  const fa = await a.c.waitFor('match.found');
  const fb = await b.c.waitFor('match.found');
  const callId = fa.data!['callId'] as string;
  const offerer = fa.data!['role'] === 'offerer' ? a : b;
  return {
    a,
    b,
    callId,
    offerer,
    answerer: offerer === a ? b : a,
    found: new Map([
      [a.c, fa],
      [b.c, fb],
    ]),
  };
}

const nth = async (c: Client, event: string, n: number): Promise<Msg> => {
  await eventually(
    async () => c.count(event),
    (v) => v >= n,
    5000,
  );
  return c.events.filter((e) => e.event === event)[n - 1]!;
};
const SDP = 'v=0\r\no=- 46117317 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n';
const quiet = () => sleep(250);
const errorsOf = (c: Client) => c.events.filter((e) => e.event === 'error').map((e) => e.data!['code']);

// ======================================================================= 7.2 ICE servers and TURN credentials

describe('7.2 ICE configuration and TURN credentials', () => {
  it('match.found carries STUN and a per-call, per-participant, expiring TURN credential', async () => {
    const m = await matched();
    const ice = (c: Client) =>
      m.found.get(c)!.data!['ice'] as { servers: Record<string, unknown>[]; relayOnly: boolean; expiresAt: number };
    const ia = ice(m.a.c);
    const ib = ice(m.b.c);
    expect(ia.servers[0]).toEqual({ urls: ['stun:stun.test:3478'] });
    const turnA = ia.servers[1] as { urls: string[]; username: string; credential: string };
    const turnB = ib.servers[1] as { urls: string[]; username: string; credential: string };
    expect(turnA.urls).toEqual(['turn:turn.test:3478?transport=udp']);
    expect(turnA.username).toContain(m.callId);
    expect(turnA.username).not.toBe(turnB.username); // per participant
    expect(turnA.credential).not.toBe(turnB.credential);
    expect(verifyTurnCredential(TURN_SECRET, turnA.username, turnA.credential, Date.now())).toBe(true);
    expect(verifyTurnCredential(TURN_SECRET, turnA.username, turnB.credential, Date.now())).toBe(false);
    expect(verifyTurnCredential('another-secret', turnA.username, turnA.credential, Date.now())).toBe(false);
    // Short-lived: the configured 10 minutes, and refused after expiry.
    expect(ia.expiresAt - Date.now()).toBeLessThanOrEqual(600_000);
    expect(ia.expiresAt - Date.now()).toBeGreaterThan(590_000);
    expect(verifyTurnCredential(TURN_SECRET, turnA.username, turnA.credential, ia.expiresAt + 1000)).toBe(false);
    expect(ia.relayOnly).toBe(false); // OD-08: the capability exists, off unless the owner decides
    // The shared secret and internal ids never reach the wire.
    const wire = JSON.stringify([...m.found.values()]);
    expect(wire).not.toContain(TURN_SECRET);
    expect(wire).not.toMatch(/ARIL|user_id|userId/i);
    expect(JSON.stringify(logLines)).not.toContain(turnA.credential);
  });

  it('a participant refreshes credentials over call-scoped signaling; a stranger cannot', async () => {
    const m = await matched();
    const x = await online();
    m.a.c.send('call.ice_refresh', { callId: m.callId });
    const fresh = await m.a.c.waitFor('call.ice');
    const turn = (fresh.data!['ice'] as { servers: { username?: string; credential?: string }[] }).servers[1]!;
    expect(verifyTurnCredential(TURN_SECRET, turn.username!, turn.credential!, Date.now())).toBe(true);
    x.c.send('call.ice_refresh', { callId: m.callId });
    await quiet();
    expect(x.c.count('call.ice')).toBe(0);
    expect(errorsOf(x.c)).toContain('invalid');
  });
});

// ======================================================================= 7.1 signaling relay and authorization

describe('7.1 signaling relay and authorization', () => {
  it('relays offer, answer and candidates to the other participant only, by role', async () => {
    const m = await matched();
    const x = await online();
    m.offerer.c.send('signal.offer', { callId: m.callId, sdp: SDP });
    const offer = await m.answerer.c.waitFor('signal.offer');
    expect(offer.data).toEqual({ callId: m.callId, sdp: SDP });
    m.answerer.c.send('signal.answer', { callId: m.callId, sdp: SDP });
    expect((await m.offerer.c.waitFor('signal.answer')).data).toEqual({ callId: m.callId, sdp: SDP });
    const candidate = {
      candidate: 'candidate:1 1 udp 2122260223 10.0.0.1 54321 typ host',
      sdpMid: '0',
      sdpMLineIndex: 0,
    };
    m.offerer.c.send('signal.ice_candidate', { callId: m.callId, candidate });
    m.answerer.c.send('signal.ice_candidate', { callId: m.callId, candidate: null }); // end of candidates
    expect((await m.answerer.c.waitFor('signal.ice_candidate')).data).toEqual({ callId: m.callId, candidate });
    expect((await m.offerer.c.waitFor('signal.ice_candidate')).data).toEqual({ callId: m.callId, candidate: null });
    await quiet();
    expect(x.c.events.some((e) => e.event.startsWith('signal.'))).toBe(false);
    expect(m.offerer.c.count('signal.offer')).toBe(0); // never echoed to the sender
  });

  it('drops signaling that is out of role, for an unknown or foreign call, or malformed', async () => {
    const m = await matched();
    const other = await matched();
    // The answerer may not offer, and the offerer may not answer.
    m.answerer.c.send('signal.offer', { callId: m.callId, sdp: SDP });
    m.offerer.c.send('signal.answer', { callId: m.callId, sdp: SDP });
    // A participant of another call forges this call's id.
    other.offerer.c.send('signal.offer', { callId: m.callId, sdp: SDP });
    other.offerer.c.send('signal.ice_candidate', { callId: m.callId, candidate: null });
    other.a.c.send('call.media_state', { callId: m.callId, cameraOn: false, micOn: false });
    other.a.c.send('call.connected', { callId: m.callId });
    // An unknown call, a malformed id, an unknown field, an oversized SDP.
    m.offerer.c.send('signal.offer', { callId: '00000000-0000-4000-8000-000000000000', sdp: SDP });
    m.offerer.c.send('signal.offer', { callId: 'not-a-call', sdp: SDP });
    m.offerer.c.send('signal.offer', { callId: m.callId, sdp: SDP, to: 'someone' });
    m.offerer.c.send('signal.offer', { callId: m.callId, sdp: 'x'.repeat(12_001) });
    await quiet();
    for (const c of [m.a.c, m.b.c, other.a.c, other.b.c]) {
      expect(c.events.some((e) => e.event.startsWith('signal.') || e.event === 'call.peer_media_state')).toBe(false);
    }
    expect(errorsOf(m.answerer.c)).toContain('invalid');
    expect(errorsOf(other.offerer.c).filter((x) => x === 'invalid').length).toBeGreaterThanOrEqual(2);
    expect(await cnt("SELECT count(*)::text AS n FROM matching.matches WHERE state = 'active'")).toBe(0);
  });

  it('refuses signaling from anonymous sessions and after the call has ended', async () => {
    const m = await matched();
    const anon = await Browser.anonymous();
    const ac = await ready(primary, anon);
    ac.send('signal.offer', { callId: m.callId, sdp: SDP });
    await quiet();
    expect(errorsOf(ac)).toContain('forbidden');
    m.a.c.send('call.end');
    await m.b.c.waitFor('call.ended');
    m.offerer.c.send('signal.offer', { callId: m.callId, sdp: SDP });
    await quiet();
    expect(m.answerer.c.count('signal.offer')).toBe(0);
  });

  it('never logs SDP, candidates or credentials', async () => {
    const m = await matched();
    const marker = 'SECRET-SDP-MARKER-9f3a';
    m.offerer.c.send('signal.offer', { callId: m.callId, sdp: `${SDP}a=${marker}\r\n` });
    await m.answerer.c.waitFor('signal.offer');
    m.answerer.c.send('signal.offer', { callId: m.callId, sdp: `${SDP}a=${marker}\r\n` }); // rejected out of role
    await quiet();
    const all = logLines.join('\n') + transcript.join('\n');
    expect(all).not.toContain(marker);
    expect(all).not.toContain('candidate:');
  });
});

// ======================================================================= 7.4 call lifecycle

describe('7.4 call lifecycle', () => {
  it('moves CONNECTING to ACTIVE only when both sides report connected (idempotently)', async () => {
    const m = await matched();
    m.a.c.send('call.connected', { callId: m.callId, key: 'conn-key-aaaa1' });
    await quiet();
    expect(await cnt("SELECT count(*)::text AS n FROM matching.matches WHERE state = 'connecting'")).toBe(1);
    expect(m.b.c.count('call.active')).toBe(0);
    m.a.c.send('call.connected', { callId: m.callId, key: 'conn-key-aaaa1' }); // retry: no change
    m.b.c.send('call.connected', { callId: m.callId, key: 'conn-key-bbbb1' });
    await m.a.c.waitFor('call.active');
    await m.b.c.waitFor('call.active');
    expect(await cnt("SELECT count(*)::text AS n FROM matching.matches WHERE state = 'active'")).toBe(1);
    expect(
      await cnt("SELECT count(*)::text AS n FROM matching.match_events WHERE event_type = 'participant_connected'"),
    ).toBe(2);
    m.b.c.send('call.connected', { callId: m.callId, key: 'conn-key-bbbb2' });
    await quiet();
    expect(m.a.c.count('call.active')).toBe(1); // announced once
    m.a.c.send('match.state');
    expect((await m.a.c.waitFor('match.state')).data).toMatchObject({ state: 'in_call', match: { callId: m.callId } });
  });

  it('relays camera and microphone state to the peer only', async () => {
    const m = await matched();
    m.a.c.send('call.media_state', { callId: m.callId, cameraOn: false, micOn: true });
    const peer = await m.b.c.waitFor('call.peer_media_state');
    expect(peer.data).toEqual({ callId: m.callId, cameraOn: false, micOn: true });
    expect(m.a.c.count('call.peer_media_state')).toBe(0);
  });

  it('Next ends the call with reason next for the presser and peer_left for the partner (OD-07, provisional)', async () => {
    const m = await matched();
    m.a.c.send('call.next');
    expect((await m.a.c.waitFor('call.ended')).data!['reason']).toBe('next');
    expect((await m.b.c.waitFor('call.ended')).data!['reason']).toBe('peer_left');
    expect(await matchesTotal()).toBe(0);
    expect(await reservationCount(m.a.b.userId)).toBe(0);
    expect(await searchCount(m.b.b.userId)).toBe(0); // the partner is not requeued automatically
    // The presser searches again (the client sends match.join with its preferences); the same pair may rematch later.
    await enqueue(m.a.b);
    expect(await searchCount(m.a.b.userId)).toBe(1);
  });

  it('both sides pressing Next or End at once end the call exactly once', async () => {
    const m = await matched();
    m.a.c.send('call.next');
    m.b.c.send('call.next');
    await m.a.c.waitFor('call.ended');
    await m.b.c.waitFor('call.ended');
    await quiet();
    expect(m.a.c.count('call.ended')).toBe(1);
    expect(m.b.c.count('call.ended')).toBe(1);
    expect(await matchesTotal()).toBe(0);
    expect(errorsOf(m.a.c)).toEqual([]);
  });
});

// ======================================================================= 7.10 Recent Users

describe('7.10 Recent Users references', () => {
  const activate = async (m: Matched) => {
    m.a.c.send('call.connected', { callId: m.callId });
    m.b.c.send('call.connected', { callId: m.callId });
    await m.a.c.waitFor('call.active');
    await m.b.c.waitFor('call.active');
  };

  it('relays a paused video to the peer, and its return', async () => {
    const m = await matched();
    m.a.c.send('call.media_state', { callId: m.callId, cameraOn: true, micOn: true, videoPaused: true });
    const paused = await m.b.c.waitFor('call.peer_media_state');
    expect(paused.data).toEqual({ callId: m.callId, cameraOn: true, micOn: true, videoPaused: true });
    m.a.c.events.length = 0;
    m.b.c.events.length = 0;
    m.a.c.send('call.media_state', { callId: m.callId, cameraOn: true, micOn: true });
    const resumed = await m.b.c.waitFor('call.peer_media_state');
    expect(resumed.data).toEqual({ callId: m.callId, cameraOn: true, micOn: true });
    expect(m.a.c.count('call.peer_media_state')).toBe(0);
  });

  it('marks a recent entry saveable only when the partner is registered', async () => {
    const member = await online();
    const guest = await Browser.guest();
    await goOnline(guest);
    const visitor = { b: guest, c: await ready(primary, guest) };
    keepAlive(visitor.c);
    await enqueue(member.b);
    await enqueue(visitor.b);
    expect(await passUntil()).toBe(1);
    const callId = (await member.c.waitFor('match.found')).data!['callId'] as string;
    await visitor.c.waitFor('match.found');
    member.c.send('call.connected', { callId });
    visitor.c.send('call.connected', { callId });
    await member.c.waitFor('call.active');
    await visitor.c.waitFor('call.active');
    member.c.send('call.end');
    const seenByMember = (await member.c.waitFor('call.ended')).data!['recent'] as Record<string, unknown>;
    const seenByGuest = (await visitor.c.waitFor('call.ended')).data!['recent'] as Record<string, unknown>;
    expect(seenByMember['saveable']).toBe(false);
    expect(seenByGuest['saveable']).toBe(true);
  });

  it('a call that reached ACTIVE yields a viewer-bound recent entry for each side', async () => {
    const m = await matched();
    await activate(m);
    m.a.c.send('call.end');
    const ea = await m.a.c.waitFor('call.ended');
    const eb = await m.b.c.waitFor('call.ended');
    const ra = ea.data!['recent'] as { ref: string; username: string };
    const rb = eb.data!['recent'] as { ref: string; username: string };
    expect(ra.username).toBe(m.b.b.username);
    expect(rb.username).toBe(m.a.b.username);
    const refs = primary.services.references;
    const page = m.a.b.page;
    expect(await refs.resolve({ scope: 'recent-entry', viewer: `user:${m.a.b.userId}`, reference: ra.ref, page })).toBe(
      String(m.b.b.userId),
    );
    // Bound to its viewer: the partner cannot use it, and it is not a saved or blocked entry.
    expect(await refs.resolve({ scope: 'recent-entry', viewer: `user:${m.b.b.userId}`, reference: ra.ref })).toBeNull();
    expect(await refs.resolve({ scope: 'saved-entry', viewer: `user:${m.a.b.userId}`, reference: ra.ref })).toBeNull();
    expect(JSON.stringify([ea, eb])).not.toMatch(/ARIL|user_id|userId/i);
    // It works for the real actions of 7.10: save and block from a recent entry.
    const saved = await m.a.b.request('POST', '/v1/saved', { ref: ra.ref });
    expect(saved.status).toBe(201);
  });

  it('logout and a new login invalidate the recent entries on the server', async () => {
    const m = await matched();
    await activate(m);
    m.a.c.send('call.end');
    const ra = (await m.a.c.waitFor('call.ended')).data!['recent'] as { ref: string };
    const refs = primary.services.references;
    const viewer = `user:${m.a.b.userId}`;
    const page = m.a.b.page;
    expect(await refs.resolve({ scope: 'recent-entry', viewer, reference: ra.ref, page })).not.toBeNull();
    expect((await m.a.b.request('POST', '/v1/account/logout')).status).toBe(200);
    expect(await refs.resolve({ scope: 'recent-entry', viewer, reference: ra.ref, page })).toBeNull();
  });

  it('a call that never became ACTIVE, and an enforcement end, yield no recent entry', async () => {
    const early = await matched();
    early.a.c.send('call.end');
    expect((await early.b.c.waitFor('call.ended')).data!['recent']).toBeUndefined();
    const m = await matched();
    await activate(m);
    await primary.services.social.blockUser(m.a.b.userId, m.b.b.userId);
    const ended = await m.b.c.waitFor('call.ended');
    expect(ended.data!['reason']).toBe('ended');
    expect(ended.data!['recent']).toBeUndefined();
    expect((await m.a.c.waitFor('call.ended')).data!['recent']).toBeUndefined();
  });
});

// ======================================================================= 7.9 live chat

describe('7.9 live chat', () => {
  const send = (c: Client, callId: string, clientMsgId: string, text: unknown) =>
    c.send('chat.send', { callId, clientMsgId, text });
  const ackOf = async (c: Client, n: number) => (await nth(c, 'chat.ack', n)).data!;

  it('relays text to the peer with server ordering and acknowledges the sender', async () => {
    const m = await matched();
    send(m.a.c, m.callId, 'msg-0000001', 'hello 👋');
    send(m.a.c, m.callId, 'msg-0000002', '  second line\nok  ');
    const first = await nth(m.b.c, 'chat.message', 1);
    const second = await nth(m.b.c, 'chat.message', 2);
    expect(first.data).toMatchObject({ callId: m.callId, messageId: '1', text: 'hello 👋' });
    expect(second.data).toMatchObject({ messageId: '2', text: 'second line\nok' });
    expect(typeof first.data!['serverTs']).toBe('number');
    expect(await ackOf(m.a.c, 1)).toMatchObject({ clientMsgId: 'msg-0000001', status: 'sent', messageId: '1' });
    expect(await ackOf(m.a.c, 2)).toMatchObject({ clientMsgId: 'msg-0000002', status: 'sent', messageId: '2' });
    expect(m.a.c.count('chat.message')).toBe(0); // the sender is told by the ack, not by an echo
  });

  it('de-duplicates a retried clientMsgId: acknowledged again, relayed once', async () => {
    const m = await matched();
    send(m.a.c, m.callId, 'msg-dup-0001', 'once');
    send(m.a.c, m.callId, 'msg-dup-0001', 'once');
    expect((await ackOf(m.a.c, 2))['status']).toBe('sent');
    await quiet();
    expect(m.b.c.count('chat.message')).toBe(1);
  });

  it('relays an unconfirmed repeat again, and never after the peer confirmed it (D6)', async () => {
    const m = await matched();
    send(m.a.c, m.callId, 'msg-d6-0001', 'still there?');
    expect((await nth(m.b.c, 'chat.message', 1)).data).toMatchObject({ clientMsgId: 'msg-d6-0001' });
    await sleep(2200); // past the minimum gap between relays
    send(m.a.c, m.callId, 'msg-d6-0001', 'still there?');
    await nth(m.b.c, 'chat.message', 2);
    m.b.c.send('chat.delivered', { callId: m.callId, clientMsgId: 'msg-d6-0001' });
    expect((await nth(m.a.c, 'chat.delivered', 1)).data).toEqual({ callId: m.callId, clientMsgId: 'msg-d6-0001' });
    await sleep(2200);
    send(m.a.c, m.callId, 'msg-d6-0001', 'still there?');
    await nth(m.a.c, 'chat.delivered', 2); // the confirmation is repeated instead of the message
    await quiet();
    expect(m.b.c.count('chat.message')).toBe(2);
  });

  it('delivers a message sent while the peer tab was disconnected, once it is back', async () => {
    const [a, b] = [await registeredOnline(), await registeredOnline()];
    const tab = await openTab(a);
    const ps = pageId('chat');
    const partner = await openTab(b, ps);
    const callId = await matchTabs(tab, partner);
    partner.ws.close();
    await partner.closed;
    send(tab, callId, 'msg-d6-0002', 'while you were away');
    await tab.waitFor('chat.ack');
    const back = await openTab(b, ps);
    await sleep(2200);
    send(tab, callId, 'msg-d6-0002', 'while you were away'); // the sender's page repeats what is unconfirmed
    expect((await back.waitFor('chat.message')).data!['text']).toBe('while you were away');
  });

  it('rejects invalid text and ids, floods, strangers and chat after the call', async () => {
    const m = await matched();
    const x = await online();
    send(m.a.c, m.callId, 'msg-bad-0001', '   ');
    send(m.a.c, m.callId, 'msg-bad-0002', 'x'.repeat(1001));
    send(m.a.c, m.callId, 'msg-bad-0003', 'bell\u0007');
    send(m.a.c, m.callId, 'msg-bad-0004', 'bidi ‮ override');
    send(m.a.c, m.callId, 'x', 'short id');
    send(m.a.c, m.callId, 'msg-bad-0005', 42);
    for (let i = 1; i <= 6; i += 1) expect((await ackOf(m.a.c, i))['reason']).toBe('invalid');
    send(x.c, m.callId, 'msg-stranger1', 'let me in'); // not a participant
    expect((await ackOf(x.c, 1))['reason']).toBe('not_in_call');
    // The limit is 10 messages per window: the rest of a flood is refused.
    for (let i = 0; i < 12; i += 1) send(m.b.c, m.callId, `msg-flood-${String(i).padStart(3, '0')}`, `m${i}`);
    await eventually(
      async () => m.b.c.count('chat.ack'),
      (v) => v >= 12,
      8000,
    );
    const outcomes = m.b.c.events
      .filter((e) => e.event === 'chat.ack')
      .map((e) => (e.data!['status'] === 'sent' ? 'sent' : e.data!['reason']));
    expect(outcomes.filter((o) => o === 'sent').length).toBeLessThanOrEqual(10);
    expect(outcomes).toContain('rate_limited');
    expect(m.a.c.count('chat.message')).toBeLessThanOrEqual(10);
    expect(x.c.count('chat.message')).toBe(0);
    // After the call ended chat is refused, and the counter is destroyed.
    m.a.c.send('call.end');
    await m.b.c.waitFor('call.ended');
    const before = m.a.c.count('chat.ack');
    send(m.a.c, m.callId, 'msg-after-001', 'too late');
    await eventually(
      async () => m.a.c.count('chat.ack'),
      (v) => v > before,
    );
    expect(m.a.c.events.filter((e) => e.event === 'chat.ack').pop()!.data!['reason']).toBe('not_in_call');
    expect(await probe.get(`chat:seq:${m.callId}`)).toBeNull();
  });

  it('stores nothing: no content in the logs, Valkey or PostgreSQL', async () => {
    const m = await matched();
    const text = 'private-chat-content-71c2e9';
    send(m.a.c, m.callId, 'msg-priv-0001', text);
    await m.b.c.waitFor('chat.message');
    m.a.c.send('chat.typing', { callId: m.callId });
    await m.b.c.waitFor('chat.typing');
    expect(logLines.join('\n')).not.toContain(text);
    let cursor = '0';
    do {
      const [next, keys] = await probe.client.scan(cursor, 'MATCH', 'chat:*', 'COUNT', 500);
      cursor = next;
      for (const k of keys) expect(`${k}=${(await probe.get(k)) ?? ''}`).not.toContain(text);
    } while (cursor !== '0');
    const dump = await owner.query<{ t: string }>(
      `SELECT string_agg(row_to_json(m)::text, ' ') AS t FROM matching.match_events m`,
    );
    expect(dump.rows[0]?.t ?? '').not.toContain(text);
  });

  it('throttles typing indicators and relays them to the peer only', async () => {
    const m = await matched();
    for (let i = 0; i < 4; i += 1) m.a.c.send('chat.typing', { callId: m.callId });
    await m.b.c.waitFor('chat.typing');
    await quiet();
    expect(m.b.c.count('chat.typing')).toBe(1);
    expect(m.a.c.count('chat.typing')).toBe(0);
  });
});

// ======================================================================= 7.4 block from inside a call, 7.11 quality

describe('7.4 a page that held the media goes away', () => {
  const activate = async (m: Matched) => {
    m.a.c.send('call.connected', { callId: m.callId, key: 'page-key-aaaa1' });
    m.b.c.send('call.connected', { callId: m.callId, key: 'page-key-bbbb1' });
    await m.a.c.waitFor('call.active');
    await m.b.c.waitFor('call.active');
  };

  it('a reload (a new page session) ends the call for the partner once the grace period has passed', async () => {
    const m = await matched();
    await activate(m);
    m.a.c.ws.close();
    await m.a.c.closed;
    // The reloaded page is the same identity with a new page session: it is live, but it does not hold the call.
    const reloaded = await ready(primary, m.a.b, { ps: 'reloaded-page-00000000000001' });
    keepAlive(reloaded);
    const ended = await m.b.c.waitFor('call.ended');
    expect(ended.data!['reason']).toBe('peer_left');
    expect(await cnt('SELECT count(*)::text AS n FROM matching.matches')).toBe(0);
    // And the reloaded page can search again (it is IDLE, not stuck in a call that no longer exists).
    reloaded.send('match.state');
    expect((await reloaded.waitFor('match.state')).data).toEqual({ state: 'idle' });
  });

  it('the same page session coming back inside the grace period keeps the call', async () => {
    const m = await matched();
    await activate(m);
    const ps = 'resumed-page-0000000000000001';
    const first = await ready(primary, m.a.b, { ps });
    // Make this page session the one that holds A's media (in the browser it is the page that reports call.connected).
    await primary.services.orchestrator.bindPage(m.a.b.userId, m.callId, ps);
    first.ws.close();
    await first.closed;
    const back = await ready(primary, m.a.b, { ps });
    keepAlive(back);
    await sleep(PRESENCE.graceMs + 1800);
    expect(await cnt('SELECT count(*)::text AS n FROM matching.matches')).toBe(1);
    expect(m.b.c.count('call.ended')).toBe(0);
  });
});

describe('block from inside a call and anonymous quality reports', () => {
  it('the call-participant reference blocks the peer and ends the call; another user cannot use it', async () => {
    const m = await matched();
    const stranger = await Browser.registered();
    const ref = (m.found.get(m.a.c)!.data!['peer'] as { ref: string }).ref;
    expect((await stranger.request('POST', '/v1/blocked', { ref })).status).toBe(409); // bound to its holder
    expect((await m.a.b.request('POST', '/v1/blocked', { ref })).status).toBe(201);
    const ea = await m.a.c.waitFor('call.ended');
    const eb = await m.b.c.waitFor('call.ended');
    expect(ea.data!['reason']).toBe('ended');
    expect(eb.data!['reason']).toBe('ended');
    expect(await matchesTotal()).toBe(0);
    // The blocked pair can no longer be matched.
    await enqueue(m.a.b);
    await enqueue(m.b.b);
    expect(await passUntil(1, 2)).toBe(0);
  });

  it('accepts a quality sample only from a participant of that call, and only the anonymous numbers', async () => {
    const m = await matched();
    const x = await online();
    const sample = { callId: m.callId, path: 'direct', connectMs: 1200, rttMs: 30, lossRatio: 0, tier: 3 };
    m.a.c.send('call.quality', sample);
    x.c.send('call.quality', sample);
    m.a.c.send('call.quality', { ...sample, path: 'relay', ip: '203.0.113.7' }); // an address is refused outright
    await quiet();
    expect(errorsOf(m.a.c)).toEqual(['invalid']);
    expect(errorsOf(x.c)).toEqual(['invalid']);
  });
});

// ======================================================================= closure: tab ownership (OD-17, D2 to D4)

const pageId = (label: string) => `tab-${label}-${process.pid}-${++pageCounter}`;
/** One more tab of a user (or the first): connected, ready and kept alive. */
async function openTab(b: Browser, ps = pageId('x')): Promise<Client> {
  const c = await ready(primary, b, { ps });
  keepAlive(c);
  return c;
}
async function registeredOnline(): Promise<Browser> {
  const b = await Browser.registered();
  await goOnline(b);
  return b;
}
/** Matches two tabs that each searched over their own socket, so that each owns its side. */
async function matchTabs(a: Client, b: Client): Promise<string> {
  a.send('match.join', {});
  await a.waitFor('match.queued');
  b.send('match.join', {});
  await b.waitFor('match.queued');
  expect(await passUntil()).toBe(1);
  await b.waitFor('match.found');
  return (await a.waitFor('match.found')).data!['callId'] as string;
}
const stateOf = async (c: Client, data: Record<string, unknown> = {}) => {
  const before = c.count('match.state');
  c.send('match.state', data);
  return (await nth(c, 'match.state', before + 1)).data!;
};
/** A second login of the same account: another session of the same identity. */
async function secondSession(first: Browser): Promise<Browser> {
  const b = await Browser.anonymous();
  b.userId = first.userId;
  const r = await b.request('POST', '/v1/account/login', { email: first.email, password: PASSWORD });
  expect(r.status).toBe(200);
  return b;
}
const CALL_EVENTS = ['match.found', 'call.active', 'signal.offer', 'chat.message', 'call.ended'];
const callEventsSeen = (c: Client) => CALL_EVENTS.reduce((n, e) => n + c.count(e), 0);

describe('OD-17: the searching tab owns the call', () => {
  it('another tab receives no call-scoped event, is only told the call is elsewhere, and cannot send', async () => {
    const [a, b] = [await registeredOnline(), await registeredOnline()];
    const owner1 = await openTab(a);
    const other = await openTab(a);
    const partner = await openTab(b);
    const callId = await matchTabs(owner1, partner);
    expect((await nth(other, 'call.elsewhere', 2)).data).toEqual({ active: true }); // queued, then matched
    partner.send('call.connected', { callId, key: 'owner-test-bbbb' });
    owner1.send('call.connected', { callId, key: 'owner-test-aaaa' });
    await owner1.waitFor('call.active');
    partner.send('chat.send', { callId, clientMsgId: 'own-msg-0001', text: 'hello' });
    await owner1.waitFor('chat.message');
    expect(await stateOf(other)).toEqual({ state: 'other_tab' });
    for (const [event, data] of [
      ['signal.ice_candidate', { callId, candidate: null }],
      ['chat.send', { callId, clientMsgId: 'own-msg-0002', text: 'from the wrong tab' }],
      ['call.connected', { callId, key: 'owner-test-cccc' }],
      ['call.next', {}],
      ['call.end', {}],
      ['match.join', {}],
    ] as const) {
      const before = errorsOf(other).length;
      other.send(event, data);
      await eventually(
        async () => errorsOf(other).length,
        (n) => n > before,
        5000,
      );
      expect(errorsOf(other).at(-1)).toBe('other_tab');
    }
    await quiet();
    expect(await matchesTotal()).toBe(1);
    expect(partner.count('chat.message')).toBe(0);
    expect(callEventsSeen(other)).toBe(0);
    owner1.send('call.end');
    await partner.waitFor('call.ended');
    await eventually(
      async () => other.events.filter((e) => e.event === 'call.elsewhere').at(-1)?.data,
      (d) => d?.['active'] === false,
      5000,
    );
    expect(callEventsSeen(other)).toBe(0);
  });

  it('closing the searching tab cancels the search, and no other tab inherits it', async () => {
    const a = await registeredOnline();
    const searching = await openTab(a);
    const other = await openTab(a);
    searching.send('match.join', {});
    await searching.waitFor('match.queued');
    const before = errorsOf(other).length;
    other.send('match.cancel');
    await eventually(
      async () => errorsOf(other).length,
      (n) => n > before,
      5000,
    );
    expect(await searchCount(a.userId)).toBe(1);
    searching.ws.close();
    await searching.closed;
    await eventually(
      async () => searchCount(a.userId),
      (n) => n === 0,
      PRESENCE.graceMs + 5000,
    );
    expect(await stateOf(other)).toEqual({ state: 'idle' });
    other.send('match.join', {}); // an explicit new search is this tab's own
    await other.waitFor('match.queued');
    expect(await searchCount(a.userId)).toBe(1);
  });

  it('logout of another session leaves the search and the call; logout of the owning session ends them', async () => {
    const [a, b] = [await registeredOnline(), await registeredOnline()];
    const otherDevice = await secondSession(a);
    const searching = await openTab(a);
    const partner = await openTab(b);
    const elsewhere = await openTab(otherDevice);
    searching.send('match.join', {});
    await searching.waitFor('match.queued');
    expect((await otherDevice.request('POST', '/v1/account/logout')).status).toBe(200);
    await elsewhere.closed; // the revocation has been dispatched and applied
    await sleep(500);
    expect(await searchCount(a.userId)).toBe(1);
    partner.send('match.join', {});
    await partner.waitFor('match.queued');
    expect(await passUntil()).toBe(1);
    await searching.waitFor('match.found');

    const third = await secondSession(a);
    const thirdTab = await openTab(third);
    expect((await third.request('POST', '/v1/account/logout')).status).toBe(200);
    await thirdTab.closed;
    await sleep(500);
    expect(await matchesTotal()).toBe(1);

    expect((await a.request('POST', '/v1/account/logout')).status).toBe(200);
    await partner.waitFor('call.ended');
    expect(await matchesTotal()).toBe(0);
  });
});

describe('D2: a connection request belongs to the tab that sent it', () => {
  async function savedPair() {
    const [a, b] = [await registeredOnline(), await registeredOnline()];
    const saved = await primary.services.social.saveUser(a.userId, b.userId);
    return { a, b, ref: saved.ref };
  }

  it('accepting gives the call to the sending tab and to the accepting tab only', async () => {
    const { a, b, ref } = await savedPair();
    const sender = await openTab(a);
    const senderOther = await openTab(a);
    const accepter = await openTab(b);
    const accepterOther = await openTab(b);
    a.page = sender.ws.url.split('ps=')[1]!;
    b.page = accepter.ws.url.split('ps=')[1]!;
    expect((await a.request('POST', '/v1/requests', { ref })).body['status']).toBe('sent');
    const request = (await accepter.waitFor('request.received')).data!['ref'] as string;
    const done = await b.request('POST', `/v1/requests/${request}/respond`, { accept: true });
    expect(done.body['status']).toBe('accepted');
    await sender.waitFor('match.found');
    await accepter.waitFor('match.found');
    await quiet();
    expect(senderOther.count('match.found')).toBe(0);
    expect(accepterOther.count('match.found')).toBe(0);
    expect((await senderOther.waitFor('call.elsewhere')).data).toEqual({ active: true });
    expect((await accepterOther.waitFor('call.elsewhere')).data).toEqual({ active: true });
  });

  it('is unavailable once the sending tab has closed, even though another tab of the sender is open', async () => {
    const { a, b, ref } = await savedPair();
    const sender = await openTab(a);
    const senderOther = await openTab(a);
    const accepter = await openTab(b);
    a.page = sender.ws.url.split('ps=')[1]!;
    b.page = accepter.ws.url.split('ps=')[1]!;
    expect((await a.request('POST', '/v1/requests', { ref })).body['status']).toBe('sent');
    const request = (await accepter.waitFor('request.received')).data!['ref'] as string;
    sender.ws.close();
    await sender.closed;
    await sleep(300);
    const done = await b.request('POST', `/v1/requests/${request}/respond`, { accept: true });
    expect(done.body).toEqual({ status: 'unavailable' });
    expect(await matchesTotal()).toBe(0);
    expect(senderOther.count('match.found')).toBe(0);
  });

  it('refuses a request or an acceptance that names no tab', async () => {
    const { a, ref } = await savedPair();
    await openTab(a);
    a.page = '';
    expect((await a.request('POST', '/v1/requests', { ref })).status).toBe(400);
  });
});

describe('state recovery through match.state', () => {
  it('returns a missed match.found to the same tab after a reconnect', async () => {
    const [a, b] = [await registeredOnline(), await registeredOnline()];
    const ps = pageId('recover');
    const first = await openTab(a, ps);
    const partner = await openTab(b);
    first.send('match.join', {});
    await first.waitFor('match.queued');
    partner.send('match.join', {});
    await partner.waitFor('match.queued');
    first.ws.close();
    await first.closed;
    expect(await passUntil()).toBe(1);
    const back = await openTab(a, ps);
    const state = await stateOf(back);
    expect(state['state']).toBe('reserved');
    const match = state['match'] as Record<string, unknown>;
    expect(match['callId']).toBe((await partner.waitFor('match.found')).data!['callId']);
    expect(match).toHaveProperty('ice');
    expect(match).toHaveProperty('role');
    expect(JSON.stringify(state)).not.toMatch(/ARIL|user_?id/i);
  });

  it('returns a missed call.ended with its Recent Users entry to the owning tab only', async () => {
    const [a, b] = [await registeredOnline(), await registeredOnline()];
    const ps = pageId('ended');
    const first = await openTab(a, ps);
    const partner = await openTab(b);
    const callId = await matchTabs(first, partner);
    first.send('call.connected', { callId, key: 'ended-test-aaaa' });
    partner.send('call.connected', { callId, key: 'ended-test-bbbb' });
    await first.waitFor('call.active');
    first.ws.close();
    await first.closed;
    partner.send('call.end');
    await partner.waitFor('call.ended');
    const other = await openTab(a);
    expect(await stateOf(other, { callId })).toEqual({ state: 'idle' });
    const back = await openTab(a, ps);
    const ended = (await stateOf(back, { callId }))['ended'] as Record<string, unknown>;
    expect(ended['reason']).toBe('peer_left');
    expect(ended['recent']).toMatchObject({ username: b.username });
  });
});

describe('7.10 a Recent Users reference belongs to the tab it was issued to', () => {
  it('another tab, or a request naming no tab, cannot use it', async () => {
    const [a, b] = [await registeredOnline(), await registeredOnline()];
    const tab = await openTab(a);
    const partner = await openTab(b);
    const callId = await matchTabs(tab, partner);
    tab.send('call.connected', { callId, key: 'recent-test-aaaa' });
    partner.send('call.connected', { callId, key: 'recent-test-bbbb' });
    await tab.waitFor('call.active');
    tab.send('call.end');
    const ref = ((await tab.waitFor('call.ended')).data!['recent'] as { ref: string }).ref;
    const owning = tab.ws.url.split('ps=')[1]!;
    for (const route of ['/v1/saved', '/v1/blocked']) {
      for (const page of ['', pageId('foreign')]) {
        a.page = page;
        expect((await a.request('POST', route, { ref })).status).toBe(409);
      }
    }
    a.page = owning;
    expect((await a.request('POST', '/v1/saved', { ref })).status).toBe(201);
  });
});

// ======================================================================= closure: media failure (D5)

describe('D5: a call whose media cannot recover', () => {
  const active = async () => {
    const [a, b] = [await registeredOnline(), await registeredOnline()];
    const tab = await openTab(a);
    const partner = await openTab(b);
    const callId = await matchTabs(tab, partner);
    tab.send('call.connected', { callId, key: 'media-test-aaaa' });
    partner.send('call.connected', { callId, key: 'media-test-bbbb' });
    await tab.waitFor('call.active');
    return { tab, partner, callId };
  };

  it('ends for both with the neutral reason and keeps the Recent Users entry', async () => {
    const { tab, partner, callId } = await active();
    tab.send('call.end', { callId, reason: 'media_failed' });
    for (const c of [tab, partner]) {
      const ended = (await c.waitFor('call.ended')).data!;
      expect(ended['reason']).toBe('media_failed');
      expect(ended['recent']).toHaveProperty('ref');
    }
    expect(await matchesTotal()).toBe(0);
  });

  it('ignores a media failure that names another call', async () => {
    const { tab, partner } = await active();
    tab.send('call.end', { callId: '00000000-0000-4000-8000-000000000000', reason: 'media_failed' });
    await quiet();
    expect(await matchesTotal()).toBe(1);
    expect(partner.count('call.ended')).toBe(0);
  });
});

// ======================================================================= identifier-leak scan of everything a client saw

describe('internal identifiers never reach a client', () => {
  it('finds no ARIL ID or numeric user id in any HTTP response, WebSocket frame or log line of this suite', () => {
    // A positive control first: the scan reports a deliberately seeded leak.
    const seeded = { arilIds: [...seededArils.values()], userIds: [...seededArils.keys()] };
    expect(seeded.arilIds.length).toBeGreaterThan(5);
    expect(findLeaks(`{"peer":"${seeded.arilIds[0]}"}`, seeded).map((l) => l.kind)).toContain('seeded-aril-id');
    expect(findLeaks(`{"peerUser":${seeded.userIds[0]}}`, seeded).map((l) => l.kind)).toContain('seeded-user-id');
    // The traffic the scan covers was real and substantial, not an empty list.
    expect(wireFrames.length).toBeGreaterThan(50);
    expect(transcript.length).toBeGreaterThan(50);
    const wire = findLeaks(wireFrames.join('\n'), seeded);
    const http = findLeaks(transcript.join('\n'), seeded);
    const logs = findLeaks(logLines.join('\n'), seeded);
    expect(wire).toEqual([]);
    expect(http).toEqual([]);
    expect(logs).toEqual([]);
  });
});
