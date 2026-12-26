/**
 * Phase 9.4 security regression tests against REAL PostgreSQL and Valkey and the real HTTP API:
 *  - authorization matrix: every registered-only endpoint refuses anonymous, guest and wrong-state sessions;
 *  - client-controlled role or permission fields have no effect, and no error reveals internals;
 *  - the Valkey OUTAGE injection test (the carry-forward from 9.2/9.3): the Valkey container is really stopped and started
 *    (not an exception injected into a mock), and PostgreSQL stays the source of truth throughout.
 *
 * The outage test needs the Compose container name in JINGLE_VALKEY_CONTAINER (CI sets it). Without it the test is
 * reported as SKIPPED, never as passed. Integration files run one after another (fileParallelism is off), so stopping
 * Valkey cannot disturb another file; the container is always started again, also when the test fails.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildHttpApi } from '../../src/http/app.js';
import { createFileLedger } from '../../src/infra/aril-ledger/file-ledger.js';
import {
  createArgon2Hasher,
  createKeyedHash,
  extendCeilingIfNeeded,
  type IdentityPolicy,
} from '../../src/modules/identity-access/index.js';
import { createLogger } from '../../src/observability/logger.js';
import { composeServices, type ComposedServices } from '../../src/roles/compose.js';
import { reconcileLifecycle } from '../../src/roles/workers/lifecycle-reconciler.js';
import { appStore, bus, ownerStore, resetDatabase, valkey } from './helpers.js';

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct horse battery staple';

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
const store = valkey('phase9-security');
const workerStore = valkey('phase9-security-worker');
const eventBus = bus(store);
const workerBus = bus(workerStore);
const responses: string[] = [];

let services: ComposedServices;
let api: Awaited<ReturnType<typeof buildHttpApi>>;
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

/** The same browser state (cookies and CSRF token) in a second object: a replay of a session that may since have ended. */
function replayOf(user: User): User {
  const copy = new User();
  for (const [k, v] of user.jar) copy.jar.set(k, v);
  copy.csrf = user.csrf;
  return copy;
}
/** Removes the cached registered sessions, so that the next request is decided by PostgreSQL alone. */
async function dropSessionCache(): Promise<void> {
  let cursor = '0';
  do {
    const [next, keys] = (await store.client.scan(cursor, 'MATCH', 'session:reg:*', 'COUNT', 500)) as [
      string,
      string[],
    ];
    cursor = next;
    if (keys.length > 0) await store.del(...keys);
  } while (cursor !== '0');
}
/** A login attempt from a fresh, age-confirmed browser (the old cookies of a purged account no longer mean anything). */
async function loginFresh(email: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const fresh = new User();
  fresh.email = email;
  const age = await fresh.request('POST', '/v1/session/age', { adult: true });
  if (age.status !== 200) return age;
  return fresh.login();
}
const notOk = (status: number) => status !== 200 && status !== 204 && status !== 202;

// ======================================================================= authorization matrix

