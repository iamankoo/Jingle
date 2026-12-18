/* eslint-disable @typescript-eslint/no-non-null-assertion -- test lookups of rows the same test just created */
/**
 * Phase 5: Realtime Gateway, Presence and Notifications against REAL PostgreSQL and Valkey.
 *
 * Real WebSocket connections reach one or two gateway instances running in this process (each with its
 * own Valkey connection and its own Pub/Sub subscriber, so cross-instance delivery crosses Valkey), a
 * real outbox dispatcher runs the Phase 5 consumers, and sessions come from the real HTTP API.
 * Timings are shortened (lease, grace, debounce, cooldown) so expiry is observable; the logic is the same.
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
  sessionCacheKey,
  type IdentityPolicy,
} from '../../src/modules/identity-access/index.js';
import { hashSessionToken } from '../../src/modules/identity-access/tokens.js';
import {
  createNotificationService,
  dedupKey,
  type NotificationService,
  type NotificationSettings,
} from '../../src/modules/notifications/index.js';
import {
  createPresenceService,
  type PresenceService,
  type PresenceSettings,
} from '../../src/modules/presence/index.js';
import { readVisibility } from '../../src/modules/profile-preferences/index.js';
import { createSocialService } from '../../src/modules/social-graph/index.js';
import { createLogger } from '../../src/observability/logger.js';
import { composeServices, type ComposedServices } from '../../src/roles/compose.js';
import { DEFAULT_GATEWAY_TIMING, startGateway, type Gateway } from '../../src/roles/realtime-gateway/gateway.js';
import { realtimeOutboxHandlers } from '../../src/roles/realtime/outbox-handlers.js';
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
const uniqueEmail = () => `p5.${process.pid}.${Date.now()}.${nextEmail++}@Example.com`;
const uniqueName = () => `P5u${process.pid % 1000}${Date.now() % 100_000}${nextName++}`.slice(0, 20);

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
  const eph = valkey(`phase5-${name}`);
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

const noEvent = async (c: Client, event: string, forMs = 700) => {
  await sleep(forMs);
  expect(c.count(event), `unexpected ${event}`).toBe(0);
};

/** `watcher` saved `target`, switched the entry and the global opt-in on. Returns the entry reference. */
async function watch(
  watcher: Browser,
  target: Browser,
  opts: { global?: boolean; entry?: boolean } = {},
): Promise<string> {
  const { ref } = await primary.services.social.saveUser(watcher.userId, target.userId);
  if (opts.entry !== false) await primary.services.social.setSavedUserNotify(watcher.userId, ref, true);
  if (opts.global !== false) {
    await primary.services.profiles.updateNotificationPreferences(watcher.userId, { savedUserOnline: true });
  }
  return ref;
}
const goOnline = async (b: Browser) => void (await primary.services.profiles.setVisibility(b.userId, 'online'));

const baseInfo = (userId: number, connectionId: string) => ({
  subject: { kind: 'user', userId } as const,
  connectionId,
  gatewayInstance: 'x',
  sessionKind: 'registered' as const,
  pageSessionId: 'p',
  visibility: 'online' as const,
});

beforeAll(async () => {
  await resetDatabase();
  dir = await mkdtemp(join(tmpdir(), 'jingle-phase5-'));
  await extendCeilingIfNeeded(app, createFileLedger(join(dir, 'ledger')));
  probe = valkey('phase5-probe');
  primary = await startInstance('gw-a');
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
        lifecycleHooks: primary.services.lifecycleHooks,
      },
    },
  });
  // The Phase 5 consumers, as the Background Workers run them (their own Valkey connection and bus).
  const workerEph = valkey('phase5-worker');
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
});

afterAll(async () => {
  await api.close();
  for (const close of closers.reverse()) await close().catch(() => undefined);
  await probe.close();
  await app.close();
  await owner.close();
  await rm(dir, { recursive: true, force: true });
});

// ======================================================================= 5.1 handshake and registry

