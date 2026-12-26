/**
 * Phase 9, task 9.2 (data retention and lifecycle jobs) and the backend half of 9.3 (account deletion audit across all
 * modules, with an accelerated 30-day purge), against REAL PostgreSQL and Valkey and the real HTTP API.
 *
 * Retention of requests, reports, sanctions, audit, metrics and outbox events is covered where it was built
 * (phase8.test.ts "OD-20: retention", outbox.test.ts "retention"). This file covers what was missing: registered-session
 * retention at 30 days, guest expiry, the absence of reset and of permanent chat or call storage, and the deletion
 * reconciliation job, plus the cross-module deletion audit.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildHttpApi } from '../../src/http/app.js';
import { createFileLedger } from '../../src/infra/aril-ledger/file-ledger.js';
import { OutboxDispatcher } from '../../src/infra/outbox/outbox-dispatcher.js';
import {
  createArgon2Hasher,
  createKeyedHash,
  extendCeilingIfNeeded,
  type IdentityPolicy,
} from '../../src/modules/identity-access/index.js';
import { blockSetKey } from '../../src/modules/social-graph/index.js';
import { createLogger } from '../../src/observability/logger.js';
import { composeServices, type ComposedServices } from '../../src/roles/compose.js';
import { matchingOutboxHandlers } from '../../src/roles/realtime/matching-handlers.js';
import { reconcileLifecycle } from '../../src/roles/workers/lifecycle-reconciler.js';
import { appStore, bus, ownerStore, resetDatabase, valkey } from './helpers.js';

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct horse battery staple';
const DAY = 86_400;

const policy = (sessionRetentionS: number): IdentityPolicy => ({
  anonymousTtlS: 3600,
  guestTtlS: 3600,
  registeredIdleTtlS: 3600,
  registeredAbsoluteTtlS: 86_400,
  cacheTtlS: 300,
  touchIntervalS: 1,
  sessionRetentionS,
  throttle: {
    loginAccountFree: 20,
    loginSourceFree: 10_000,
    baseDelayS: 2,
    maxDelayS: 8,
    failureWindowS: 900,
    agePerSource10Min: 10_000,
    guestPerSourceHour: 10_000,
    registerPerSourceHour: 10_000,
  },
});

const logLines: string[] = [];
const logger = createLogger(
  { level: 'debug', role: 'workers', instanceId: 'test' },
  { write: (line: string) => void logLines.push(line) },
);
const db = appStore(10);
const owner = ownerStore();
const store = valkey('phase9-lifecycle');
const workerStore = valkey('phase9-lifecycle-worker');
const eventBus = bus(store);
const workerBus = bus(workerStore);
const responses: string[] = [];

let services: ComposedServices;
let retained: ComposedServices; // the same composition with the approved 30-day session retention
let workers: ComposedServices;
let api: Awaited<ReturnType<typeof buildHttpApi>>;
let dispatcher: OutboxDispatcher;
let dir: string;
const run = `${Date.now() % 1_000_000}`;
let nextName = 0;
let nextIp = 1;

const one = async <T extends Record<string, unknown>>(sql: string, values: unknown[] = []): Promise<T> =>
  (await owner.query<T>(sql, values)).rows[0] as T;
const count = async (sql: string, values: unknown[] = []): Promise<number> =>
  Number((await one<{ n: string }>(`SELECT count(*)::text AS n FROM (${sql}) q`, values)).n);
const statusOf = async (userId: number): Promise<string> =>
  (await one<{ account_status: string }>('SELECT account_status FROM identity.users WHERE user_id = $1', [userId]))
    .account_status;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

class User {
  readonly jar = new Map<string, string>();
  csrf: string | undefined;
  readonly ip = `10.9.${(nextIp >> 8) & 255}.${nextIp++ & 255}`;
  userId = 0;
  email = '';
  readonly serial = nextName++;
  username = `P9u${run}${this.serial}`.slice(0, 20);

  async request(method: Method, url: string, body?: unknown) {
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
    responses.push(res.body);
    const raw = res.headers['set-cookie'];
    for (const line of Array.isArray(raw) ? raw : raw ? [raw] : []) {
      const [pair = ''] = line.split(';');
      const eq = pair.indexOf('=');
      const value = pair.slice(eq + 1);
      if (value === '' || /Expires=Thu, 01 Jan 1970/i.test(line)) this.jar.delete(pair.slice(0, eq));
      else this.jar.set(pair.slice(0, eq), value);
    }
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(res.body) as Record<string, unknown>;
    } catch {
      /* empty body */
    }
    if (typeof parsed['csrfToken'] === 'string') this.csrf = parsed['csrfToken'];
    return { status: res.statusCode, body: parsed };
  }
  private static async adult(): Promise<User> {
    const u = new User();
    expect((await u.request('POST', '/v1/session/age', { adult: true })).status).toBe(200);
    return u;
  }
  static async guest(): Promise<User> {
    const u = await User.adult();
    expect((await u.request('POST', '/v1/session/guest', { username: u.username })).status).toBe(200);
    u.userId = Number(
      (
        await one<{ user_id: string }>('SELECT user_id::text FROM identity.guest_sessions WHERE username = $1', [
          u.username,
        ])
      ).user_id,
    );
    return u;
  }
  static async registered(): Promise<User> {
    const u = await User.adult();
    u.email = `p9.${run}.${u.serial}@example.com`;
    const r = await u.request('POST', '/v1/account/register', {
      username: u.username,
      email: u.email,
      password: PASSWORD,
      confirmPassword: PASSWORD,
    });
    expect(r.status).toBe(200);
    u.userId = Number(
      (
        await one<{ user_id: string }>('SELECT user_id::text FROM identity.credentials WHERE email_normalized = $1', [
          u.email,
        ])
      ).user_id,
    );
    return u;
  }
  login() {
    return this.request('POST', '/v1/account/login', { email: this.email, password: PASSWORD });
  }
  refTo(target: User): Promise<string> {
    return services.references.issue({
      scope: 'recent-entry',
      viewer: `user:${this.userId}`,
      target: String(target.userId),
      ttlMs: 60_000,
    });
  }
  async report(target: User, description?: string) {
    return this.request('POST', '/v1/reports', {
      ref: await this.refTo(target),
      category: 'spam_advertising',
      ...(description === undefined ? {} : { description }),
    });
  }
  async remove(): Promise<void> {
    expect((await this.request('POST', '/v1/account/delete', { password: PASSWORD })).status).toBe(200);
  }
}

