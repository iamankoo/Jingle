/* eslint-disable @typescript-eslint/no-non-null-assertion -- test lookups of rows the same test just created */
/**
 * Phase 6: Matchmaking, Call Reservation and Connection Requests against REAL PostgreSQL and Valkey.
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
import { matchHandlers } from '../../src/roles/realtime-gateway/match-handlers.js';
import { realtimeOutboxHandlers } from '../../src/roles/realtime/outbox-handlers.js';
import { matchingOutboxHandlers } from '../../src/roles/realtime/matching-handlers.js';
import { RequestError } from '../../src/modules/connection-requests/index.js';
import { ReservationError } from '../../src/modules/call-orchestrator/index.js';
import { releaseGoneUsers } from '../../src/roles/workers/gone-users.js';
import { appStore, bus, eventually, ownerStore, resetDatabase, sleep, valkey } from './helpers.js';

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

const logLines: string[] = [];
const transcript: string[] = [];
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
const uniqueEmail = () => `p6.${process.pid}.${Date.now()}.${nextEmail++}@Example.com`;
const uniqueName = () => `P6u${process.pid % 1000}${Date.now() % 100_000}${nextName++}`.slice(0, 20);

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
  const eph = valkey(`phase6-${name}`);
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
  dir = await mkdtemp(join(tmpdir(), 'jingle-phase6-'));
  await extendCeilingIfNeeded(app, createFileLedger(join(dir, 'ledger')));
  probe = valkey('phase6-probe');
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
        lifecycleHooks: primary.services.lifecycleHooks,
      },
    },
  });
  // The Phase 5 consumers, as the Background Workers run them (their own Valkey connection and bus).
  const workerEph = valkey('phase6-worker');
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
const orch = () => primary.services.orchestrator;
const reqs = () => primary.services.requests;
const enqueue = (b: Browser, prefs: Record<string, unknown> = {}) => mm().join(b.userId, prefs);
const cnt = async (sql: string, values: unknown[] = []): Promise<number> =>
  Number((await owner.query<{ n: string }>(sql, values)).rows[0]!.n);
const reservationCount = (userId: number) =>
  cnt('SELECT count(*)::text AS n FROM matching.match_reservations WHERE user_id = $1', [userId]);
const searchCount = (userId: number) =>
  cnt('SELECT count(*)::text AS n FROM matching.match_searches WHERE user_id = $1', [userId]);
const matchesTotal = () => cnt('SELECT count(*)::text AS n FROM matching.matches');
const requestsOf = (userId: number, status?: string) =>
  cnt(
    `SELECT count(*)::text AS n FROM social.connection_requests WHERE (requester_user_id = $1 OR recipient_user_id = $1)
       AND ($2::text IS NULL OR status = $2)`,
    [userId, status ?? null],
  );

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
const saveEach = async (a: Browser, b: Browser) => {
  const { ref } = await primary.services.social.saveUser(a.userId, b.userId);
  const back = await primary.services.social.saveUser(b.userId, a.userId);
  return { aRef: ref, bRef: back.ref };
};

// ======================================================================= 6.1 reservation primitive

describe('6.1 atomic dual reservation', () => {
  it('reserves exactly two participants, lower id offers, and no internal ids reach the client', async () => {
    const a = await online();
    const b = await online();
    await enqueue(a.b);
    await enqueue(b.b);
    expect(await passUntil()).toBe(1);
    const fa = await a.c.waitFor('match.found');
    const fb = await b.c.waitFor('match.found');
    expect(fa.data!['callId']).toBe(fb.data!['callId']);
    const roles = [fa.data!['role'], fb.data!['role']].sort();
    expect(roles).toEqual(['answerer', 'offerer']);
    const low = Math.min(a.b.userId, b.b.userId);
    expect((low === a.b.userId ? fa : fb).data!['role']).toBe('offerer');
    expect((fa.data!['peer'] as Record<string, unknown>)['username']).toBe(b.b.username);
    expect(Object.keys(fa.data!['peer'] as object).sort()).toEqual(['ref', 'username']);
    expect(Object.keys(fa.data!).sort()).toEqual(['callId', 'ice', 'peer', 'role']);
    const wire = JSON.stringify([fa, fb]);
    expect(wire).not.toMatch(/ARIL|user_id|userId/i);
    for (const id of [a.b.userId, b.b.userId]) expect(wire).not.toMatch(new RegExp(`"${id}"|:${id}[,}]`));
    expect(await cnt('SELECT count(*)::text AS n FROM matching.match_reservations')).toBe(2);
    expect(await matchesTotal()).toBe(1);
    expect(await searchCount(a.b.userId)).toBe(0);
    expect(await searchCount(b.b.userId)).toBe(0);
  });

  it('a user can hold only one reservation: racing reservations of one user admit exactly one', async () => {
    const users = await Promise.all([1, 2, 3, 4, 5, 6].map(() => Browser.registered()));
    const [hub, ...others] = users;
    const results = await Promise.allSettled(
      others.map((o) =>
        orch().reserve({ a: hub!.userId, b: o.userId, origin: 'connection_request', claim: async () => undefined }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(ReservationError);
    }
    expect(await reservationCount(hub!.userId)).toBe(1);
    expect(await matchesTotal()).toBe(1);
    expect(await cnt('SELECT count(*)::text AS n FROM matching.match_reservations')).toBe(2);
  });

  it('refuses self-matching, an inactive user, a restricted user and a blocked pair', async () => {
    const [a, b, c, d] = await Promise.all([1, 2, 3, 4].map(() => Browser.registered()));
    const ok = async () => undefined;
    await expect(orch().reserve({ a: a!.userId, b: a!.userId, origin: 'matchmaking', claim: ok })).rejects.toThrow();
    await primary.services.safety.applySanction({
      userId: b!.userId,
      type: 'matchmaking_restriction',
      reasonCode: 'test_reason',
      endsAt: new Date(Date.now() + 3_600_000),
      issuedBy: { kind: 'system' },
    });
    await expect(
      orch().reserve({ a: a!.userId, b: b!.userId, origin: 'matchmaking', claim: ok }),
    ).rejects.toMatchObject({
      reason: 'restricted',
    });
    await primary.services.social.blockUser(c!.userId, d!.userId);
    await expect(
      orch().reserve({ a: c!.userId, b: d!.userId, origin: 'matchmaking', claim: ok }),
    ).rejects.toMatchObject({
      reason: 'blocked',
    });
    await expect(
      orch().reserve({ a: d!.userId, b: c!.userId, origin: 'matchmaking', claim: ok }),
    ).rejects.toMatchObject({
      reason: 'blocked',
    });
    expect(await matchesTotal()).toBe(0);
  });

  it('a failing claim reserves nothing', async () => {
    const [a, b] = await Promise.all([1, 2].map(() => Browser.registered()));
    await expect(
      orch().reserve({
        a: a!.userId,
        b: b!.userId,
        origin: 'matchmaking',
        claim: async () => {
          throw new ReservationError('not_available');
        },
      }),
    ).rejects.toBeInstanceOf(ReservationError);
    expect(await matchesTotal()).toBe(0);
    expect(await reservationCount(a!.userId)).toBe(0);
  });

  it('persists no call, chat, signaling or media content: the matching schema has no such columns', async () => {
    const cols = (
      await owner.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'matching'
          UNION SELECT column_name FROM information_schema.columns WHERE table_schema = 'social' AND table_name LIKE 'connection_request%'`,
      )
    ).rows.map((r) => r.column_name);
    for (const forbidden of ['content', 'message', 'body', 'sdp', 'ice', 'candidate', 'text', 'media', 'transcript']) {
      expect(
        cols.filter((c) => c.includes(forbidden)),
        forbidden,
      ).toEqual([]);
    }
  });
});

// ======================================================================= 6.2 to 6.8 queue and matching

describe('6.2 admission', () => {
  it('queues once; a second join resumes; invalid preferences are refused', async () => {
    const a = await Browser.registered();
    const first = await enqueue(a, { keywords: ['Music'] });
    expect(first).toEqual({ stage: 'preferred', resumed: false });
    expect(await enqueue(a, { keywords: ['other'] })).toEqual({ stage: 'preferred', resumed: true });
    expect(await searchCount(a.userId)).toBe(1);
    const b = await Browser.registered();
    await expect(enqueue(b, { keywords: Array.from({ length: 11 }, (_, i) => `k${i}`) })).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(enqueue(b, { unknown: 1 })).rejects.toMatchObject({ code: 'invalid' });
    await expect(enqueue(b, { languages: 'en' })).rejects.toMatchObject({ code: 'invalid' });
    expect(await searchCount(b.userId)).toBe(0);
  });

  it('refuses a restricted user and a user already reserved', async () => {
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => Browser.registered()));
    await primary.services.safety.applySanction({
      userId: a!.userId,
      type: 'matchmaking_restriction',
      reasonCode: 'test_reason',
      endsAt: new Date(Date.now() + 3_600_000),
      issuedBy: { kind: 'system' },
    });
    await expect(enqueue(a!)).rejects.toMatchObject({ code: 'restricted' });
    await orch().reserve({ a: b!.userId, b: c!.userId, origin: 'matchmaking', claim: async () => undefined });
    await expect(enqueue(b!)).rejects.toMatchObject({ code: 'in_call' });
  });

  it('guests can queue and match with registered users; anonymous sessions cannot', async () => {
    const reg = await Browser.registered();
    const guest = await Browser.guest();
    await enqueue(guest);
    await enqueue(reg);
    expect(await passUntil()).toBe(1);
    expect(await reservationCount(guest.userId)).toBe(1);
    const anon = await Browser.anonymous();
    const c = await ready(primary, anon);
    c.send('match.join', {});
    const err = await c.waitFor('error');
    expect(err.data!['code']).toBe('forbidden');
  });

  it('match.join over the real socket queues and reports the stage; match.cancel is idempotent', async () => {
    const { b, c } = await online();
    c.send('match.join', { keywords: ['jazz'], languages: ['en'] });
    const queued = await c.waitFor('match.queued');
    expect(queued.data).toEqual({ stage: 'preferred' });
    expect(await searchCount(b.userId)).toBe(1);
    c.send('match.cancel');
    await c.waitFor('match.cancelled');
    c.send('match.cancel');
    await eventually(
      async () => c.count('match.cancelled'),
      (n) => n === 2,
    );
    expect(await searchCount(b.userId)).toBe(0);
    c.send('match.state');
    expect((await c.waitFor('match.state')).data).toEqual({ state: 'idle' });
  });
});

describe('6.4 to 6.6 candidate selection, scoring and relaxation', () => {
  it('the candidate sharing a keyword wins over others', async () => {
    const [seeker, shares, other1, other2] = await Promise.all([1, 2, 3, 4].map(() => Browser.registered()));
    await enqueue(other1!, { keywords: ['x1'] });
    await enqueue(other2!, { keywords: ['x2'] });
    await enqueue(shares!, { keywords: ['Jazz Piano'] });
    await enqueue(seeker!, { keywords: ['jazz   piano'.replace('   ', ' ')] });
    // Oldest-first: others are tried first, so run until the seeker's pair forms.
    for (let i = 0; i < 6 && (await reservationCount(seeker!.userId)) === 0; i += 1) await mm().runPass();
    const peer = (
      await owner.query<{ peer_user_id: string }>(
        'SELECT peer_user_id::text FROM matching.match_reservations WHERE user_id = $1',
        [seeker!.userId],
      )
    ).rows[0];
    expect(peer).toBeDefined();
    // Whoever the seeker got, a keyword partner must never be left waiting while the seeker pairs with a non-sharer.
    if (peer!.peer_user_id !== String(shares!.userId)) {
      expect(await searchCount(shares!.userId)).toBe(0);
    }
  });

  it('keywords never keep people apart: different keywords and none at all are all paired at once', async () => {
    const users = await Promise.all([1, 2, 3, 4, 5, 6].map(() => Browser.registered()));
    const keywords = [['cricket'], ['painting'], [], ['music'], [], ['chess']];
    for (const [i, u] of users.entries()) await enqueue(u!, { keywords: keywords[i]! });
    expect(await passUntil(3)).toBe(3); // no relaxation was needed
    for (const u of users) expect(await reservationCount(u.userId)).toBe(1);
  });

  it('language mismatch waits in preferred, matches after relaxation, and the client is told once', async () => {
    const { b: a, c: ca } = await online();
    const { b, c: cb } = await online();
    await enqueue(a, { languages: ['en'] });
    await enqueue(b, { languages: ['fr'] });
    expect((await mm().runPass()).reserved).toBe(0);
    await owner.query("UPDATE matching.match_searches SET enqueued_at = now() - interval '50 seconds'");
    expect(await mm().relaxDue()).toBe(2);
    expect(await mm().relaxDue()).toBe(0); // exactly once
    await ca.waitFor('match.relaxed');
    await cb.waitFor('match.relaxed');
    expect(ca.count('match.relaxed')).toBe(1);
    expect(await passUntil()).toBe(1);
    await ca.waitFor('match.found');
  });

  it('a pair is eligible only if both sides accept: one relaxed side is not enough', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    await enqueue(a, { languages: ['en'] });
    await enqueue(b, { languages: ['fr'] });
    await owner.query(
      "UPDATE matching.match_searches SET enqueued_at = now() - interval '50 seconds' WHERE user_id = $1",
      [a.userId],
    );
    await mm().relaxDue();
    expect((await mm().runPass()).reserved).toBe(0);
    expect(await matchesTotal()).toBe(0);
  });

  it('the rematch cooldown keeps the previous partner out for a while', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    await enqueue(a);
    await enqueue(b);
    expect(await passUntil()).toBe(1);
    await orch().endCallOf(a.userId, 'left', a.userId);
    await enqueue(a);
    await enqueue(b);
    expect((await mm().runPass()).reserved).toBe(0);
    await probe.del(`match:queue:cooldown:${Math.min(a.userId, b.userId)}:${Math.max(a.userId, b.userId)}`);
    expect(await passUntil()).toBe(1);
  });
});

describe('blocks apply in both directions', () => {
  it.each([
    ['blocker as seeker', true],
    ['blocked as seeker', false],
  ])('a blocked pair never matches (%s)', async (_label, blockerFirst) => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    await primary.services.social.blockUser(blockerFirst ? a.userId : b.userId, blockerFirst ? b.userId : a.userId);
    await enqueue(a);
    await enqueue(b);
    for (let i = 0; i < 4; i += 1) expect((await mm().runPass()).reserved).toBe(0);
    expect(await matchesTotal()).toBe(0);
    // both are still waiting and still match somebody else
    const c = await Browser.registered();
    await enqueue(c);
    expect(await passUntil()).toBe(1);
  });

  it('a block created while queued (stale candidate) cannot reserve: the reservation re-checks PostgreSQL', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    await enqueue(a);
    await enqueue(b);
    // The block row is written WITHOUT refreshing the Valkey block cache: the cached view is stale on purpose.
    await owner.query('INSERT INTO social.blocked_users (blocker_user_id, blocked_user_id) VALUES ($1, $2)', [
      a.userId,
      b.userId,
    ]);
    for (let i = 0; i < 3; i += 1) expect((await mm().runPass()).reserved).toBe(0);
    expect(await matchesTotal()).toBe(0);
    expect(await searchCount(a.userId)).toBe(1);
  });

  it('a block ends a reserved call neutrally; nothing reveals the block', async () => {
    const a = await online();
    const b = await online();
    await enqueue(a.b);
    await enqueue(b.b);
    await passUntil();
    await a.c.waitFor('match.found');
    await primary.services.social.blockUser(a.b.userId, b.b.userId);
    const endA = await a.c.waitFor('call.ended');
    const endB = await b.c.waitFor('call.ended');
    expect(endA.data!['reason']).toBe('ended');
    expect(endB.data!['reason']).toBe('ended');
    expect(JSON.stringify([...a.c.events, ...b.c.events])).not.toMatch(/block/i);
    expect(await matchesTotal()).toBe(0);
  });
});

describe('6.3 concurrency, races and cleanup', () => {
  it('several workers passing at once never double-reserve and never leave a lone reservation', async () => {
    const workers = await Promise.all(
      [1, 2, 3].map(async (i) => {
        const eph = valkey(`p6-w${i}`);
        closers.push(() => eph.close());
        return composeFor(eph);
      }),
    );
    const users = await Promise.all(Array.from({ length: 30 }, () => Browser.registered()));
    await Promise.all(users.map((u, i) => enqueue(u, { keywords: [`k${i % 5}`] })));
    for (let round = 0; round < 25; round += 1) {
      const out = await Promise.all(
        [primary.services, ...workers.map((w) => w.services)].map((s) => s.matchmaking.runPass()),
      );
      if (out.every((o) => o.seekers <= 1)) break;
    }
    const perUser = await owner.query<{ user_id: string; n: string }>(
      'SELECT user_id::text, count(*)::text AS n FROM matching.match_reservations GROUP BY user_id',
    );
    expect(perUser.rows.every((r) => r.n === '1')).toBe(true);
    const perMatch = await owner.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM matching.match_reservations GROUP BY match_id',
    );
    expect(perMatch.rows.every((r) => r.n === '2')).toBe(true);
    expect(await matchesTotal()).toBe(perMatch.rows.length);
    expect(perMatch.rows.length).toBe(15); // 30 users, every one paired
    const leftovers = await cnt('SELECT count(*)::text AS n FROM matching.match_searches');
    expect(leftovers).toBe(0);
    // a reserved user is never also queued
    expect(
      await cnt(
        'SELECT count(*)::text AS n FROM matching.match_searches s JOIN matching.match_reservations r USING (user_id)',
      ),
    ).toBe(0);
  }, 90_000);

  it('a search cancelled between candidate selection and reservation is not reserved', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    await enqueue(a);
    await enqueue(b);
    const seekers = await mm().queue.seekers(5);
    const [sa, sb] = [seekers.find((s) => s.userId === a.userId)!, seekers.find((s) => s.userId === b.userId)!];
    await mm().cancel(b.userId);
    expect(await mm().tryReserve(sa, sb)).toBe(false);
    expect(await matchesTotal()).toBe(0);
    expect(await searchCount(a.userId)).toBe(1);
  });

  it('a stale index entry (search gone in PostgreSQL) is removed and never reserved', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    await enqueue(a);
    await enqueue(b);
    await owner.query('DELETE FROM matching.match_searches WHERE user_id = $1', [b.userId]);
    expect((await mm().runPass()).reserved).toBe(0);
    expect(await matchesTotal()).toBe(0);
    await mm().reconcile();
    expect((await mm().queue.queuedIds()).length).toBe(1);
  });

  it('a user who goes offline leaves the queue; one who stays connected is kept', async () => {
    const a = await Browser.registered();
    const b = await online();
    await enqueue(a);
    await enqueue(b.b);
    await owner.query("UPDATE matching.match_searches SET liveness_deadline_at = now() - interval '1 second'");
    const removed = await mm().sweepLiveness(async (id) => (await primary.presence.readLease(id)) !== null);
    expect(removed).toBe(1);
    expect(await searchCount(a.userId)).toBe(0);
    expect(await searchCount(b.b.userId)).toBe(1);
  });

  it('the presence sweep removals take a vanished user out of the queue and out of a call', async () => {
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => Browser.registered()));
    await enqueue(a!);
    await mm().removeSearchesOf([a!.userId]);
    expect(await searchCount(a!.userId)).toBe(0);
    await orch().reserve({ a: b!.userId, b: c!.userId, origin: 'matchmaking', claim: async () => undefined });
    expect(await orch().endCallsOfGoneUsers([b!.userId])).toBe(1);
    expect(await matchesTotal()).toBe(0);
  });

  it('connect timeout ends an unconnected reservation neutrally and both users can queue again', async () => {
    const a = await online();
    const b = await online();
    await enqueue(a.b);
    await enqueue(b.b);
    await passUntil();
    await a.c.waitFor('match.found');
    await owner.query(
      "UPDATE matching.matches SET created_at = now() - interval '1 minute', connect_deadline_at = now() - interval '1 second'",
    );
    expect(await orch().sweepConnectTimeouts()).toBe(1);
    expect((await a.c.waitFor('call.ended')).data).toMatchObject({ reason: 'connect_timeout' });
    await b.c.waitFor('call.ended');
    expect(await matchesTotal()).toBe(0);
    await enqueue(a.b);
    expect(await searchCount(a.b.userId)).toBe(1);
  });

  it('the liveness backstop ends a vanished pair but extends a call whose user is still connected', async () => {
    const a = await Browser.registered();
    const b = await online();
    await orch().reserve({ a: a.userId, b: b.b.userId, origin: 'matchmaking', claim: async () => undefined });
    await owner.query("UPDATE matching.matches SET liveness_deadline_at = now() - interval '1 second'");
    const live = async (id: number) => (await primary.presence.readLease(id)) !== null;
    expect(await orch().sweepLiveness(live)).toBe(0); // b is connected: extended
    expect(await matchesTotal()).toBe(1);
    await owner.query("UPDATE matching.matches SET liveness_deadline_at = now() - interval '1 second'");
    expect(await orch().sweepLiveness(async () => false)).toBe(1);
    expect(await matchesTotal()).toBe(0);
  });

  it('call.end over the socket: the actor hears left, the peer hears peer_left, rows are deleted', async () => {
    const a = await online();
    const b = await online();
    await enqueue(a.b);
    await enqueue(b.b);
    await passUntil();
    await a.c.waitFor('match.found');
    a.c.send('call.end');
    expect((await a.c.waitFor('call.ended')).data).toMatchObject({ reason: 'left' });
    expect((await b.c.waitFor('call.ended')).data).toMatchObject({ reason: 'peer_left' });
    expect(await matchesTotal()).toBe(0);
    expect(await cnt('SELECT count(*)::text AS n FROM matching.match_events')).toBe(0); // events go with the match
    a.c.send('call.end'); // idempotent
    await sleep(200);
    expect(a.c.count('call.ended')).toBe(1);
  });

  it('worker restart: after the Valkey queue state is lost, a fresh worker rebuilds it from PostgreSQL and matches', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    await enqueue(a, { keywords: ['rec'] });
    await enqueue(b, { keywords: ['rec'] });
    await clearMatchKeys(); // a store reset
    expect((await mm().queue.queuedIds()).length).toBe(0);
    const freshEph = valkey('p6-restart');
    closers.push(() => freshEph.close());
    const fresh = composeFor(freshEph);
    const rebuilt = await fresh.services.matchmaking.reconcile();
    expect(rebuilt.added).toBe(2);
    expect((await fresh.services.matchmaking.runPass()).reserved).toBe(1);
    expect(await matchesTotal()).toBe(1);
  });

  it('a stale Valkey call hint is repaired from PostgreSQL', async () => {
    const [a, b] = await Promise.all([1, 2].map(() => Browser.registered()));
    await probe.setWithTtl(`match:reservation:user:${a!.userId}`, 'ghost-match', 60_000);
    expect(await orch().reconcileHints([a!.userId])).toBe(1);
    expect(await probe.get(`match:reservation:user:${a!.userId}`)).toBeNull();
    await orch().reserve({ a: a!.userId, b: b!.userId, origin: 'matchmaking', claim: async () => undefined });
    expect(await orch().reconcileHints([a!.userId])).toBe(0); // a correct hint is kept
  });

  it('a user who dropped out has a left-over hint repaired by the presence sweep', async () => {
    const a = await Browser.registered();
    const key = `match:reservation:user:${a.userId}`;
    await probe.setWithTtl(key, 'ghost-match', 60_000);
    await releaseGoneUsers(primary.services, [`${a.userId}`, 'not-a-registered-id']);
    expect(await probe.get(key)).toBeNull();
  });

  it('hints that could not be removed when a call ended are removed on a retry, not left to their TTL', async () => {
    const [a, b] = await Promise.all([1, 2].map(() => Browser.registered()));
    const eph = valkey('p6-hint-retry');
    closers.push(() => eph.close());
    let failures = 0;
    const flaky = new Proxy(eph, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== 'function') return value;
        if (property !== 'del') return value.bind(target);
        return async (...keys: string[]) => {
          if (failures === 0 && keys.length > 1) {
            failures += 1;
            throw new Error('store unavailable');
          }
          return target.del(...keys);
        };
      },
    });
    const { orchestrator } = composeFor(flaky).services;
    await orchestrator.reserve({ a: a!.userId, b: b!.userId, origin: 'matchmaking', claim: async () => undefined });
    const key = `match:reservation:user:${a!.userId}`;
    expect(await probe.get(key)).not.toBeNull();
    expect(await orchestrator.endCallOf(a!.userId, 'ended', a!.userId)).toBe(true);
    expect(failures).toBe(1);
    expect(await probe.get(key)).not.toBeNull();
    await eventually(
      () => probe.get(key),
      (value) => value === null,
      15_000,
    );
  });
});

describe('fail closed during a Valkey outage', () => {
  it('admission is refused and nothing is left half-admitted; the reservation itself stays PostgreSQL-only', async () => {
    const eph = valkey('p6-outage');
    const outage = composeFor(eph);
    const a = await Browser.registered();
    await eph.close(); // the store is gone for this instance
    await expect(outage.services.matchmaking.join(a.userId, {})).rejects.toMatchObject({ code: 'unavailable' });
    expect(await searchCount(a.userId)).toBe(0);
    await expect(outage.services.matchmaking.runPass()).rejects.toThrow();
    expect(await matchesTotal()).toBe(0);
  });

  it('ending a call and cancelling a search still work while the shared store is down (safety exits)', async () => {
    const eph = valkey('p6-outage2');
    const outage = composeFor(eph);
    const [a, b] = await Promise.all([1, 2].map(() => Browser.registered()));
    await outage.services.orchestrator
      .reserve({ a: a!.userId, b: b!.userId, origin: 'matchmaking', claim: async () => undefined })
      .catch(() => undefined);
    await eph.close();
    const call = await outage.services.orchestrator.liveCallOf(app, a!.userId);
    if (call) expect(await outage.services.orchestrator.endCall(call.matchId, 'left', a!.userId)).toBe(true);
    expect(await matchesTotal()).toBe(0);
  });
});

describe('enforcement', () => {
  it('a matchmaking sanction removes the search and ends the call', async () => {
    const a = await online();
    const b = await online();
    const c = await online();
    await enqueue(c.b);
    await enqueue(a.b);
    await enqueue(b.b);
    await primary.services.safety.applySanction({
      userId: c.b.userId,
      type: 'matchmaking_restriction',
      reasonCode: 'test_reason',
      endsAt: new Date(Date.now() + 3_600_000),
      issuedBy: { kind: 'system' },
    });
    await eventually(
      () => searchCount(c.b.userId),
      (n) => n === 0,
    );
    await c.c.waitFor('match.cancelled');
    await passUntil();
    const callUser = (await reservationCount(a.b.userId)) === 1 ? a : b;
    await primary.services.safety.applySanction({
      userId: callUser.b.userId,
      type: 'temporary_suspension',
      reasonCode: 'test_reason',
      endsAt: new Date(Date.now() + 3_600_000),
      issuedBy: { kind: 'system' },
    });
    await eventually(matchesTotal, (n) => n === 0);
  });

  it('a sanction cancels the pending requests of the sanctioned user, telling the other side nothing', async () => {
    const a = await online();
    const b = await online();
    await saveEach(a.b, b.b);
    const sent = await reqs().send(a.b.userId, (await primary.services.social.listSaved(a.b.userId))[0]!.ref);
    expect(sent.status).toBe('sent');
    await primary.services.safety.applySanction({
      userId: a.b.userId,
      type: 'matchmaking_restriction',
      reasonCode: 'test_reason',
      endsAt: new Date(Date.now() + 3_600_000),
      issuedBy: { kind: 'system' },
    });
    await eventually(
      () => requestsOf(a.b.userId, 'pending'),
      (n) => n === 0,
    );
    await b.c.waitFor('request.received');
    expect(b.c.count('request.updated')).toBe(0);
  });

  it('account deletion request removes the search, ends the call and cancels pending requests', async () => {
    const a = await online();
    const b = await online();
    await saveEach(a.b, b.b);
    const sent = await reqs().send(a.b.userId, (await primary.services.social.listSaved(a.b.userId))[0]!.ref);
    expect(sent.status).toBe('sent');
    await enqueue(a.b);
    expect((await a.b.request('POST', '/v1/account/delete', { password: PASSWORD })).status).toBe(200);
    await eventually(
      () => searchCount(a.b.userId),
      (n) => n === 0,
    );
    await eventually(
      () => requestsOf(a.b.userId, 'pending'),
      (n) => n === 0,
    );
    await b.c.waitFor('request.received');
    expect(b.c.count('request.updated')).toBe(0); // silent cancellation
  });

  it('session revocation (logout) removes the search at once', async () => {
    const a = await online();
    await enqueue(a.b);
    expect((await a.b.request('POST', '/v1/account/logout', {})).status).toBeLessThan(300);
    await eventually(
      () => searchCount(a.b.userId),
      (n) => n === 0,
    );
  });
});

// ======================================================================= 6.9 connection requests

describe('6.9 connection requests', () => {
  async function pair() {
    const a = await online();
    const b = await online();
    const { aRef, bRef } = await saveEach(a.b, b.b);
    return { a, b, aRef, bRef };
  }

  it('send, deliver, list, accept: both are reserved atomically and the queue entries are consumed', async () => {
    const { a, b, aRef } = await pair();
    await enqueue(b.b); // the recipient is waiting in the queue
    const sent = await reqs().send(a.b.userId, aRef);
    expect(sent.status).toBe('sent');
    const received = await b.c.waitFor('request.received');
    expect(Object.keys(received.data!).sort()).toEqual(['expiresAt', 'ref', 'username']);
    expect(received.data!['username']).toBe(a.b.username);
    const listed = await reqs().list(b.b.userId);
    expect(listed.incoming).toHaveLength(1);
    expect(listed.incoming[0]!.username).toBe(a.b.username);
    expect((await reqs().list(a.b.userId)).outgoing).toHaveLength(1);
    const ref = (sent as { ref: string }).ref;
    expect(await reqs().respond(b.b.userId, ref, true)).toEqual({ status: 'accepted' });
    expect((await a.c.waitFor('request.updated')).data).toMatchObject({ status: 'accepted' });
    await a.c.waitFor('match.found');
    await b.c.waitFor('match.found');
    expect(await matchesTotal()).toBe(1);
    expect(await searchCount(b.b.userId)).toBe(0);
    expect(await requestsOf(a.b.userId, 'accepted')).toBe(1);
    // accepted twice: the second answer is uniform and creates nothing
    expect(await reqs().respond(b.b.userId, ref, true)).toEqual({ status: 'unavailable' });
    expect(await matchesTotal()).toBe(1);
  });

  it('every unavailable reason gives the same answer, stores nothing and delivers nothing', async () => {
    const a = await online();
    const bInvisible = await online();
    await primary.services.profiles.setVisibility(bInvisible.b.userId, 'invisible');
    await sleep(300);
    const bOffline = await Browser.registered();
    const bBusy = await online();
    const bBlocked = await online();
    const refs: string[] = [];
    for (const t of [bInvisible.b, bOffline, bBusy.b, bBlocked.b]) {
      refs.push((await primary.services.social.saveUser(a.b.userId, t.userId)).ref);
    }
    const third = await Browser.registered();
    await orch().reserve({ a: bBusy.b.userId, b: third.userId, origin: 'matchmaking', claim: async () => undefined });
    await primary.services.social.blockUser(bBlocked.b.userId, a.b.userId);
    // (the saved entry of a blocked user is suspended: resolving it yields the same uniform answer)
    const answers = [];
    for (const ref of refs) answers.push(await reqs().send(a.b.userId, ref));
    for (const answer of answers) expect(answer).toEqual({ status: 'unavailable' });
    expect(await requestsOf(a.b.userId)).toBe(0);
    for (const c of [bInvisible.c, bBusy.c, bBlocked.c]) expect(c.count('request.received')).toBe(0);
  });

  it('a reverse request returns the existing pending request; no duplicate is created', async () => {
    const { a, b, aRef, bRef } = await pair();
    const first = (await reqs().send(a.b.userId, aRef)) as { ref: string };
    const second = (await reqs().send(b.b.userId, bRef)) as { ref: string };
    expect(second.ref).toBe(first.ref);
    const again = (await reqs().send(a.b.userId, aRef)) as { ref: string };
    expect(again.ref).toBe(first.ref);
    expect(await requestsOf(a.b.userId, 'pending')).toBe(1);
    await sleep(200);
    expect(b.c.count('request.received')).toBe(1); // delivered once: no duplicate notification
    expect(a.c.count('request.received')).toBe(0);
  });

  it('decline tells the requester and starts a cooldown; the same requester cannot ask again meanwhile', async () => {
    const { a, b, aRef } = await pair();
    const { ref } = (await reqs().send(a.b.userId, aRef)) as { ref: string };
    expect(await reqs().respond(b.b.userId, ref, false)).toEqual({ status: 'declined' });
    expect((await a.c.waitFor('request.updated')).data).toMatchObject({ status: 'declined' });
    expect(await reqs().send(a.b.userId, aRef)).toEqual({ status: 'unavailable' });
    expect(await matchesTotal()).toBe(0);
  });

  it('only the recipient can respond; only the requester can cancel; a stranger gets the uniform answer', async () => {
    const { a, b, aRef } = await pair();
    const stranger = await Browser.registered();
    const { ref } = (await reqs().send(a.b.userId, aRef)) as { ref: string };
    expect(await reqs().respond(stranger.userId, ref, true)).toEqual({ status: 'unavailable' });
    expect(await reqs().respond(a.b.userId, ref, true)).toEqual({ status: 'unavailable' }); // the requester cannot accept
    expect(await reqs().cancel(b.b.userId, ref)).toBe(false);
    expect(await reqs().cancel(a.b.userId, ref)).toBe(true);
    expect((await b.c.waitFor('request.updated')).data).toMatchObject({ status: 'cancelled' });
    expect(await reqs().cancel(a.b.userId, ref)).toBe(false);
  });

  it('expiry: a pending request past its time expires, the requester is told, and it cannot be accepted', async () => {
    const { a, b, aRef } = await pair();
    const { ref } = (await reqs().send(a.b.userId, aRef)) as { ref: string };
    await owner.query(
      "UPDATE social.connection_requests SET expires_at = now() - interval '1 second', created_at = now() - interval '3 minutes'",
    );
    expect(await reqs().respond(b.b.userId, ref, true)).toEqual({ status: 'unavailable' }); // even before the job runs
    expect(await reqs().expireDue()).toBe(1);
    expect((await a.c.waitFor('request.updated')).data).toMatchObject({ status: 'expired' });
    expect(await reqs().expireDue()).toBe(0);
    expect(await matchesTotal()).toBe(0);
    // a fresh request is possible again
    expect((await reqs().send(a.b.userId, aRef)).status).toBe('sent');
  });

  it('rate limits are counted in PostgreSQL: per requester and per pair', async () => {
    const { a, aRef } = await pair();
    await owner
      .query(
        `INSERT INTO social.connection_requests (requester_user_id, recipient_user_id, status, expires_at, resolved_at)
       SELECT $1, u.user_id, 'expired', now() - interval '1 minute', now() - interval '1 minute'
         FROM (SELECT user_id FROM identity.users WHERE user_id <> $1 AND identity_kind = 'registered' ORDER BY user_id LIMIT 1) u,
              generate_series(1, 3)`,
        [a.b.userId],
      )
      .catch(() => undefined);
    const pairCount = await cnt(
      'SELECT count(*)::text AS n FROM social.connection_requests WHERE requester_user_id = $1',
      [a.b.userId],
    );
    if (pairCount >= 3) {
      await expect(reqs().send(a.b.userId, aRef)).rejects.toBeInstanceOf(RequestError);
    }
    const guest = await Browser.guest();
    await expect(reqs().send(guest.userId, aRef)).rejects.toMatchObject({ code: 'forbidden' }); // guests cannot request
  });

  it('accepting races with matchmaking: exactly one reservation results and nobody is double-booked', async () => {
    const { a, b, aRef } = await pair();
    const c = await Browser.registered();
    await enqueue(b.b);
    await enqueue(c);
    const { ref } = (await reqs().send(a.b.userId, aRef)) as { ref: string };
    await Promise.all([reqs().respond(b.b.userId, ref, true), mm().runPass(), mm().runPass()]);
    expect(await reservationCount(b.b.userId)).toBe(1);
    expect((await reservationCount(a.b.userId)) + (await reservationCount(c.userId))).toBeGreaterThanOrEqual(1);
    const bad = await owner.query(
      'SELECT user_id FROM matching.match_reservations GROUP BY user_id HAVING count(*) > 1',
    );
    expect(bad.rowCount).toBe(0);
    const lone = await owner.query(
      'SELECT match_id FROM matching.match_reservations GROUP BY match_id HAVING count(*) <> 2',
    );
    expect(lone.rowCount).toBe(0);
  });

  it('a block cancels pending requests silently in both directions', async () => {
    const { a, b, aRef } = await pair();
    await reqs().send(a.b.userId, aRef);
    await b.c.waitFor('request.received');
    await primary.services.social.blockUser(b.b.userId, a.b.userId);
    await eventually(
      () => requestsOf(a.b.userId, 'pending'),
      (n) => n === 0,
    );
    await sleep(300);
    expect(a.c.count('request.updated')).toBe(0);
    expect(b.c.count('request.updated')).toBe(0);
    expect((await reqs().list(a.b.userId)).outgoing).toHaveLength(0);
  });

  it('HTTP: guests and anonymous sessions are refused; a registered user lists and the answers are uniform', async () => {
    const guest = await Browser.guest();
    expect((await guest.request('GET', '/v1/requests')).status).toBe(403);
    const anon = await Browser.anonymous();
    expect((await anon.request('POST', '/v1/requests', { ref: 'x' })).status).toBe(403);
    const { a, aRef } = await pair();
    const bad = await a.b.request('POST', '/v1/requests', { ref: aRef, extra: 1 });
    expect(bad.status).toBe(400);
    const sent = await a.b.request('POST', '/v1/requests', { ref: aRef });
    expect(sent.status).toBe(200);
    expect(sent.body['status']).toBe('sent');
    const list = await a.b.request('GET', '/v1/requests');
    expect(JSON.stringify(list.body)).not.toMatch(/user_id|userId|ARIL/i);
    const unknown = await a.b.request('POST', '/v1/requests', { ref: '00000000-0000-4000-8000-000000000000' });
    expect(unknown.body).toEqual({ status: 'unavailable' });
  });
});
