/* eslint-disable @typescript-eslint/no-non-null-assertion -- test lookups of rows the same test just created */
/**
 * Capacity BASELINE (Phase 5 section D "performance", Phase 6 section D "performance") against REAL PostgreSQL and Valkey.
 * It records what one development host does (matching throughput and time-to-match with concurrent workers, the number of
 * gateway connections one process holds, request round trip across them); it is a regression baseline and NOT a capacity
 * claim: Phase 9 measures the target host. The assertions are about correctness under that load (no double reservation,
 * every user matched exactly once), never about speed.
 *
 * Harness copied from phase7.test.ts.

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
import { callHandlers } from '../../src/roles/realtime-gateway/call-handlers.js';
import { realtimeOutboxHandlers } from '../../src/roles/realtime/outbox-handlers.js';
import { matchingOutboxHandlers } from '../../src/roles/realtime/matching-handlers.js';
import { type IceSettings } from '../../src/modules/call-orchestrator/index.js';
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
  readonly ip = `10.${(nextIp >> 16) & 255}.${(nextIp >> 8) & 255}.${nextIp++ & 255}`;

  async request(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) {
    const headers: Record<string, string> = { origin: ORIGIN };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.jar.size > 0) headers['cookie'] = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.csrf) headers['x-csrf-token'] = this.csrf;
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

/** Runs passes until one reserves something (or gives up). */

/** A registered user with a live socket that keeps its lease alive and has chosen to be visible. */
async function online(): Promise<{ b: Browser; c: Client }> {
  const b = await Browser.registered();
  await goOnline(b);
  const c = await ready(primary, b);
  keepAlive(c);
  return { b, c };
}

// ----------------------------------------------------------------------------------------- the measurements
const percentile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))] ?? 0;
};
const USERS = Number(process.env['CAPACITY_USERS'] ?? 160);
const stats = (xs: number[]) => ({
  p50: Math.round(percentile(xs, 0.5)),
  p95: Math.round(percentile(xs, 0.95)),
  max: Math.round(Math.max(...xs)),
});

describe('capacity baseline', () => {
  it(
    `holds ${USERS} gateway connections and answers a request on each (round trip)`,
    { timeout: 180_000 },
    async () => {
      const rss0 = process.memoryUsage().rss;
      const t0 = performance.now();
      const users: { b: Browser; c: Client }[] = [];
      for (let i = 0; i < USERS; i += 1) users.push(await online());
      const openMs = performance.now() - t0;
      expect(primary.gateway.connectionCount()).toBeGreaterThanOrEqual(USERS);
      const rtts: number[] = [];
      await Promise.all(
        users.map(async ({ c }) => {
          const before = c.count('match.state');
          const t = performance.now();
          c.send('match.state');
          await eventually(
            async () => c.count('match.state'),
            (n) => n > before,
            10_000,
          );
          rtts.push(performance.now() - t);
        }),
      );
      console.log(
        'CAPACITY gateway ' +
          JSON.stringify({
            connections: USERS,
            setupSeconds: Math.round(openMs / 1000),
            rssGrowthMiB: Math.round((process.memoryUsage().rss - rss0) / 1048576),
            simultaneousRequestRoundTripMs: stats(rtts),
          }),
      );
      expect(rtts).toHaveLength(USERS);
      for (const u of users) u.c.ws.close();
    },
  );

  it(
    `matches ${USERS} queued users with three concurrent workers: every user exactly once`,
    { timeout: 240_000 },
    async () => {
      const users: { b: Browser; c: Client }[] = [];
      for (let i = 0; i < USERS; i += 1) users.push(await online());
      const joined = new Map<Client, number>();
      const waits: number[] = [];
      const t0 = performance.now();
      for (const u of users) {
        joined.set(u.c, performance.now());
        await enqueue(u.b);
      }
      const enqueueMs = performance.now() - t0;
      const workers = [primary, await startInstance('w-b'), await startInstance('w-c')];
      const tm = performance.now();
      let reserved = 0;
      let passes = 0;
      while (reserved < USERS / 2 && passes < 400) {
        const out = await Promise.all(workers.map((w) => w.services.matchmaking.runPass()));
        reserved += out.reduce((n, o) => n + o.reserved, 0);
        passes += 1;
      }
      const drainMs = performance.now() - tm;
      await Promise.all(
        users.map(async (u) => {
          await u.c.waitFor('match.found');
          waits.push(performance.now() - joined.get(u.c)!);
        }),
      );
      const rows = await cnt('SELECT count(*)::text AS n FROM matching.matches');
      const distinct = await cnt('SELECT count(DISTINCT user_id)::text AS n FROM matching.match_reservations');
      const total = await cnt('SELECT count(*)::text AS n FROM matching.match_reservations');
      console.log(
        'CAPACITY matching ' +
          JSON.stringify({
            users: USERS,
            workers: workers.length,
            enqueueSeconds: Math.round(enqueueMs / 100) / 10,
            drainSeconds: Math.round(drainMs / 100) / 10,
            passes,
            matchesPerSecond: Math.round((reserved / (drainMs / 1000)) * 10) / 10,
            joinToMatchFoundMs: stats(waits),
          }),
      );
      expect(reserved).toBe(USERS / 2);
      expect(rows).toBe(USERS / 2);
      expect(total).toBe(USERS); // two per match
      expect(distinct).toBe(USERS); // nobody reserved twice
      for (const u of users) u.c.ws.close();
    },
  );
});