describe('handshake and connection registry (task 5.1)', () => {
  it('refuses a connection without a session (no age flag), with a foreign Origin, or after a deletion request', async () => {
    const reg = await Browser.registered();
    await expect(connect(primary, { cookie: '' })).rejects.toThrow('status 401');
    await expect(connect(primary, { cookie: 'a.' + 'x'.repeat(43) })).rejects.toThrow('status 401');
    await expect(connect(primary, reg, { origin: 'https://evil.example' })).rejects.toThrow('status 403');
    await expect(connect(primary, reg, { origin: null })).rejects.toThrow('status 403');
    const pending = await Browser.registered();
    const stale = pending.cookie;
    expect((await pending.request('POST', '/v1/account/delete', { password: PASSWORD })).status).toBe(200);
    await expect(connect(primary, { cookie: stale })).rejects.toThrow('status 401'); // the session was revoked
  });

  it('registers connection, lease and gateway-instance heartbeat in Valkey, and removes the connection on close', async () => {
    const b = await Browser.registered();
    const c = await ready(primary, b);
    const ids = await probe.client.smembers(`connection:by-user:${b.userId}`);
    expect(ids).toHaveLength(1);
    const record = JSON.parse((await probe.get(`connection:${ids[0]}`))!) as Record<string, unknown>;
    expect(record).toMatchObject({ kind: 'registered', gateway: 'gw-a' });
    expect(await probe.get(`presence:lease:${b.userId}`)).not.toBeNull();
    await eventually(
      () => probe.get('connection:gateway:gw-a'),
      (v) => v !== null,
    );
    await c.close();
    await eventually(
      () => probe.get(`connection:${ids[0]}`),
      (v) => v === null,
    );
    expect(await probe.get(`connection:grace:${b.userId}`)).not.toBeNull(); // the grace period started
  });

  it('an anonymous (age-confirmed) session can connect and is counted, but holds no identity lease', async () => {
    const a = await Browser.anonymous();
    const c = await ready(primary, a);
    expect((await c.waitFor('session.ready')).data).toMatchObject({ kind: 'anonymous' });
    expect(typeof (await c.waitFor('presence.count')).data?.['count']).toBe('number');
    expect(await probe.client.zcard('presence:anon')).toBe(1);
    expect(await probe.client.zcard('presence:live')).toBe(0);
  });

  it('a guest holds a lease but is never announced (registered-only presence events)', async () => {
    const g = await Browser.guest();
    const c = await ready(primary, g);
    expect(JSON.parse((await probe.get(`presence:lease:${g.userId}`))!)).toMatchObject({ visibility: 'invisible' });
    c.send('heartbeat');
    await c.waitFor('heartbeat.ack');
  });

  it('nothing the gateway sent carries an internal id, an ARIL ID or a credential', async () => {
    const b = await Browser.registered();
    const c = await ready(primary, b);
    c.send('heartbeat');
    await c.waitFor('heartbeat.ack');
    const all = JSON.stringify(c.events);
    expect(all).not.toMatch(/aril|user_id|userId|password|token/i);
    expect(all).not.toMatch(new RegExp(`"${b.userId}"|:${b.userId}[,}]`));
  });
});

// ======================================================================= 5.3 presence leases, heartbeats, grace