/** Runs the outbox consumers until nothing is left to claim (the worker's loop, driven by hand so the test controls when). */
async function drain(): Promise<void> {
  for (let i = 0; i < 20; i += 1) if ((await dispatcher.runOnce()) === 0) return;
}
const online = (userId: number, connectionId = `c${userId}`) =>
  services.presence.connect({
    subject: { kind: 'user', userId },
    connectionId,
    gatewayInstance: 'test',
    sessionKind: 'registered',
    pageSessionId: 'p',
    visibility: 'online',
  });
const makeDue = (userId: number) =>
  owner.query(
    `UPDATE identity.users SET deletion_requested_at = now() - interval '30 days', purge_after = now() WHERE user_id = $1`,
    [userId],
  );
const searches = (userId: number) => count('SELECT 1 FROM matching.match_searches WHERE user_id = $1', [userId]);
const pendingRequests = (userId: number) =>
  count(
    "SELECT 1 FROM social.connection_requests WHERE status = 'pending' AND (requester_user_id = $1 OR recipient_user_id = $1)",
    [userId],
  );

beforeAll(async () => {
  await resetDatabase();
  dir = await mkdtemp(join(tmpdir(), 'jingle-phase9-'));
  await extendCeilingIfNeeded(db, createFileLedger(join(dir, 'ledger')));
  const hasher = createArgon2Hasher({ memoryKiB: 1024, timeCost: 1, parallelism: 1, maxConcurrency: 4 });
  const compose = (ephemeral: typeof store, b: typeof eventBus, retention = 0) =>
    composeServices({
      durable: db,
      ephemeral,
      bus: b,
      policy: policy(retention),
      hasher,
      keyedHash: createKeyedHash('integration-keyed-hash-secret'),
      logger,
    });
  services = compose(store, eventBus);
  retained = compose(store, eventBus, 30 * DAY);
  workers = compose(workerStore, workerBus);
  api = await buildHttpApi({
    config: { PUBLIC_ORIGINS: [ORIGIN], CLIENT_IP_XFF_POSITION: 0 },
    logger,
    readiness: { report: async () => ({ role: 'http-api', status: 'ready', checks: [] }) },
    identity: {
      service: services.identity,
      durable: db,
      cookieSecure: false,
      under18CookieTtlS: 86_400,
      account: {
        profiles: services.profiles,
        social: services.social,
        references: services.references,
        lifecycleHooks: services.lifecycleHooks,
        requests: services.requests,
        calls: services.orchestrator,
      },
      safety: {
        moderation: services.moderation,
        safety: services.safety,
        references: services.references,
        calls: services.orchestrator,
        announcement: () => null,
      },
    },
  });
  // The dispatcher is NOT started: tests run it by hand (runOnce) so that "an event that was never consumed" is real.
  dispatcher = new OutboxDispatcher(
    {
      instanceId: 'phase9-worker',
      batchSize: 100,
      leaseMs: 30_000,
      pollIntervalMs: 50,
      backoffBaseMs: 20,
      backoffCapMs: 100,
      maxAttempts: 5,
    },
    { store: db, bus: workerBus, logger },
    [
      ...workers.social.outboxHandlers(),
      ...matchingOutboxHandlers({
        durable: db,
        orchestrator: workers.orchestrator,
        matchmaking: workers.matchmaking,
        requests: workers.requests,
      }),
    ],
  );
}, 120_000);