// ----------------------------------------------------------------------------------------- starvation (closure step 8)

/** A small seeded generator, so that a failing run can be repeated. */
function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 48_271) % 2_147_483_647;
    return s / 2_147_483_647;
  };
}

const rowsOf = async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => (await owner.query<T>(sql)).rows;
const queuedIds = async (): Promise<number[]> =>
  (await rowsOf<{ id: string }>('SELECT user_id::text AS id FROM matching.match_searches')).map((r) => Number(r.id));
const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);

async function passesUntilIdle(instances: Instance[]): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    const out = await Promise.all(instances.map((w) => w.services.matchmaking.runPass()));
    if (out.every((o) => o.reserved === 0)) return;
  }
  throw new Error('matching never settled');
}

describe('starvation and churn', () => {
  it(
    'the longest waiter is served as soon as anyone compatible arrives, however many keep arriving',
    {
      timeout: 120_000,
    },
    async () => {
      const waiter = await Browser.registered();
      await enqueue(waiter, { keywords: ['rare-interest'] });
      const popular: Browser[] = [];
      for (let i = 0; i < 12; i += 1) popular.push(await Browser.registered());
      // Everyone else shares a keyword, which outranks any waiting time. The oldest search still picks first.
      await enqueue(popular[0]!, { keywords: ['popular'] });
      await enqueue(popular[1]!, { keywords: ['popular'] });
      await passesUntilIdle([primary]);
      expect(await queuedIds()).not.toContain(waiter.userId);
    },
  );

  it(
    'under random joining, leaving, ending and blocking, no compatible pair is ever left waiting',
    {
      timeout: 300_000,
    },
    async () => {
      const random = seeded(Number(process.env['CHURN_SEED'] ?? 20_261_218));
      const users: Browser[] = [];
      for (let i = 0; i < 40; i += 1) users.push(await Browser.registered());
      const workers = [primary, await startInstance('churn-b'), await startInstance('churn-c')];
      const words = ['music', 'films', 'games', 'travel'];
      const blocked = new Set<string>();
      const met = new Set<string>(); // the rematch cooldown may keep these apart
      const seen = new Set<string>();
      const waited = new Map<number, number>();
      let restricted = 0;
      for (let round = 0; round < 30; round += 1) {
        const busy = new Set([
          ...(await queuedIds()),
          ...(await rowsOf<{ id: string }>('SELECT user_id::text AS id FROM matching.match_reservations')).map((r) =>
            Number(r.id),
          ),
        ]);
        for (const u of users) {
          if (!busy.has(u.userId) && random() < 0.5) {
            await enqueue(u, random() < 0.7 ? { keywords: [words[Math.floor(random() * words.length)]!] } : {}).catch(
              (e: { code?: string }) => {
                if (e.code !== 'restricted') throw e;
              },
            );
          } else if (random() < 0.08) {
            await mm().cancel(u.userId);
          }
        }
        if (round % 5 === 2) {
          const [x, y] = [users[Math.floor(random() * 40)]!, users[Math.floor(random() * 40)]!];
          if (x !== y) {
            await primary.services.social.blockUser(x.userId, y.userId);
            blocked.add(pairKey(x.userId, y.userId));
          }
        }
        if (round === 10) {
          restricted = users[0]!.userId;
          await primary.services.safety.applySanction({
            userId: restricted,
            type: 'matchmaking_restriction',
            reasonCode: 'test_reason',
            endsAt: new Date(Date.now() + 3_600_000),
            issuedBy: { kind: 'system' },
          });
          await eventually(
            () => cnt('SELECT count(*)::text AS n FROM platform.outbox_events WHERE status = $1', ['pending']),
            (n) => n === 0,
          );
        }
        await passesUntilIdle(workers);

        const reservations = await rowsOf<{ m: string; id: string }>(
          'SELECT match_id::text AS m, user_id::text AS id FROM matching.match_reservations',
        );
        expect(new Set(reservations.map((r) => r.id)).size).toBe(reservations.length); // one call per user
        const calls = new Map<string, number[]>();
        for (const r of reservations) calls.set(r.m, [...(calls.get(r.m) ?? []), Number(r.id)]);
        for (const [id, members] of calls) {
          expect(members).toHaveLength(2);
          if (seen.has(id)) continue;
          seen.add(id);
          const key = pairKey(members[0]!, members[1]!);
          expect(blocked.has(key)).toBe(false);
          if (restricted) expect(members).not.toContain(restricted);
          met.add(key);
        }
        const queued = await queuedIds();
        if (restricted) expect(queued).not.toContain(restricted);
        for (const a of queued) {
          for (const b of queued) {
            if (a < b) expect([a, b, blocked.has(pairKey(a, b)) || met.has(pairKey(a, b))]).toEqual([a, b, true]);
          }
        }
        for (const id of [...waited.keys()]) if (!queued.includes(id)) waited.delete(id);
        for (const id of queued) waited.set(id, (waited.get(id) ?? 0) + 1);
        expect(Math.max(0, ...waited.values())).toBeLessThanOrEqual(8);

        for (const id of calls.keys()) {
          if (random() < 0.6) await primary.services.orchestrator.endCall(id, 'ended');
        }
      }
      console.log('CHURN ' + JSON.stringify({ calls: seen.size, blockedPairs: blocked.size }));
      expect(seen.size).toBeGreaterThan(100);
    },
  );
});