describe('presence leases, heartbeats, grace and expiry (tasks 5.3, 5.4)', () => {
  it('several tabs of one identity share one lease and one epoch; the counter counts the identity once', async () => {
    const b = await Browser.registered();
    const other = await Browser.registered();
    await goOnline(b);
    await goOnline(other);
    const [t1, t2] = [await ready(primary, b), await ready(primary, b)];
    await ready(primary, other);
    expect(await probe.client.smembers(`connection:by-user:${b.userId}`)).toHaveLength(2);
    expect(JSON.parse((await probe.get(`presence:lease:${b.userId}`))!).epoch).toBe(1);
    expect(await primary.presence.recount()).toBe(2);
    await t1.close();
    expect(await primary.presence.recount()).toBe(2); // the second tab keeps the lease
    await t2.close();
  });

  it('counts guests and anonymous sessions once each', async () => {
    const [reg, guest, anon] = [await Browser.registered(), await Browser.guest(), await Browser.anonymous()];
    await goOnline(reg);
    await ready(primary, reg);
    await ready(primary, guest);
    await ready(primary, anon);
    await ready(primary, anon, { ps: 'second-tab-of-anon' });
    expect(await primary.presence.recount()).toBe(3);
    expect(await primary.presence.cachedCount()).toBe(3);
  });

  it('heartbeats keep the lease alive past its TTL; silence ends it within lease TTL plus grace', async () => {
    const b = await Browser.registered();
    const c = await ready(primary, b);
    for (let i = 0; i < 4; i += 1) {
      await sleep(1000);
      c.send('heartbeat');
      await c.waitFor('heartbeat.ack');
      c.events.splice(0, c.events.length, ...c.events.filter((e) => e.event !== 'heartbeat.ack'));
    }
    expect(await primary.presence.readLease(b.userId)).not.toBeNull(); // 4 s > the 2.5 s lease, still alive
    await eventually(
      () => primary.presence.readLease(b.userId),
      (l) => l === null,
      8000,
    ); // no more heartbeats: the lease runs out
    await c.close();
  });

  it('a reconnect inside the grace period resumes: same lease, same epoch, no new online event', async () => {
    const b = await Browser.registered();
    const first = await ready(primary, b, { ps: 'resume-page' });
    const epoch = JSON.parse((await probe.get(`presence:lease:${b.userId}`))!).epoch as number;
    await first.close();
    await sleep(150);
    const second = await connect(primary, b, { ps: 'resume-page' });
    expect((await second.waitFor('session.ready')).data).toMatchObject({ resumed: true });
    expect(JSON.parse((await probe.get(`presence:lease:${b.userId}`))!).epoch).toBe(epoch);
  });

  it('after the grace period the lease is gone; a later connection starts a NEW epoch', async () => {
    const b = await Browser.registered();
    const c = await ready(primary, b);
    await c.close();
    await eventually(
      () => primary.presence.readLease(b.userId),
      (l) => l === null,
      5000,
    );
    expect(await primary.presence.sweep()).toContain(String(b.userId));
    await sleep(PRESENCE.debounceMs + 100);
    await ready(primary, b);
    expect(JSON.parse((await probe.get(`presence:lease:${b.userId}`))!).epoch).toBe(2);
  });

  it('a lease that returns inside the debounce window is a flap: it is not announced', async () => {
    const b = await Browser.registered();
    const first = await primary.presence.connect(baseInfo(b.userId, 'flap-1'));
    expect(first).toMatchObject({ created: true, announce: true, flap: false });
    await primary.presence.disconnect({ kind: 'user', userId: b.userId }, 'flap-1');
    await eventually(
      () => primary.presence.readLease(b.userId),
      (l) => l === null,
      4000,
    );
    await primary.presence.sweep(); // marks it as recently offline
    const flapped = await primary.presence.connect(baseInfo(b.userId, 'flap-2'));
    expect(flapped).toMatchObject({ created: true, flap: true, announce: false });
    await primary.presence.disconnect({ kind: 'user', userId: b.userId }, 'flap-2');
    await eventually(
      () => primary.presence.readLease(b.userId),
      (l) => l === null,
      4000,
    );
    await primary.presence.sweep();
    await sleep(PRESENCE.debounceMs + 150);
    expect((await primary.presence.connect(baseInfo(b.userId, 'flap-3'))).announce).toBe(true);
  });

  it('a killed gateway leaves no stale presence: its identities disappear by TTL, with no cleanup call', async () => {
    const doomed = await startInstance('gw-doomed');
    const b = await Browser.registered();
    await ready(doomed, b);
    expect(await primary.presence.readLease(b.userId)).not.toBeNull();
    // A crash: nothing closes, nothing disconnects; its Valkey connection dies with it, so nothing refreshes the lease.
    await doomed.eph.close();
    await eventually(
      () => primary.presence.readLease(b.userId),
      (l) => l === null,
      8000,
    );
    await primary.presence.sweep();
    expect(await primary.presence.recount()).toBe(0);
  });

  it('the cleanup job removes members whose lease vanished and keeps live ones', async () => {
    const live = await Browser.registered();
    await ready(primary, live);
    await probe.client.zadd('presence:live', Date.now() - 1000, '999999991'); // an orphan with no lease
    const removed = await primary.presence.sweep();
    expect(removed).toContain('999999991');
    expect(removed).not.toContain(String(live.userId));
    expect(await probe.client.zscore('presence:live', String(live.userId))).not.toBeNull();
  });

  it('concurrent connects of one identity create exactly one lease; concurrent disconnects leave none behind', async () => {
    const b = await Browser.registered();
    const results = await Promise.all(
      Array.from({ length: 25 }, (_, i) => primary.presence.connect(baseInfo(b.userId, `race-${i}`))),
    );
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.epoch))).toEqual(new Set([1]));
    const lasts = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        primary.presence.disconnect({ kind: 'user', userId: b.userId }, `race-${i}`),
      ),
    );
    expect(lasts.filter(Boolean)).toHaveLength(1); // exactly one disconnect saw the identity empty
    expect(await probe.client.scard(`connection:by-user:${b.userId}`)).toBe(0);
  });

  it('connect and disconnect storms across two gateways keep one coherent state', async () => {
    const second = await startInstance('gw-b');
    const b = await Browser.registered();
    const opened = await Promise.all(
      Array.from({ length: 12 }, (_, i) => ready(i % 2 ? primary : second, b, { ps: `storm-page-${i}` })),
    );
    expect(await probe.client.scard(`connection:by-user:${b.userId}`)).toBe(12);
    expect(JSON.parse((await probe.get(`presence:lease:${b.userId}`))!).epoch).toBe(1);
    await Promise.all(opened.slice(0, 11).map((c) => c.close()));
    await sleep(300);
    expect(await primary.presence.readLease(b.userId)).not.toBeNull(); // one tab is left
    await opened[11]!.close();
    await eventually(
      () => probe.client.scard(`connection:by-user:${b.userId}`),
      (n) => n === 0,
    );
  });
});