afterAll(async () => {
  await api.close();
  await eventBus.close();
  await workerBus.close();
  await db.close();
  await owner.close();
  await store.close();
  await workerStore.close();
  await rm(dir, { recursive: true, force: true });
});

// ======================================================================= retention: classes not covered elsewhere

describe('9.2 retention: registered sessions, absent storage', () => {
  it('keeps ended registered sessions for 30 days and deletes them afterwards; a live session is never deleted', async () => {
    const u = await User.registered();
    for (let i = 0; i < 3; i += 1) expect((await u.login()).status).toBe(200);
    const sessions = (
      await owner.query<{ session_id: string }>(
        'SELECT session_id::text FROM identity.sessions WHERE user_id = $1 ORDER BY created_at',
        [u.userId],
      )
    ).rows.map((r) => r.session_id);
    expect(sessions.length).toBeGreaterThanOrEqual(4);
    const [revokedRecent, revokedOld, expiredOld, ...live] = sessions as [string, string, string, ...string[]];
    const ago = (days: number) => `now() - interval '${days} days'`;
    // The rows are aged the way time would have aged them: every timestamp moves back, so the table's own checks hold.
    await owner.query(
      `UPDATE identity.sessions SET created_at = ${ago(60)}, last_used_at = ${ago(60)}, revoked_at = ${ago(29)} WHERE session_id = $1`,
      [revokedRecent],
    );
    await owner.query(
      `UPDATE identity.sessions SET created_at = ${ago(60)}, last_used_at = ${ago(60)}, revoked_at = ${ago(31)} WHERE session_id = $1`,
      [revokedOld],
    );
    await owner.query(
      `UPDATE identity.sessions SET created_at = ${ago(60)}, last_used_at = ${ago(60)},
              idle_expires_at = ${ago(31)}, absolute_expires_at = ${ago(31)} WHERE session_id = $1`,
      [expiredOld],
    );
    const before = await count('SELECT 1 FROM identity.sessions WHERE user_id = $1', [u.userId]);

    expect(await retained.identity.sweepSessions()).toBe(2); // exactly the two ended more than 30 days ago
    const left = (
      await owner.query<{ session_id: string }>('SELECT session_id::text FROM identity.sessions WHERE user_id = $1', [
        u.userId,
      ])
    ).rows.map((r) => r.session_id);
    expect(left).toContain(revokedRecent);
    expect(left).not.toContain(revokedOld);
    expect(left).not.toContain(expiredOld);
    for (const id of live) expect(left).toContain(id);
    expect(left.length).toBe(before - 2);
    expect(await retained.identity.sweepSessions()).toBe(0); // idempotent
    expect(logLines.join('\n')).not.toContain(u.email);
  });

  it('has no password-reset storage and no permanent chat, call, signaling, media or quality storage', async () => {
    const columns = (
      await owner.query<{ table_schema: string; table_name: string; column_name: string }>(
        `SELECT table_schema, table_name, column_name FROM information_schema.columns
          WHERE table_schema IN ('identity','profiles','social','matching','moderation','administration','platform')`,
      )
    ).rows;
    const names = new Set(columns.map((c) => `${c.table_schema}.${c.table_name}`));
    const hits = (re: RegExp) =>
      [...names]
        .filter((n) => re.test(n))
        .concat(columns.filter((c) => re.test(c.column_name)).map((c) => `${c.table_name}.${c.column_name}`));
    expect(hits(/reset|recovery_token/i)).toEqual([]);
    expect(
      hits(
        /chat|message|transcript|recording|media|sdp|ice_candidate|signal|call_history|call_quality|rtt|packet_loss|bitrate/i,
      ),
    ).toEqual([]);
    // Valkey: no reset or history keys either.
    const stray: string[] = [];
    let cursor = '0';
    do {
      const [next, keys] = (await store.client.scan(cursor, 'MATCH', '*', 'COUNT', 500)) as [string, string[]];
      cursor = next;
      stray.push(...keys.filter((k) => /reset|history|transcript|recording/i.test(k)));
    } while (cursor !== '0');
    expect(stray).toEqual([]);
  });
});