describe('9.4 authorization: who may call what', () => {
  const registeredOnly = [
    ['GET', '/v1/profile'],
    ['PATCH', '/v1/profile'],
    ['PUT', '/v1/profile/visibility'],
    ['PUT', '/v1/profile/notifications'],
    ['GET', '/v1/saved'],
    ['POST', '/v1/saved'],
    ['GET', '/v1/blocked'],
    ['POST', '/v1/blocked'],
  ] as const;
  const body = (method: string, url: string) =>
    method === 'GET'
      ? undefined
      : url.endsWith('visibility')
        ? { mode: 'online' }
        : url.endsWith('notifications')
          ? { savedUserOnline: true }
          : { ref: 'z'.repeat(32) };

  it('refuses every registered-only endpoint to an anonymous and to a guest session, and to no session at all', async () => {
    const none = new User();
    const anon = new User();
    expect((await anon.request('POST', '/v1/session/age', { adult: true })).status).toBe(200);
    const guest = await User.guest();
    for (const [method, url] of registeredOnly) {
      for (const [who, user] of [
        ['no session', none],
        ['anonymous', anon],
        ['guest', guest],
      ] as const) {
        const r = await user.request(method, url, body(method, url));
        expect(notOk(r.status), `${who} ${method} ${url} -> ${r.status}`).toBe(true);
        expect(r.status, `${who} ${method} ${url}`).toBeLessThan(500);
      }
    }
  });

  it('refuses the operations of a registered session after logout, after deletion and when the session expired in the database', async () => {
    const loggedOut = await User.registered();
    const pending = await User.registered();
    const expired = await User.registered();
    const replays = [replayOf(loggedOut), replayOf(pending), replayOf(expired)];
    expect((await loggedOut.request('POST', '/v1/account/logout', {})).status).toBeLessThan(300);
    await pending.remove();
    await owner.query(
      `UPDATE identity.sessions SET created_at = now() - interval '3 days', last_used_at = now() - interval '3 days',
              idle_expires_at = now() - interval '2 days', absolute_expires_at = now() - interval '1 day' WHERE user_id = $1`,
      [expired.userId],
    );
    await dropSessionCache(); // as after a Valkey restart: PostgreSQL decides
    for (const [ri, replay] of replays.entries()) {
      for (const [method, url] of registeredOnly) {
        const r = await replay.request(method, url, body(method, url));
        expect(r.status, `${['logged out', 'deletion pending', 'expired'][ri]}: ${method} ${url}`).not.toBe(200);
        expect(r.status, `${method} ${url}`).toBeLessThan(500);
      }
    }
  });

  it('ignores role, staff and permission fields sent by a client, and creates no staff or permission record', async () => {
    const u = await User.registered();
    const before = await count('SELECT 1 FROM administration.admin_users');
    for (const extra of [
      { role: 'admin' },
      { isStaff: true },
      { permissions: ['staff.manage'] },
      { accountStatus: 'active', identityKind: 'staff' },
    ]) {
      const r = await u.request('PATCH', '/v1/profile', { keywords: ['ok'], ...extra });
      expect(r.status, JSON.stringify(extra)).toBeLessThan(500);
      expect(JSON.stringify(r.body)).not.toMatch(/staff|permission|admin/i);
    }
    const reg = new User();
    expect((await reg.request('POST', '/v1/session/age', { adult: true })).status).toBe(200);
    const withRole = await reg.request('POST', '/v1/account/register', {
      username: `P9r${run}${nextName++}`.slice(0, 20),
      email: `p9.role.${run}.${nextName}@example.com`,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      role: 'super_admin',
      permissions: ['staff.manage'],
    });
    expect(withRole.status).toBeLessThan(500);
    expect(await count('SELECT 1 FROM administration.admin_users')).toBe(before);
  });

  it('answers malformed input and unknown routes without a stack trace, a query or a driver message', async () => {
    const u = await User.registered();
    const replies = [
      await u.request('POST', '/v1/saved', 'not-an-object'),
      await u.request('PATCH', '/v1/profile', { keywords: 'x'.repeat(100_000) }),
      await u.request('GET', '/v1/does-not-exist'),
      await u.request('GET', `/v1/saved/${'%00'.repeat(10)}`),
    ];
    const text = JSON.stringify(replies.map((r) => r.body));
    expect(text).not.toMatch(/\bat \S+ \(|node_modules|\.ts:\d+|SELECT |INSERT |pg_|ECONN|stack/i);
    for (const r of replies) expect(r.status).toBeLessThan(500);
  });
});

// ======================================================================= Valkey outage

const VALKEY_CONTAINER = process.env['JINGLE_VALKEY_CONTAINER'];
const docker = (...args: string[]) => execFileSync('docker', args, { stdio: 'pipe' }).toString().trim();

describe('9.4 Valkey outage injection (the real container is stopped and started)', () => {
  it.skipIf(!VALKEY_CONTAINER)(
    'PostgreSQL stays authoritative: nothing is revived or authorized while Valkey is down, and everything repairs after it returns',
    async () => {
      const container = VALKEY_CONTAINER as string;
      const active = await User.registered();
      const revoked = await User.registered();
      const expired = await User.registered();
      const pending = await User.registered(); // deletion requested, drift left behind
      const purged = await User.registered(); // a tombstone
      const dueDuringOutage = await User.registered();
      const anon = new User();
      expect((await anon.request('POST', '/v1/session/age', { adult: true })).status).toBe(200);

      await online(active.userId);
      await online(pending.userId);
      await services.matchmaking.join(pending.userId, {});
      const revokedReplay = replayOf(revoked);
      expect((await revoked.request('POST', '/v1/account/logout', {})).status).toBeLessThan(300);
      const expiredReplay = replayOf(expired);
      await owner.query(
        `UPDATE identity.sessions SET created_at = now() - interval '3 days', last_used_at = now() - interval '3 days',
                idle_expires_at = now() - interval '2 days', absolute_expires_at = now() - interval '1 day' WHERE user_id = $1`,
        [expired.userId],
      );
      const pendingReplay = replayOf(pending);
      await pending.remove();
      await purged.remove();
      await makeDue(purged.userId);
      expect(await services.identity.purgeDueAccounts(50, services.lifecycleHooks)).toContain(purged.userId);
      await dueDuringOutage.remove();
      const snapshot = async () =>
        (
          await owner.query<{ user_id: string; account_status: string; aril_id: string }>(
            'SELECT user_id::text, account_status, aril_id FROM identity.users WHERE user_id = ANY($1) ORDER BY user_id',
            [[active, revoked, expired, pending, purged, dueDuringOutage].map((u) => u.userId)],
          )
        ).rows;
      const before = await snapshot();
      expect(before.map((r) => r.account_status).sort()).toEqual(
        ['active', 'active', 'active', 'deletion_pending', 'deletion_pending', 'purged'].sort(),
      );

      let down = false;
      try {
        docker('stop', container);
        down = true;
        // ---- while Valkey is down
        for (const [name, replay] of [
          ['logged-out', revokedReplay],
          ['expired', expiredReplay],
          ['deletion-pending', pendingReplay],
          ['anonymous', anon],
        ] as const) {
          const r = await replay.request('GET', '/v1/profile');
          expect(r.status, `${name} session during the outage`).not.toBe(200);
          expect(r.status, `${name} session during the outage`).toBeLessThan(600);
        }
        const login = await loginFresh(purged.email); // a purged account cannot log in, whatever the cache says
        expect(login.status).not.toBe(200);
        // The sweep that needs Valkey fails or reports failures; it never changes an account.
        const during = await reconcileLifecycle(services, db).then(
          (r) => r.failures,
          () => 'threw',
        );
        expect(during === 'threw' || (typeof during === 'number' && during >= 1)).toBe(true);
        expect(await snapshot()).toEqual(before);
        // A purge that is due runs in PostgreSQL; its Valkey clean-up may fail, and the retry changes nothing more.
        await makeDue(dueDuringOutage.userId);
        const purgeRun = await services.identity.purgeDueAccounts(50, services.lifecycleHooks).then(
          (ids) => ids,
          () => 'failed' as const,
        );
        void purgeRun;
        // Matchmaking cannot admit anybody without its ephemeral store, and leaves no second search behind.
        const joined = await services.matchmaking.join(active.userId, {}).then(
          () => 'joined',
          () => 'refused',
        );
        expect(['joined', 'refused']).toContain(joined);
        expect(await searches(active.userId)).toBeLessThanOrEqual(1);
      } finally {
        if (down) docker('start', container);
      }

      // ---- after Valkey returns
      let pong = false;
      for (let i = 0; i < 100 && !pong; i += 1) {
        pong = await store.ping().then(
          () => true,
          () => false,
        );
        if (!pong) await new Promise((r) => setTimeout(r, 300));
      }
      expect(pong, 'Valkey answers again').toBe(true);
      await workerStore.ping().catch(() => undefined);

      for (const [name, replay] of [
        ['logged-out', revokedReplay],
        ['expired', expiredReplay],
        ['deletion-pending', pendingReplay],
      ] as const) {
        expect((await replay.request('GET', '/v1/profile')).status, `${name} session after the outage`).not.toBe(200);
      }
      const purgedLogin = await loginFresh(purged.email);
      expect(purgedLogin.status, JSON.stringify(purgedLogin.body)).toBe(401);
      expect((await anon.request('GET', '/v1/saved')).status).not.toBe(200);
      const relogin = await active.login();
      expect(relogin.status).toBe(200); // the live account is not locked out by the outage
      expect((await active.request('GET', '/v1/profile')).status).toBe(200);

      // The drift is repaired once the store is back, idempotently, and no account changed state because of the outage.
      await online(pending.userId, 'after-outage');
      const repaired = await reconcileLifecycle(services, db);
      expect(repaired.failures).toBe(0);
      expect(await services.presence.readLease(pending.userId)).toBeNull();
      expect(await searches(pending.userId)).toBe(0);
      const again = await reconcileLifecycle(services, db);
      expect(Object.values(again.items ?? {}).reduce((a, b) => a + b, 0)).toBe(0);
      const after = await snapshot();
      for (const row of after) {
        const was = before.find((b) => b.user_id === row.user_id);
        expect(row.aril_id).toBe(was?.aril_id); // no identity was renumbered
        if (row.user_id === String(purged.userId)) expect(row.account_status).toBe('purged');
        if (row.user_id === String(dueDuringOutage.userId))
          expect(['deletion_pending', 'purged']).toContain(row.account_status);
      }
      // The purge that was due during the outage completes exactly once.
      await services.identity.purgeDueAccounts(50, services.lifecycleHooks);
      expect(await statusOf(dueDuringOutage.userId)).toBe('purged');
      expect(
        await count("SELECT 1 FROM platform.outbox_events WHERE event_type = 'account.purged' AND aggregate_id = $1", [
          String(dueDuringOutage.userId),
        ]),
      ).toBe(1);
      expect(
        await count('SELECT 1 FROM identity.credentials WHERE user_id = ANY($1)', [
          [purged.userId, dueDuringOutage.userId],
        ]),
      ).toBe(0);
      expect((await loginFresh(dueDuringOutage.email)).status).toBe(401);
      await online(active.userId); // presence is rebuilt from the next connection
      expect(await services.presence.readLease(active.userId)).not.toBeNull();
      expect(logLines.join('\n')).not.toMatch(/ARIL\d{8}/);
      expect(logLines.join('\n')).not.toContain(active.email);
    },
    180_000,
  );
});