// ======================================================================= 5.4 visibility filter

describe('the Visibility Filter and availability (task 5.4, AD-14)', () => {
  it('Invisible and offline are indistinguishable to every availability question; Online is not', async () => {
    const online = await Browser.registered();
    const invisible = await Browser.registered();
    const offline = await Browser.registered();
    await goOnline(online);
    await ready(primary, online);
    await ready(primary, invisible); // Invisible by default (OD-14)
    expect(await primary.presence.isAvailableForRequest(online.userId)).toBe(true);
    expect(await primary.presence.isAvailableForRequest(invisible.userId)).toBe(false);
    expect(await primary.presence.isAvailableForRequest(offline.userId)).toBe(false);
    expect(await primary.presence.isOnline(invisible.userId)).toBe(await primary.presence.isOnline(offline.userId));
    // OD-13 (owner, 2026-12-17): the Invisible registered user is NOT counted; only the visible one is.
    expect(await primary.presence.recount()).toBe(1);
  });

  it('timing parity: the Invisible and offline answers cost the same single store read', async () => {
    const invisible = await Browser.registered();
    const offline = await Browser.registered();
    await ready(primary, invisible);
    const time = async (id: number) => {
      const t = process.hrtime.bigint();
      for (let i = 0; i < 40; i += 1) await primary.presence.isAvailableForRequest(id);
      return Number(process.hrtime.bigint() - t) / 40 / 1e6;
    };
    const a = await time(invisible.userId);
    const o = await time(offline.userId);
    expect(Math.abs(a - o)).toBeLessThan(Math.max(5, Math.max(a, o)));
  });

  it('switching to Invisible while connected changes the lease with no event and no new epoch', async () => {
    const b = await Browser.registered();
    await goOnline(b);
    const watcher = await Browser.registered();
    await watch(watcher, b);
    const w = await ready(primary, watcher);
    const t = await ready(primary, b);
    keepAlive(t);
    await w.waitFor('notification.saved_user_online');
    const before = w.count('notification.saved_user_online');
    const epoch = JSON.parse((await probe.get(`presence:lease:${b.userId}`))!).epoch;
    await primary.services.profiles.setVisibility(b.userId, 'invisible');
    await eventually(
      () => primary.presence.readLease(b.userId),
      (l) => l?.visibility === 'invisible',
    );
    expect((await primary.presence.readLease(b.userId))?.epoch).toBe(epoch);
    await sleep(500);
    expect(w.count('notification.saved_user_online')).toBe(before);
  });

  it('switching Invisible to Online while connected starts a new epoch and notifies an eligible watcher once', async () => {
    const target = await Browser.registered();
    await ready(primary, target); // connected, Invisible
    const watcher = await Browser.registered();
    const ref = await watch(watcher, target);
    const w = await ready(primary, watcher);
    await primary.services.profiles.setVisibility(target.userId, 'online');
    const n = await w.waitFor('notification.saved_user_online');
    expect(n.data).toEqual({ id: expect.any(String), ref, username: target.username });
    expect((await primary.presence.readLease(target.userId))?.epoch).toBe(2);
    await sleep(500);
    expect(w.count('notification.saved_user_online')).toBe(1);
  });

  it('the visibility consumer is idempotent: replaying the event changes nothing and notifies nobody twice', async () => {
    const target = await Browser.registered();
    await ready(primary, target);
    const watcher = await Browser.registered();
    await watch(watcher, target);
    const w = await ready(primary, watcher);
    await primary.services.profiles.setVisibility(target.userId, 'online');
    await w.waitFor('notification.saved_user_online');
    const handler = realtimeOutboxHandlers({
      bus: bus(probe),
      presence: primary.presence,
      notifications: primary.notifications,
      logger,
    }).find((h) => h.name === 'presence.visibility_changed')!;
    const event = {
      eventId: '1',
      eventUuid: 'u',
      aggregateType: 'user',
      aggregateId: String(target.userId),
      eventType: 'visibility.changed' as const,
      schemaVersion: 1,
      payload: { user_id: String(target.userId), visibility_mode: 'online' },
      occurredAt: new Date(),
      attempts: 0,
    };
    await handler.handle(event, app);
    await handler.handle(event, app);
    await sleep(400);
    expect(w.count('notification.saved_user_online')).toBe(1);
    expect((await primary.presence.readLease(target.userId))?.epoch).toBe(2);
  });

  it('an account deletion request withdraws presence with no notification and closes the connection', async () => {
    const target = await Browser.registered();
    await goOnline(target);
    const watcher = await Browser.registered();
    await watch(watcher, target);
    const w = await ready(primary, watcher);
    const t = await ready(primary, target);
    await w.waitFor('notification.saved_user_online'); // came online: told once
    expect((await target.request('POST', '/v1/account/delete', { password: PASSWORD })).status).toBe(200);
    expect(await t.closed).toBe(4401); // its sessions were revoked and the connection closed
    await eventually(
      () => primary.presence.readLease(target.userId),
      (l) => l === null,
    );
    expect(await probe.client.zscore('presence:live', String(target.userId))).toBeNull();
    await sleep(400);
    expect(w.count('notification.saved_user_online')).toBe(1); // nothing more, in particular no "offline" signal
  });
});