// ======================================================================= guests

describe('9.2 guest lifecycle', () => {
  it('an expired guest becomes a tombstone: session, blocks, search and presence are gone, and its ARIL ID is never reused', async () => {
    const g = await User.guest();
    const a = await User.registered();
    await online(a.userId);
    await services.social.blockUser(a.userId, g.userId); // a registered user can block a guest identity
    expect(await count('SELECT 1 FROM social.blocked_users WHERE blocked_user_id = $1', [g.userId])).toBe(1);
    const aril = (await one<{ aril_id: string }>('SELECT aril_id FROM identity.users WHERE user_id = $1', [g.userId]))
      .aril_id;
    await owner.query(
      `UPDATE identity.guest_sessions SET created_at = now() - interval '2 hours', last_used_at = now() - interval '2 hours',
              expires_at = now() - interval '1 minute' WHERE user_id = $1`,
      [g.userId],
    );

    expect((await services.identity.sweepGuests()).retired).toBeGreaterThanOrEqual(1);
    expect(await statusOf(g.userId)).toBe('expired');
    expect(await count('SELECT 1 FROM identity.guest_sessions WHERE user_id = $1', [g.userId])).toBe(0);
    expect(await count('SELECT 1 FROM social.blocked_users WHERE blocked_user_id = $1', [g.userId])).toBe(0);
    const tomb = await one<{ aril_id: string; retired_at: Date | null }>(
      'SELECT aril_id, retired_at FROM identity.users WHERE user_id = $1',
      [g.userId],
    );
    expect(tomb.aril_id).toBe(aril);
    expect(tomb.retired_at).not.toBeNull();
    // the cookie of the expired guest resolves to nothing, and matchmaking refuses the identity
    expect((await g.request('GET', '/v1/session')).body['kind'] ?? null).not.toBe('guest');
    await expect(services.matchmaking.join(g.userId, {})).rejects.toMatchObject({ code: 'inactive' });
    // a new guest never receives the retired number
    const next = await User.guest();
    expect(next.userId).toBeGreaterThan(g.userId);
    expect(
      (await one<{ aril_id: string }>('SELECT aril_id FROM identity.users WHERE user_id = $1', [next.userId])).aril_id,
    ).not.toBe(aril);
    // the tombstone cannot be deleted or revived by the application role
    await expect(db.query('DELETE FROM identity.users WHERE user_id = $1', [g.userId])).rejects.toThrow();
    await expect(
      db.query("UPDATE identity.users SET account_status = 'active' WHERE user_id = $1", [g.userId]),
    ).rejects.toThrow();
  });

  it('the anonymous session lives only in Valkey and expires by its TTL', async () => {
    const anonKeys = async (): Promise<string[]> => {
      const found: string[] = [];
      let cursor = '0';
      do {
        const [next, keys] = (await store.client.scan(cursor, 'MATCH', 'session:anon:*', 'COUNT', 500)) as [
          string,
          string[],
        ];
        cursor = next;
        found.push(...keys);
      } while (cursor !== '0');
      return found;
    };
    const before = new Set(await anonKeys());
    const anon = new User();
    expect((await anon.request('POST', '/v1/session/age', { adult: true })).status).toBe(200);
    const created = (await anonKeys()).filter((k) => !before.has(k)); // other test files share this Valkey: look only at ours
    expect(created.length).toBe(1);
    const ttl = await store.pttl(created[0] ?? '');
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(3600 * 1000); // the policy's anonymous TTL in this composition
    expect(await count("SELECT 1 FROM identity.sessions WHERE identity_kind = 'anonymous'")).toBe(0);
  });
});

// ======================================================================= the reconciliation job