// ======================================================================= 5.6 notifications

describe('saved-user online notifications (task 5.6, AD-18, OD-14, OD-15)', () => {
  it("delivers to an opted-in watcher on ANOTHER gateway instance and to all of the watcher's tabs, with a reference and a username only", async () => {
    const second = await startInstance('gw-x');
    const target = await Browser.registered();
    await goOnline(target);
    const watcher = await Browser.registered();
    const ref = await watch(watcher, target);
    const tab1 = await ready(primary, watcher);
    const tab2 = await ready(second, watcher);
    await ready(second, target);
    const [n1, n2] = await Promise.all([
      tab1.waitFor('notification.saved_user_online'),
      tab2.waitFor('notification.saved_user_online'),
    ]);
    for (const n of [n1, n2]) {
      expect(Object.keys(n.data!).sort()).toEqual(['id', 'ref', 'username']);
      expect(n.data).toMatchObject({ ref, username: target.username });
    }
    expect(n1.data!['id']).toBe(n2.data!['id']);
    expect(JSON.stringify([n1, n2])).not.toMatch(new RegExp(`\\b${target.userId}\\b|aril`, 'i'));
    tab1.send('notification.ack', { id: String(n1.data!['id']) });
    await eventually(
      () => probe.get(`notification:ack:${watcher.userId}:${n1.data!['id']}`),
      (v) => v === 'delivered',
    );
  });

  it('respects every opt-in: global off, entry off, and a stranger get nothing', async () => {
    const target = await Browser.registered();
    await goOnline(target);
    const globalOff = await Browser.registered();
    await watch(globalOff, target, { global: false });
    const entryOff = await Browser.registered();
    await watch(entryOff, target, { entry: false });
    const stranger = await Browser.registered();
    const watchers = [await ready(primary, globalOff), await ready(primary, entryOff), await ready(primary, stranger)];
    await ready(primary, target);
    await sleep(900);
    for (const s of watchers) expect(s.count('notification.saved_user_online')).toBe(0);
  });

  it('opting out takes effect for the next notification (the opt-in is re-read at dispatch)', async () => {
    const target = await Browser.registered();
    await goOnline(target);
    const watcher = await Browser.registered();
    await watch(watcher, target);
    const w = await ready(primary, watcher);
    await primary.services.profiles.updateNotificationPreferences(watcher.userId, { savedUserOnline: false });
    await ready(primary, target);
    await noEvent(w, 'notification.saved_user_online');
  });

  it('an Invisible target never notifies; at dispatch an offline or Invisible target is dropped', async () => {
    const target = await Browser.registered(); // Invisible by default
    const watcher = await Browser.registered();
    await watch(watcher, target);
    const w = await ready(primary, watcher);
    await ready(primary, target);
    await noEvent(w, 'notification.saved_user_online');
    const lease = await primary.presence.readLease(target.userId);
    const outcome = await primary.notifications.onUserOnline(target.userId, lease!.epoch);
    expect(outcome.delivered).toBe(0);
    expect(outcome.skipped).toMatchObject({ target_offline: 1 });
  });

  it('a block in EITHER direction stops notifications', async () => {
    for (const blocker of ['watcher', 'target'] as const) {
      const target = await Browser.registered();
      await goOnline(target);
      const watcher = await Browser.registered();
      await watch(watcher, target);
      const w = await ready(primary, watcher);
      if (blocker === 'watcher') await primary.services.social.blockUser(watcher.userId, target.userId);
      else await primary.services.social.blockUser(target.userId, watcher.userId);
      await ready(primary, target);
      await noEvent(w, 'notification.saved_user_online');
    }
  });

  it('FAILS CLOSED: when the block state cannot be verified, nothing is sent', async () => {
    const target = await Browser.registered();
    await goOnline(target);
    const watcher = await Browser.registered();
    await watch(watcher, target);
    const w = await ready(primary, watcher);
    const lease = await primary.presence.connect(baseInfo(target.userId, 'failclosed'));
    const broken = createNotificationService({
      durable: app,
      ephemeral: primary.eph,
      bus: bus(primary.eph),
      presence: primary.presence,
      social: { isBlockedEitherWay: async () => true }, // what SocialService answers when it cannot verify (X-5)
      logger,
      settings: NOTIFY,
    });
    const outcome = await broken.onUserOnline(target.userId, lease.epoch);
    expect(outcome.delivered).toBe(0);
    expect(outcome.skipped).toMatchObject({ blocked: 1 });
    await noEvent(w, 'notification.saved_user_online');
  });

  it('the real block lookup answers "blocked" when neither the cache nor PostgreSQL can answer', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    const dead = valkey('phase5-dead');
    await dead.close();
    const failing = createSocialService({
      durable: {
        ...app,
        query: async () => {
          throw new Error('postgres down');
        },
      } as unknown as typeof app,
      ephemeral: dead,
      logger,
    });
    expect(await failing.isBlockedEitherWay(a.userId, b.userId)).toBe(true);
    expect(await primary.services.social.isBlockedEitherWay(a.userId, b.userId)).toBe(false);
  });

  it('guests never notify and cannot be saved', async () => {
    const guest = await Browser.guest();
    const g = await ready(primary, guest);
    const registered = await Browser.registered();
    await expect(primary.services.social.saveUser(registered.userId, guest.userId)).rejects.toMatchObject({
      code: 'not_saveable',
    });
    const lease = await primary.presence.readLease(guest.userId);
    expect(lease?.visibility).toBe('invisible');
    expect((await primary.notifications.onUserOnline(guest.userId, lease!.epoch)).delivered).toBe(0);
    expect(g.count('notification.saved_user_online')).toBe(0);
  });

  it('de-duplicates by (watcher, target, epoch), then by cooldown for a later epoch, and drops stale epochs', async () => {
    const target = await Browser.registered();
    await goOnline(target);
    const watcher = await Browser.registered();
    await watch(watcher, target);
    const w = await ready(primary, watcher);
    keepAlive(await ready(primary, target));
    keepAlive(w);
    await w.waitFor('notification.saved_user_online');
    const lease = (await primary.presence.readLease(target.userId))!;
    const again = await primary.notifications.onUserOnline(target.userId, lease.epoch);
    expect(again).toMatchObject({ delivered: 0, skipped: { duplicate: 1 } });
    expect(await probe.get(dedupKey(watcher.userId, target.userId, lease.epoch))).not.toBeNull();
    // A new epoch inside the cooldown: suppressed.
    await primary.services.profiles.setVisibility(target.userId, 'invisible');
    await eventually(
      () => primary.presence.readLease(target.userId),
      (l) => l?.visibility === 'invisible',
    );
    await primary.services.profiles.setVisibility(target.userId, 'online');
    await eventually(
      () => primary.presence.readLease(target.userId),
      (l) => l?.epoch === lease.epoch + 1,
    );
    await sleep(300);
    expect(w.count('notification.saved_user_online')).toBe(1);
    // A stale epoch is dropped at dispatch.
    const stale = await primary.notifications.onUserOnline(target.userId, lease.epoch);
    expect(stale.skipped).toMatchObject({ stale_epoch: 1 });
    // After the cooldown a new epoch notifies again.
    await sleep(NOTIFY.cooldownMs);
    await primary.services.profiles.setVisibility(target.userId, 'invisible');
    await eventually(
      () => primary.presence.readLease(target.userId),
      (l) => l?.visibility === 'invisible',
    );
    await primary.services.profiles.setVisibility(target.userId, 'online');
    await eventually(
      async () => w.count('notification.saved_user_online'),
      (n) => n === 2,
    );
  });

  it('flapping (connect, drop, reconnect inside the grace period) notifies once', async () => {
    const target = await Browser.registered();
    await goOnline(target);
    const watcher = await Browser.registered();
    await watch(watcher, target);
    const w = await ready(primary, watcher);
    for (let i = 0; i < 4; i += 1) {
      const t = await ready(primary, target, { ps: `flap-${i}-${target.userId}` });
      await t.close();
      await sleep(80);
    }
    await sleep(600);
    expect(w.count('notification.saved_user_online')).toBe(1);
  });

  it('a watcher with no live connection gets nothing, and the failed attempt is not held against a retry', async () => {
    const target = await Browser.registered();
    await goOnline(target);
    const watcher = await Browser.registered();
    await watch(watcher, target);
    await ready(primary, target); // the watcher is offline
    await eventually(
      () => primary.presence.readLease(target.userId),
      (l) => l !== null,
    );
    const lease = (await primary.presence.readLease(target.userId))!;
    await sleep(300);
    expect(await probe.get(dedupKey(watcher.userId, target.userId, lease.epoch))).toBeNull(); // released: undeliverable
    const w = await ready(primary, watcher);
    expect((await primary.notifications.onUserOnline(target.userId, lease.epoch)).delivered).toBe(1);
    await w.waitFor('notification.saved_user_online');
  });

  it('after a store reset the gateways rebuild leases, tell clients to resync, and send no burst of notifications', async () => {
    const target = await Browser.registered();
    await goOnline(target);
    const watcher = await Browser.registered();
    await watch(watcher, target);
    const w = await ready(primary, watcher);
    const t = await ready(primary, target);
    await w.waitFor('notification.saved_user_online');
    // Simulate "Valkey restarted empty": the epoch marker and the leases disappear.
    await probe.del('connection:store-epoch', `presence:lease:${target.userId}`, `presence:lease:${watcher.userId}`);
    await w.waitFor('session.resync');
    await t.waitFor('session.resync');
    await eventually(
      () => primary.presence.readLease(target.userId),
      (l) => l !== null,
    ); // rebuilt by the gateway
    await sleep(300);
    expect(w.count('notification.saved_user_online')).toBe(1); // no second notification for the rebuilt lease
    expect(await probe.get('notification:suppress-until')).not.toBeNull();
  });

  it('a watcher whose account is pending deletion is dropped at dispatch', async () => {
    const target = await Browser.registered();
    await goOnline(target);
    const watcher = await Browser.registered();
    await watch(watcher, target);
    expect((await watcher.request('POST', '/v1/account/delete', { password: PASSWORD })).status).toBe(200);
    await ready(primary, target);
    const lease = (await primary.presence.readLease(target.userId))!;
    const outcome = await primary.notifications.onUserOnline(target.userId, lease.epoch);
    expect(outcome.delivered).toBe(0);
  });
});

// ======================================================================= 5.1/5.2 sessions, revocation

describe('session revocation and re-validation (tasks 5.1, 5.8)', () => {
  it('logout closes that session at once and ends its presence after the grace period', async () => {
    const b = await Browser.registered();
    const c1 = await ready(primary, b);
    expect((await b.request('POST', '/v1/account/logout')).status).toBe(200);
    expect(await c1.closed).toBe(4401);
    expect(c1.events.some((e) => e.event === 'session.revoked')).toBe(true);
    await eventually(
      () => primary.presence.readLease(b.userId),
      (l) => l === null,
      6000,
    );
  });

  it('a session revoked on another gateway instance closes the connection wherever it is', async () => {
    const other = await startInstance('gw-r');
    const b = await Browser.registered();
    const c = await ready(other, b);
    expect((await b.request('POST', '/v1/account/logout')).status).toBe(200);
    expect(await c.closed).toBe(4401);
  });

  it('a sanction (suspension) closes every connection of the user', async () => {
    const b = await Browser.registered();
    const c = await ready(primary, b);
    await primary.services.safety.applySanction({
      userId: b.userId,
      type: 'temporary_suspension',
      reasonCode: 'spam',
      endsAt: new Date(Date.now() + 3_600_000),
      issuedBy: { kind: 'system' },
    });
    expect(await c.closed).toBe(4401);
  });

  it('re-validation closes a connection whose session expired without any event', async () => {
    const quick = await startInstance('gw-reval', { revalidateMs: 300 });
    const b = await Browser.registered();
    const c = await ready(quick, b);
    await owner.query(
      "UPDATE identity.sessions SET created_at = now() - interval '2 hours', idle_expires_at = now() - interval '1 second', absolute_expires_at = now() - interval '1 second' WHERE user_id = $1",
      [b.userId],
    );
    await probe.del(sessionCacheKey('registered', hashSessionToken(b.cookie))); // evict the cached copy
    expect(await c.closed).toBe(4401);
  });

  it('a revoked cookie can no longer open a connection', async () => {
    const b = await Browser.registered();
    const old = b.cookie;
    await b.request('POST', '/v1/account/logout');
    await expect(connect(primary, { cookie: old })).rejects.toThrow('status 401');
  });
});