describe('9.2 deletion and lifecycle reconciliation', () => {
  /** A registered user who is online, searching, and has a pending request to a saved, online peer. */
  async function busy() {
    const x = await User.registered();
    const y = await User.registered();
    await online(x.userId);
    await online(y.userId);
    const saved = await services.social.saveUser(x.userId, y.userId);
    await services.social.saveUser(y.userId, x.userId);
    expect((await services.requests.send(x.userId, saved.ref)).status).toBe('sent');
    await services.matchmaking.join(x.userId, {});
    expect(await searches(x.userId)).toBe(1);
    expect(await pendingRequests(x.userId)).toBe(1);
    expect(await services.presence.readLease(x.userId)).not.toBeNull();
    return { x, y };
  }

  it('repairs what a deletion event that was never consumed left behind, once, and changes nothing the second time', async () => {
    const { x, y } = await busy();
    await x.remove(); // the outbox event exists but no consumer has run
    expect(await statusOf(x.userId)).toBe('deletion_pending');
    expect(await searches(x.userId)).toBe(1); // the drift
    expect(await pendingRequests(x.userId)).toBe(1);
    expect(await services.presence.readLease(x.userId)).not.toBeNull();
    const row = await one('SELECT * FROM identity.users WHERE user_id = $1', [x.userId]);

    const first = await reconcileLifecycle(services, db);
    expect(first.failures).toBe(0);
    expect(first.items).toMatchObject({ presence: 1, searches: 1, requests: 1 });
    expect(await searches(x.userId)).toBe(0);
    expect(await pendingRequests(x.userId)).toBe(0);
    expect(await services.presence.readLease(x.userId)).toBeNull();
    expect(await statusOf(y.userId)).toBe('active');
    expect(await services.presence.readLease(y.userId)).not.toBeNull(); // the peer is untouched
    expect(await one('SELECT * FROM identity.users WHERE user_id = $1', [x.userId])).toEqual(row); // account row unchanged

    const second = await reconcileLifecycle(services, db);
    expect(second.failures).toBe(0);
    expect(Object.values(second.items ?? {}).reduce((a, b) => a + b, 0)).toBe(0); // idempotent
    // the late event is then processed: a duplicate effect, harmless
    await drain();
    await drain();
    expect(await searches(x.userId)).toBe(0);
    expect(await statusOf(x.userId)).toBe('deletion_pending');
  });

  it('leaves an account restored in the meantime alone, and never selects an active account', async () => {
    const { x } = await busy();
    await x.remove();
    expect((await x.login()).status).toBe(200);
    expect((await x.request('POST', '/v1/account/restore', { password: PASSWORD })).status).toBe(200);
    expect(await statusOf(x.userId)).toBe('active');
    await online(x.userId);
    await services.matchmaking.join(x.userId, {}).catch(() => undefined);
    const result = await reconcileLifecycle(services, db);
    expect(result.failures).toBe(0);
    expect(await statusOf(x.userId)).toBe('active');
    expect(await services.presence.readLease(x.userId)).not.toBeNull(); // not withdrawn
  });

  it('re-reads the status right before a repair: a candidate restored after the page was read is skipped', async () => {
    const calls: string[] = [];
    const fake = {
      presence: {
        readLease: async () => (calls.push('lease'), null),
        withdraw: async () => void calls.push('withdraw'),
      },
      matchmaking: { purgeUser: async () => (calls.push('search'), false) },
      orchestrator: { endCallOf: async () => (calls.push('call'), false), reconcileHints: async () => 0 },
      requests: { cancelAllOf: async () => (calls.push('requests'), 0) },
      social: { evictBlockCache: async () => void calls.push('cache') },
    } as unknown as Parameters<typeof reconcileLifecycle>[0];
    let queries = 0;
    const stub = {
      query: async () => {
        queries += 1;
        return queries === 1 ? { rows: [{ user_id: '7' }] } : { rows: [{ account_status: 'active' }] };
      },
    } as unknown as Parameters<typeof reconcileLifecycle>[1];
    const result = await reconcileLifecycle(fake, stub);
    expect(result.skippedActive).toBe(1);
    expect(calls).toEqual([]);
  });

  it('keeps a purged tombstone intact while it clears stale caches, and never resurrects the identity', async () => {
    const x = await User.registered();
    await x.remove();
    await makeDue(x.userId);
    expect(await services.identity.purgeDueAccounts(50, services.lifecycleHooks)).toContain(x.userId);
    const tomb = await one('SELECT * FROM identity.users WHERE user_id = $1', [x.userId]);
    await online(x.userId, 'stale-lease');
    await store.setWithTtl(blockSetKey(x.userId), '{"v":1,"s":[]}', 60_000);

    const result = await reconcileLifecycle(services, db);
    expect(result.items).toMatchObject({ presence: 1 });
    expect(await services.presence.readLease(x.userId)).toBeNull();
    expect(await store.get(blockSetKey(x.userId))).toBeNull();
    expect(await one('SELECT * FROM identity.users WHERE user_id = $1', [x.userId])).toEqual(tomb);
    expect(await statusOf(x.userId)).toBe('purged');
    // a purged identity cannot be restored, cannot search, and its e-mail address now registers a NEW identity
    expect((await x.login()).status).toBe(401);
    await expect(services.matchmaking.join(x.userId, {})).rejects.toMatchObject({ code: 'inactive' });
    await expect(
      db.query("UPDATE identity.users SET account_status = 'active' WHERE user_id = $1", [x.userId]),
    ).rejects.toThrow();
  });

  it('two instances running at once repair everything without conflict', async () => {
    const people = await Promise.all([busy(), busy(), busy()]);
    for (const { x } of people) await x.remove();
    const [a, b] = await Promise.all([reconcileLifecycle(services, db), reconcileLifecycle(workers, db)]);
    expect(a.failures + b.failures).toBe(0);
    for (const { x } of people) {
      expect(await searches(x.userId)).toBe(0);
      expect(await pendingRequests(x.userId)).toBe(0);
      expect(await services.presence.readLease(x.userId)).toBeNull();
      expect(await statusOf(x.userId)).toBe('deletion_pending');
    }
  });

  it('works in bounded batches and resumes where the last run stopped', async () => {
    const people = await Promise.all([busy(), busy(), busy(), busy(), busy()]);
    for (const { x } of people) await x.remove();
    let cursor = 0;
    const seen: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const r = await reconcileLifecycle(services, db, { batch: 2, maxBatches: 1, after: cursor });
      seen.push(r.examined);
      expect(r.examined).toBeLessThanOrEqual(2);
      if (r.nextCursor === 0) break;
      expect(r.backlog).toBeGreaterThan(0);
      cursor = r.nextCursor;
    }
    expect(seen.length).toBeGreaterThan(1);
    for (const { x } of people) expect(await searches(x.userId)).toBe(0);
  });

  it('fails closed: if PostgreSQL cannot answer, nothing is repaired; one account failing does not stop the rest', async () => {
    const touched: string[] = [];
    const fake = (fail: boolean) =>
      ({
        presence: {
          readLease: async (id: number) => {
            if (fail && id === 2) throw new Error('valkey down');
            touched.push(`lease${id}`);
            return null;
          },
          withdraw: async () => undefined,
        },
        matchmaking: { purgeUser: async () => false },
        orchestrator: { endCallOf: async () => false, reconcileHints: async () => 0 },
        requests: { cancelAllOf: async () => 0 },
        social: { evictBlockCache: async () => undefined },
      }) as unknown as Parameters<typeof reconcileLifecycle>[0];
    const broken = { query: async () => Promise.reject(new Error('postgres down')) } as unknown as Parameters<
      typeof reconcileLifecycle
    >[1];
    await expect(reconcileLifecycle(fake(false), broken)).rejects.toThrow('postgres down');
    expect(touched).toEqual([]);

    const answers = [{ rows: [{ user_id: '1' }, { user_id: '2' }, { user_id: '3' }] }];
    const partial = {
      query: async (sql: string) =>
        sql.includes('ORDER BY user_id') ? answers[0] : { rows: [{ account_status: 'deletion_pending' }] },
    } as unknown as Parameters<typeof reconcileLifecycle>[1];
    const result = await reconcileLifecycle(fake(true), partial, { batch: 10 });
    expect(result.failures).toBe(1);
    expect(touched).toEqual(['lease1', 'lease3']);
  });

  it('logs and counts nothing that identifies a person', async () => {
    const text = logLines.join('\n');
    expect(text).not.toMatch(/ARIL\d{8}/);
    expect(text).not.toMatch(/@example\.com/);
    expect(text).not.toContain(PASSWORD);
  });
});