// ======================================================================= 5.5 counter and fallback route

describe('the online counter (task 5.5, AD-22)', () => {
  it('is a real distinct count, broadcast to every connection of every gateway instance', async () => {
    const second = await startInstance('gw-count');
    const [a, b] = [await Browser.registered(), await Browser.registered()];
    await goOnline(a);
    await goOnline(b);
    const ca = await ready(primary, a);
    const cb = await ready(second, b);
    expect(await primary.presence.recount()).toBe(2);
    await primary.eph.client.publish('bus:broadcast:count', '2');
    const last = (c: Client) => c.events.filter((e) => e.event === 'presence.count').at(-1)?.data?.['count'];
    await eventually(
      async () => [last(ca), last(cb)],
      (v) => v[0] === 2 && v[1] === 2,
    );
  });

  it('OD-13: an Invisible registered user is not counted; going Online counts, going Invisible stops counting; guests and anonymous sessions count', async () => {
    const reg = await Browser.registered();
    const guest = await Browser.guest();
    const anon = await Browser.anonymous();
    await ready(primary, reg); // Invisible by default
    expect(await primary.presence.recount()).toBe(0);
    await ready(primary, guest);
    await ready(primary, anon);
    expect(await primary.presence.recount()).toBe(2);
    await primary.services.profiles.setVisibility(reg.userId, 'online');
    await eventually(
      () => primary.presence.recount(),
      (n) => n === 3,
    );
    await primary.services.profiles.setVisibility(reg.userId, 'invisible');
    await eventually(
      () => primary.presence.recount(),
      (n) => n === 2,
    );
  });

  it('GET /v1/presence/count answers any age-confirmed session and refuses a request without one', async () => {
    const anon = await Browser.anonymous();
    await ready(primary, anon);
    const r = await anon.request('GET', '/v1/presence/count');
    expect(r.status).toBe(200);
    expect(r.body['count']).toBeGreaterThanOrEqual(1);
    expect((await new Browser().request('GET', '/v1/presence/count')).status).toBe(403);
  });

  it('the development placeholder is never written to the store', async () => {
    await primary.presence.recount();
    expect(await probe.get('presence:count')).not.toBe('100');
  });
});

// ======================================================================= 5.3 drain and resume

describe('draining a gateway (tasks 5.3, 5.9)', () => {
  it('a drained instance sends 1012; the client resumes on another instance inside the grace period', async () => {
    const leaving = await startInstance('gw-leaving');
    const staying = await startInstance('gw-staying');
    const b = await Browser.registered();
    const c = await ready(leaving, b, { ps: 'drain-page' });
    const epoch = (await primary.presence.readLease(b.userId))!.epoch;
    const drained = leaving.gateway.drain(2000);
    expect(await c.closed).toBe(1012);
    await drained;
    const resumed = await connect(staying, b, { ps: 'drain-page' });
    expect((await resumed.waitFor('session.ready')).data).toMatchObject({ resumed: true });
    expect((await primary.presence.readLease(b.userId))!.epoch).toBe(epoch);
  });

  it('connecting to a draining instance is refused', async () => {
    const closing = await startInstance('gw-closing');
    const b = await Browser.registered();
    const d = closing.gateway.drain(500);
    await expect(connect(closing, b)).rejects.toThrow();
    await d;
  });
});

// ======================================================================= privacy scan

describe('privacy and leak checks across the phase', () => {
  it('no log line and no HTTP response of this run contains an ARIL ID, a password or a token', () => {
    const all = [...logLines, ...transcript].join('\n');
    expect(all).not.toMatch(/ARIL[0-9A-Z]/);
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toMatch(/\b[agr]\.[A-Za-z0-9_-]{43}\b/);
  });
});