// ======================================================================= the deletion audit across all modules

describe('9.3 account deletion audit across all modules, with an accelerated 30-day purge', () => {
  it('every module removes or hides the user, restoration works, and the purge deletes personal data and keeps the tombstone', async () => {
    const x = await User.registered();
    const y = await User.registered();
    const z = await User.registered();
    const bystander = await User.registered();

    // --- synthetic data in every module
    expect(
      (
        await x.request('PATCH', '/v1/profile', {
          keywords: ['audit one', 'audit two'],
          matchmaking: { genderPreference: 'male', languages: ['en'], geography: { mode: 'all' } },
        })
      ).status,
    ).toBe(200);
    await online(x.userId);
    await online(y.userId);
    const savedY = await services.social.saveUser(x.userId, y.userId);
    await services.social.saveUser(y.userId, x.userId);
    await services.social.saveUser(z.userId, x.userId);
    expect((await x.request('POST', '/v1/blocked', { ref: await x.refTo(z) })).status).toBeLessThan(300);
    expect((await y.request('POST', '/v1/blocked', { ref: await y.refTo(x) })).status).toBeLessThan(300);
    expect((await bystander.request('POST', '/v1/blocked', { ref: await bystander.refTo(z) })).status).toBeLessThan(
      300,
    );
    expect((await x.report(y, 'rude to me')).status).toBe(202); // filed BY x
    expect((await z.report(x)).status).toBe(202); // filed ABOUT x
    await services.safety.applySanction({
      userId: x.userId,
      type: 'warning',
      reasonCode: 'audit_fixture',
      issuedBy: { kind: 'system' },
    });
    // y is blocked by x? No: y blocked x, so the saved pair is suspended; unblock so the request can be sent
    expect((await y.request('GET', '/v1/blocked')).status).toBe(200);
    await owner.query('DELETE FROM social.blocked_users WHERE blocker_user_id = $1 AND blocked_user_id = $2', [
      y.userId,
      x.userId,
    ]);
    expect((await services.requests.send(x.userId, savedY.ref)).status).toBe('sent');
    await services.matchmaking.join(x.userId, {});
    const arilBefore = (
      await one<{ aril_id: string }>('SELECT aril_id FROM identity.users WHERE user_id = $1', [x.userId])
    ).aril_id;
    const tableCounts = async () => ({
      sessions: await count('SELECT 1 FROM identity.sessions WHERE user_id = $1 AND revoked_at IS NULL', [x.userId]),
      credentials: await count('SELECT 1 FROM identity.credentials WHERE user_id = $1', [x.userId]),
      profile: await count('SELECT 1 FROM profiles.user_profiles WHERE user_id = $1', [x.userId]),
      keywords: await count('SELECT 1 FROM profiles.user_keywords WHERE user_id = $1', [x.userId]),
      prefs: await count('SELECT 1 FROM profiles.matchmaking_preferences WHERE user_id = $1', [x.userId]),
      saved: await count('SELECT 1 FROM social.saved_users WHERE owner_user_id = $1 OR saved_user_id = $1', [x.userId]),
      blocks: await count('SELECT 1 FROM social.blocked_users WHERE blocker_user_id = $1 OR blocked_user_id = $1', [
        x.userId,
      ]),
      requests: await count(
        'SELECT 1 FROM social.connection_requests WHERE requester_user_id = $1 OR recipient_user_id = $1',
        [x.userId],
      ),
      searches: await searches(x.userId),
    });
    const populated = await tableCounts();
    expect(populated.sessions).toBeGreaterThan(0);
    for (const k of ['credentials', 'profile', 'keywords', 'prefs', 'saved', 'blocks', 'requests', 'searches'] as const)
      expect(populated[k], k).toBeGreaterThan(0);

    // --- 1. deletion request: account hidden, sessions revoked, live state removed by the event consumers
    await x.remove();
    expect(await statusOf(x.userId)).toBe('deletion_pending');
    expect((await tableCounts()).sessions).toBe(0);
    expect((await x.request('GET', '/v1/profile')).status).toBe(403);
    expect(JSON.stringify((await y.request('GET', '/v1/saved')).body)).not.toContain(x.username); // hidden from saved lists
    await drain();
    expect(await searches(x.userId)).toBe(0);
    expect(await pendingRequests(x.userId)).toBe(0);
    // Presence withdrawal belongs to the gateway's own consumer, which this harness does not run: the reconciliation is what
    // removes the lease, which is exactly the drift it exists to repair.
    expect((await reconcileLifecycle(services, db)).failures).toBe(0);
    expect(await services.presence.readLease(x.userId)).toBeNull();
    // a delayed or duplicate delivery changes nothing
    await drain();
    expect(await statusOf(x.userId)).toBe('deletion_pending');
    await expect(services.matchmaking.join(x.userId, {})).rejects.toMatchObject({ code: 'inactive' });

    // --- 2. restoration inside the window (the current password only)
    expect((await x.login()).status).toBe(200);
    expect((await x.request('POST', '/v1/account/restore', { password: PASSWORD })).status).toBe(200);
    expect(await statusOf(x.userId)).toBe('active');
    expect((await x.request('GET', '/v1/profile')).status).toBe(200);
    expect(JSON.stringify((await y.request('GET', '/v1/saved')).body)).toContain(x.username); // visible again
    await drain();
    expect(await statusOf(x.userId)).toBe('active'); // the restored account is not removed by a late event

    // --- 3. delete again; the clock moves 30 days (accelerated: the stored deadline is moved, nobody waits)
    await x.remove();
    expect(await services.identity.purgeDueAccounts(50, services.lifecycleHooks)).not.toContain(x.userId); // not due yet
    await makeDue(x.userId);
    expect(await services.identity.purgeDueAccounts(50, services.lifecycleHooks)).toContain(x.userId);

    // --- 4. the purge: personal data gone, tombstone kept, OD-19 for blocks and reports, OD-20 for sanctions
    const after = await tableCounts();
    for (const k of [
      'credentials',
      'profile',
      'keywords',
      'prefs',
      'saved',
      'blocks',
      'requests',
      'searches',
      'sessions',
    ] as const)
      expect(after[k], k).toBe(0);
    const tomb = await one<{ aril_id: string; account_status: string; retired_at: Date | null }>(
      'SELECT aril_id, account_status, retired_at FROM identity.users WHERE user_id = $1',
      [x.userId],
    );
    expect(tomb).toMatchObject({ aril_id: arilBefore, account_status: 'purged' });
    expect(tomb.retired_at).not.toBeNull();
    expect(
      await count('SELECT 1 FROM social.blocked_users WHERE blocker_user_id = $1 AND blocked_user_id = $2', [
        bystander.userId,
        z.userId,
      ]),
    ).toBe(1);
    const by = await one<{
      reporter_user_id: string | null;
      reporter_anonymized_at: Date | null;
      description: string | null;
    }>(
      'SELECT reporter_user_id::text, reporter_anonymized_at, description FROM moderation.user_reports WHERE reported_user_id = $1 AND reporter_user_id IS NULL',
      [y.userId],
    );
    expect(by.reporter_anonymized_at).not.toBeNull();
    expect(by.description).toBe('rude to me');
    expect(await count('SELECT 1 FROM moderation.user_reports WHERE reported_user_id = $1', [x.userId])).toBe(1); // about x: kept
    expect(await count('SELECT 1 FROM moderation.user_sanctions WHERE user_id = $1', [x.userId])).toBe(1); // history: OD-20 schedule
    expect(
      await count("SELECT 1 FROM platform.outbox_events WHERE event_type = 'account.purged' AND aggregate_id = $1", [
        String(x.userId),
      ]),
    ).toBe(1);
    expect(await count('SELECT 1 FROM identity.users WHERE aril_id = $1', [arilBefore])).toBe(1); // exactly one row: the tombstone

    // --- 5. nothing comes back: no restoration, no search, no stale cache, no reuse of the number or the e-mail
    expect((await x.login()).status).toBe(401);
    await expect(services.matchmaking.join(x.userId, {})).rejects.toMatchObject({ code: 'inactive' });
    await online(x.userId, 'late-connection'); // a late presence write from a slow process
    await store.setWithTtl(blockSetKey(x.userId), '{"v":1,"s":[]}', 60_000);
    const repaired = await reconcileLifecycle(services, db);
    expect(repaired.failures).toBe(0);
    expect(await services.presence.readLease(x.userId)).toBeNull();
    expect(await store.get(blockSetKey(x.userId))).toBeNull();
    expect(await statusOf(x.userId)).toBe('purged');
    await drain(); // every late event: no effect on the tombstone
    expect(await statusOf(x.userId)).toBe('purged');
    const second = await services.identity.purgeDueAccounts(50, services.lifecycleHooks);
    expect(second).not.toContain(x.userId);
    expect(
      await count("SELECT 1 FROM platform.outbox_events WHERE event_type = 'account.purged' AND aggregate_id = $1", [
        String(x.userId),
      ]),
    ).toBe(1);
    const again = await User.registered(); // a new person registering later never receives x's number
    expect(again.userId).toBeGreaterThan(x.userId);
    expect(
      (await one<{ aril_id: string }>('SELECT aril_id FROM identity.users WHERE user_id = $1', [again.userId])).aril_id,
    ).not.toBe(arilBefore);

    // --- 6. nothing a client sees names the purged person or contains an ARIL identifier
    const seen = JSON.stringify(
      [
        await y.request('GET', '/v1/saved'),
        await y.request('GET', '/v1/blocked'),
        await z.request('GET', '/v1/saved'),
      ].map((r) => r.body),
    );
    expect(seen).not.toContain(x.username);
    expect(seen).not.toContain(x.email);
    expect(responses.join('\n')).not.toMatch(/ARIL\d{8}/);
    expect(logLines.join('\n')).not.toMatch(/ARIL\d{8}/);
    expect(logLines.join('\n')).not.toContain(x.email);
  });
});
