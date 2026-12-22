/* eslint-disable @typescript-eslint/no-non-null-assertion -- test lookups of rows the same test just created */
/**
 * Phase 8: reporting, moderation and administration, driven through the real user API and the real staff API against
 * real PostgreSQL and Valkey, with the Workers' outbox consumers running. Covers Phases.md Phase 8 section D.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAdminApi } from '../../src/http/admin-app.js';
import { buildHttpApi } from '../../src/http/app.js';
import { createFileLedger } from '../../src/infra/aril-ledger/file-ledger.js';
import { OutboxDispatcher } from '../../src/infra/outbox/outbox-dispatcher.js';
import {
  DEFAULT_STAFF_SESSION,
  PERMISSIONS,
  appendAudit,
  purgeExpiredAudit,
  stepAt,
  totpCode,
  verifyChain,
  type Permission,
} from '../../src/modules/admin/index.js';
import {
  createArgon2Hasher,
  createKeyedHash,
  extendCeilingIfNeeded,
  type IdentityPolicy,
} from '../../src/modules/identity-access/index.js';
import { REPORT_CATEGORIES } from '../../src/modules/moderation/index.js';
import { createLogger } from '../../src/observability/logger.js';
import { composeAdmin } from '../../src/roles/compose-admin.js';
import { composeServices, type ComposedServices } from '../../src/roles/compose.js';
import { matchingOutboxHandlers } from '../../src/roles/realtime/matching-handlers.js';
import { appStore, bus, eventually, ownerStore, resetDatabase, valkey } from './helpers.js';

const ORIGIN = 'http://localhost:5173';
const ADMIN_ORIGIN = 'http://localhost:5174';
const PASSWORD = 'correct horse battery staple';
const STAFF_PASSWORD = 'violet-harbour-quartz-84';
const SECRET_KEY = 'integration-admin-secret-key-0123456789';

const POLICY: IdentityPolicy = {
  anonymousTtlS: 3600,
  guestTtlS: 3600,
  registeredIdleTtlS: 3600,
  registeredAbsoluteTtlS: 86_400,
  cacheTtlS: 300,
  touchIntervalS: 1,
  sessionRetentionS: 0,
  throttle: {
    loginAccountFree: 10,
    loginSourceFree: 1000,
    baseDelayS: 2,
    maxDelayS: 8,
    failureWindowS: 900,
    agePerSource10Min: 10_000,
    guestPerSourceHour: 10_000,
    registerPerSourceHour: 10_000,
  },
};

const logLines: string[] = [];
const logger = createLogger(
  { level: 'debug', role: 'http-api', instanceId: 'test' },
  { write: (line: string) => void logLines.push(line) },
);
const db = appStore(10);
const owner = ownerStore();
const store = valkey('phase8');
const workerStore = valkey('phase8-worker');
const eventBus = bus(store);
const workerBus = bus(workerStore);
/** The staff clock: each sign-in moves it one code step on, so no code is ever reused. */
let clock = Date.now();

let services: ComposedServices;
let staffService: ReturnType<typeof composeAdmin>['staff'];
let api: Awaited<ReturnType<typeof buildHttpApi>>;
let adminApi: Awaited<ReturnType<typeof buildAdminApi>>;
let dispatcher: OutboxDispatcher;
let dir: string;
const secrets = new Map<string, Buffer>();
let boss: Staff;
let mod: Staff;
const run = `${Date.now() % 1_000_000}`;
let nextName = 0;
let nextIp = 1;
const userTranscript: string[] = [];

const one = async <T extends Record<string, unknown>>(sql: string, values: unknown[] = []): Promise<T> =>
  (await owner.query<T>(sql, values)).rows[0] as T;
const count = async (sql: string, values: unknown[] = []): Promise<number> =>
  Number((await one<{ n: string }>(`SELECT count(*)::text AS n FROM (${sql}) q`, values)).n);

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
interface Reply {
  readonly status: number;
  readonly body: Record<string, never> & Record<string, unknown>;
}

class Client {
  readonly jar = new Map<string, string>();
  csrf: string | undefined;
  readonly ip = `10.8.${(nextIp >> 8) & 255}.${nextIp++ & 255}`;
  constructor(
    private readonly target: () => Awaited<ReturnType<typeof buildHttpApi>> | Awaited<ReturnType<typeof buildAdminApi>>,
    private readonly origin: string,
  ) {}

  async request(
    method: Method,
    url: string,
    body?: unknown,
    options: { csrf?: string | null; origin?: string; headers?: Record<string, string> } = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = { origin: options.origin ?? this.origin, ...options.headers };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const csrf = options.csrf === undefined ? this.csrf : options.csrf;
    if (csrf) headers['x-csrf-token'] = csrf;
    const res = await this.target().inject({
      method,
      url,
      headers,
      remoteAddress: this.ip,
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    if (this.origin === ORIGIN) userTranscript.push(res.body);
    const raw = res.headers['set-cookie'];
    for (const line of Array.isArray(raw) ? raw : raw ? [raw] : []) {
      const [pair = ''] = line.split(';');
      const eq = pair.indexOf('=');
      const value = pair.slice(eq + 1);
      if (value === '' || /Expires=Thu, 01 Jan 1970/i.test(line)) this.jar.delete(pair.slice(0, eq));
      else this.jar.set(pair.slice(0, eq), value);
    }
    let parsed: unknown = {};
    try {
      parsed = JSON.parse(res.body);
    } catch {
      /* empty body */
    }
    const record = parsed as Reply['body'];
    if (typeof record['csrfToken'] === 'string') this.csrf = record['csrfToken'];
    return { status: res.statusCode, body: record };
  }
}

class User extends Client {
  userId = 0;
  email = '';
  username = '';
  constructor() {
    super(() => api, ORIGIN);
  }
  private static async adult(): Promise<User> {
    const u = new User();
    expect((await u.request('POST', '/v1/session/age', { adult: true })).status).toBe(200);
    u.username = `P8u${run}${nextName++}`.slice(0, 20);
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
    u.email = `p8.${run}.${nextName}@example.com`;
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
  /** A recent-entry reference to `target`, as a finished call would leave it. */
  refTo(target: User): Promise<string> {
    return services.references.issue({
      scope: 'recent-entry',
      viewer: `user:${this.userId}`,
      target: String(target.userId),
      ttlMs: 60_000,
    });
  }
  async report(target: User, category: string = 'spam_advertising', description?: string): Promise<Reply> {
    return this.request('POST', '/v1/reports', {
      ref: await this.refTo(target),
      category,
      ...(description === undefined ? {} : { description }),
    });
  }
}

function fromBase32(text: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of text) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => Number.parseInt(b, 2)));
}
const secretOf = (otpauth: string): Buffer => fromBase32(new URL(otpauth).searchParams.get('secret') as string);
const freshCode = (login: string): string => {
  clock += 30_000;
  return totpCode(secrets.get(login)!, stepAt(clock));
};

class Staff extends Client {
  constructor(
    readonly login: string,
    readonly password = STAFF_PASSWORD,
  ) {
    super(() => adminApi, ADMIN_ORIGIN);
  }
  signIn(overrides: { password?: string; code?: string } = {}): Promise<Reply> {
    return this.request('POST', '/admin/v1/session', {
      login: this.login,
      password: overrides.password ?? this.password,
      code: overrides.code ?? freshCode(this.login),
    });
  }
  async stepUp(): Promise<void> {
    const r = await this.request('POST', '/admin/v1/session/step-up', {
      password: this.password,
      code: freshCode(this.login),
    });
    expect(r.status).toBe(204);
  }
  static async signedIn(login: string): Promise<Staff> {
    const s = new Staff(login);
    expect((await s.signIn()).status).toBe(200);
    return s;
  }
}

const auditRows = (action: string, outcome: string) =>
  count('SELECT 1 FROM administration.admin_audit_logs WHERE action = $1 AND outcome = $2', [action, outcome]);
const reportOf = (reporter: User, reported: User) =>
  one<{ report_id: string; row_version: number; status: string }>(
    `SELECT report_id::text, row_version, status FROM moderation.user_reports
      WHERE reporter_user_id = $1 AND reported_user_id = $2 ORDER BY report_id DESC LIMIT 1`,
    [reporter.userId, reported.userId],
  );
async function filed(category = 'harassment_bullying') {
  const [reporter, reported] = [await User.guest(), await User.registered()];
  expect((await reporter.report(reported, category)).status).toBe(202);
  const row = await reportOf(reporter, reported);
  return { reporter, reported, reportId: Number(row.report_id), version: row.row_version };
}

beforeAll(async () => {
  await resetDatabase();
  dir = await mkdtemp(join(tmpdir(), 'jingle-phase8-'));
  await extendCeilingIfNeeded(db, createFileLedger(join(dir, 'ledger')));
  const hasher = createArgon2Hasher({ memoryKiB: 1024, timeCost: 1, parallelism: 1, maxConcurrency: 4 });
  const compose = (ephemeral: typeof store, b: typeof eventBus) =>
    composeServices({
      durable: db,
      ephemeral,
      bus: b,
      policy: POLICY,
      hasher,
      keyedHash: createKeyedHash('integration-keyed-hash-secret'),
      logger,
    });
  services = compose(store, eventBus);
  const workers = compose(workerStore, workerBus);
  const staffSide = composeAdmin({
    services,
    durable: db,
    ephemeral: store,
    bus: eventBus,
    hasher,
    secretKey: SECRET_KEY,
    session: { ...DEFAULT_STAFF_SESSION, loginAttemptsPer15Min: 50, sourceAttemptsPer15Min: 10_000 },
    now: () => clock,
  });
  staffService = staffSide.staff;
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
        announcement: () => {
          const a = services.runtime.current().announcement;
          return a.active ? a.message : null;
        },
      },
    },
  });
  adminApi = await buildAdminApi({
    origins: [ADMIN_ORIGIN],
    clientIpPosition: 0,
    cookieSecure: false,
    admin: staffSide.admin,
    staff: staffSide.staff,
    logger,
  });
  dispatcher = new OutboxDispatcher(
    {
      instanceId: 'phase8-worker',
      batchSize: 50,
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
  await dispatcher.start();
}, 120_000);

afterAll(async () => {
  await dispatcher.stop();
  await api.close();
  await adminApi.close();
  await eventBus.close();
  await workerBus.close();
  await db.close();
  await owner.close();
  await store.close();
  await workerStore.close();
  await rm(dir, { recursive: true, force: true });
});

describe('staff accounts and sign-in (8.5, 8.6)', () => {
  it('bootstraps the first accounts once, with exactly one Super Admin and no readable secret', async () => {
    const person = (login: string, role: 'super_admin' | 'admin', departments?: string[]) => ({
      login,
      displayName: login,
      password: STAFF_PASSWORD,
      role,
      ...(departments ? { departments } : {}),
    });
    await expect(staffService.bootstrap([person('nobody', 'admin')])).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      staffService.bootstrap([person('a.one', 'super_admin'), person('a.two', 'super_admin')]),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      staffService.bootstrap([{ ...person('weak', 'super_admin'), password: 'password123' }]),
    ).rejects.toMatchObject({ code: 'invalid' });
    // A department that does not exist refuses the whole bootstrap and leaves nothing behind.
    await expect(
      staffService.bootstrap([person('boss', 'super_admin'), person('founder.two', 'admin', ['nowhere'])]),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(await count('SELECT 1 FROM administration.admin_users')).toBe(0);

    const made = await staffService.bootstrap([
      person('founder.two', 'admin', ['backend', 'system-design']),
      person('boss', 'super_admin'),
    ]);
    expect(made.map((m) => m.login)).toEqual(['boss', 'founder.two']);
    for (const m of made) secrets.set(m.login, secretOf(m.otpauth));
    await expect(staffService.bootstrap([person('late', 'super_admin')])).rejects.toMatchObject({ code: 'conflict' });

    const rows = (
      await owner.query<{ password_hash: string; totp_secret_sealed: Buffer; login_name: string }>(
        'SELECT login_name, password_hash, totp_secret_sealed FROM administration.admin_users',
      )
    ).rows;
    for (const r of rows) {
      expect(r.password_hash.startsWith('$argon2id$')).toBe(true);
      expect(r.totp_secret_sealed.includes(secrets.get(r.login_name)!)).toBe(false);
    }
    expect(await auditRows('staff.bootstrap', 'allowed')).toBe(2);
    // No user account or reserved ARIL ID carries a staff right.
    expect(await count("SELECT 1 FROM identity.users WHERE aril_id <= 'ARIL00000010'")).toBe(0);
    boss = await Staff.signedIn('boss');
    // An ordinary staff member (the role default), created through the console by a founder.
    await boss.stepUp();
    const clerk = await boss.request('POST', '/admin/v1/staff', {
      login: 'mod.one',
      displayName: 'Moderator One',
      password: STAFF_PASSWORD,
      departments: ['support'],
    });
    expect(clerk.status).toBe(200);
    secrets.set('mod.one', secretOf(clerk.body['otpauth'] as unknown as string));
    mod = await Staff.signedIn('mod.one');
  });

  it('needs the password and an unused one-time code, and records refusals', async () => {
    const s = new Staff('mod.one');
    expect((await s.signIn({ password: 'wrong-password-entirely' })).status).toBe(401);
    expect((await s.signIn({ code: '000000' })).status).toBe(401);
    const code = freshCode('mod.one');
    expect((await s.signIn({ code })).status).toBe(200);
    expect((await new Staff('mod.one').signIn({ code })).status).toBe(401); // replay
    expect(
      (await new Staff('no.such.person').request('POST', '/admin/v1/session', { login: 'x', password: 'y', code: '1' }))
        .status,
    ).toBe(401);
    expect(await auditRows('staff.login', 'denied')).toBeGreaterThanOrEqual(4);
    expect(await auditRows('staff.login', 'allowed')).toBeGreaterThanOrEqual(3);
  });

  it('keeps the staff and user surfaces apart', async () => {
    const user = await User.registered();
    // A user session means nothing to the staff API, and the reverse.
    const crossed = new Client(() => adminApi, ADMIN_ORIGIN);
    for (const [k, v] of user.jar) crossed.jar.set(k, v);
    crossed.jar.set('jm_admin', [...user.jar.values()][0]!);
    expect((await crossed.request('GET', '/admin/v1/overview')).status).toBe(401);
    const reversed = new Client(() => api, ORIGIN);
    reversed.jar.set('jm_sid', mod.jar.get('jm_admin')!);
    expect((await reversed.request('GET', '/v1/warnings')).status).toBe(403);
    // The user API has no staff route at all.
    for (const url of ['/admin/v1/overview', '/admin/v1/session', '/v1/admin/overview']) {
      expect((await user.request('GET', url)).status).toBe(404);
    }
    expect((await mod.request('GET', '/admin/v1/overview', undefined, { origin: ORIGIN })).status).toBe(200);
    expect((await mod.request('POST', '/admin/v1/session/step-up', {}, { origin: ORIGIN })).status).toBe(403);
    expect((await mod.request('POST', '/admin/v1/sanctions/1/lift', { reason: 'x' }, { csrf: null })).status).toBe(403);
    expect((await mod.request('POST', '/admin/v1/sanctions/1/lift', { reason: 'x' }, { csrf: 'wrong' })).status).toBe(
      403,
    );
  });

  it('refuses every staff route without a staff session', async () => {
    const nobody = new Client(() => adminApi, ADMIN_ORIGIN);
    const routes: [Method, string][] = [
      ['GET', '/admin/v1/session'],
      ['GET', '/admin/v1/overview'],
      ['GET', '/admin/v1/monitoring'],
      ['GET', '/admin/v1/analytics'],
      ['GET', '/admin/v1/reports'],
      ['GET', '/admin/v1/reports/1'],
      ['POST', '/admin/v1/reports/1/claim'],
      ['POST', '/admin/v1/reports/1/decision'],
      ['POST', '/admin/v1/users/1/sanctions'],
      ['GET', '/admin/v1/sanctions'],
      ['POST', '/admin/v1/sanctions/1/lift'],
      ['GET', '/admin/v1/users?q=ab'],
      ['GET', '/admin/v1/users/1'],
      ['POST', '/admin/v1/users/1/restore'],
      ['POST', '/admin/v1/users/1/delete'],
      ['GET', '/admin/v1/config'],
      ['PUT', '/admin/v1/config/safety'],
      ['GET', '/admin/v1/audit'],
      ['GET', '/admin/v1/staff'],
      ['POST', '/admin/v1/staff'],
      ['PATCH', '/admin/v1/staff/1'],
    ];
    for (const [method, url] of routes) {
      expect((await nobody.request(method, url, method === 'GET' ? undefined : {})).status, `${method} ${url}`).toBe(
        401,
      );
    }
  });

  it('ends a session on sign-out and as soon as the account is disabled', async () => {
    const made = await (async () => {
      await boss.stepUp();
      return boss.request('POST', '/admin/v1/staff', {
        login: 'temp.mod',
        displayName: 'Temporary',
        password: STAFF_PASSWORD,
      });
    })();
    expect(made.status).toBe(200);
    secrets.set('temp.mod', secretOf(made.body['otpauth'] as unknown as string));
    const temp = await Staff.signedIn('temp.mod');
    expect((await temp.request('GET', '/admin/v1/overview')).status).toBe(200);
    expect(
      (
        await boss.request('PATCH', `/admin/v1/staff/${made.body['adminId'] as unknown as number}`, {
          status: 'disabled',
        })
      ).status,
    ).toBe(200);
    expect((await temp.request('GET', '/admin/v1/overview')).status).toBe(401);
    expect((await new Staff('temp.mod').signIn()).status).toBe(401);

    const again = await Staff.signedIn('mod.one');
    const cookie = again.jar.get('jm_admin')!;
    expect((await again.request('DELETE', '/admin/v1/session')).status).toBe(204);
    again.jar.set('jm_admin', cookie);
    expect((await again.request('GET', '/admin/v1/overview')).status).toBe(401);
  });

  it('throttles repeated sign-in attempts', async () => {
    const strict = await buildAdminApi({
      origins: [ADMIN_ORIGIN],
      clientIpPosition: 0,
      cookieSecure: false,
      admin: undefined as never,
      staff: composeAdmin({
        services,
        durable: db,
        ephemeral: store,
        bus: eventBus,
        hasher: createArgon2Hasher({ memoryKiB: 1024, timeCost: 1, parallelism: 1, maxConcurrency: 4 }),
        secretKey: SECRET_KEY,
        now: () => clock,
      }).staff,
      logger,
    });
    const s = new Client(() => strict, ADMIN_ORIGIN);
    const attempt = () =>
      s.request('POST', '/admin/v1/session', { login: `guess.${run}`, password: 'nope-nope-nope', code: '123456' });
    for (let i = 0; i < DEFAULT_STAFF_SESSION.loginAttemptsPer15Min; i += 1) expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(429);
    await strict.close();
  });
});

describe('report intake (8.1)', () => {
  it('takes all eight categories from guests and registered users, resolving the person on the server', async () => {
    const guest = await User.guest();
    const registered = await User.registered();
    for (const [i, category] of REPORT_CATEGORIES.entries()) {
      const reporter = i < 4 ? guest : registered;
      const target = await User.guest();
      const r = await reporter.report(target, category, `  detail ${i}\u0007  `);
      expect(r).toEqual({ status: 202, body: { received: true } });
      const row = await one<{ category: string; description: string; status: string }>(
        'SELECT category, description, status FROM moderation.user_reports WHERE reported_user_id = $1',
        [target.userId],
      );
      expect(row).toEqual({ category, description: `detail ${i}`, status: 'open' });
    }
    const payloads = (
      await owner.query<{ payload: unknown }>(
        "SELECT payload FROM platform.outbox_events WHERE event_type = 'report.created'",
      )
    ).rows;
    expect(payloads.length).toBeGreaterThanOrEqual(8);
    expect(JSON.stringify(payloads)).not.toContain('detail');
  });

  it('answers a repeat like a new report and stores it once', async () => {
    const [a, b] = [await User.guest(), await User.guest()];
    const first = await a.report(b);
    const second = await a.report(b);
    expect(second).toEqual(first);
    expect(await count('SELECT 1 FROM moderation.user_reports WHERE reporter_user_id = $1', [a.userId])).toBe(1);
  });

  it('refuses self-reports, foreign and unknown references, bad input and anonymous sessions', async () => {
    const [a, b, c] = [await User.guest(), await User.registered(), await User.guest()];
    const unavailable = { status: 409, body: { error: 'not_available' } };
    const send = (ref: string, extra: Record<string, unknown> = {}) =>
      a.request('POST', '/v1/reports', { ref, category: 'scam', ...extra });
    expect(await send(await a.refTo(a))).toEqual(unavailable);
    expect(await send(await c.refTo(b))).toEqual(unavailable);
    expect(await send('6b7a2c1e-0000-4000-8000-000000000000')).toEqual(unavailable);
    expect(await send('not-a-reference')).toEqual(unavailable);
    const ref = await a.refTo(b);
    expect((await send(ref, { category: 'nonsense' })).status).toBe(400);
    expect((await send(ref, { description: 'x'.repeat(501) })).status).toBe(400);
    expect((await send(ref, { reportedUserId: b.userId })).status).toBe(400);
    expect((await a.request('POST', '/v1/reports', { ref, category: 'scam' }, { csrf: null })).status).toBe(403);
    const anonymous = new User();
    await anonymous.request('POST', '/v1/session/age', { adult: true });
    expect((await anonymous.request('POST', '/v1/reports', { ref, category: 'scam' })).status).toBe(403);
    expect(await count('SELECT 1 FROM moderation.user_reports WHERE reporter_user_id = $1', [a.userId])).toBe(0);
  });

  it('limits how many reports one person can file', async () => {
    const a = await User.guest();
    const statuses: number[] = [];
    for (let i = 0; i < 7; i += 1) statuses.push((await a.report(await User.guest())).status);
    expect(statuses).toEqual([202, 202, 202, 202, 202, 429, 429]);
  });

  it('accepts the call reference during a call and after the other person has gone', async () => {
    const [a, b, stranger] = [await User.registered(), await User.guest(), await User.guest()];
    const call = await services.orchestrator.reserve({
      a: a.userId,
      b: b.userId,
      origin: 'matchmaking',
      claim: async () => undefined,
    });
    const ref = call.refs.get(a.userId)!;
    expect((await a.request('POST', '/v1/reports', { ref, category: 'nudity_sexual_content' })).status).toBe(202);
    await services.orchestrator.endCall(call.matchId, 'left', b.userId);
    expect((await a.request('POST', '/v1/reports', { ref, category: 'threats_abuse' })).status).toBe(202);
    expect((await stranger.request('POST', '/v1/reports', { ref, category: 'scam' })).status).toBe(409);
    expect(await count('SELECT 1 FROM moderation.user_reports WHERE reported_user_id = $1', [b.userId])).toBe(2);
  });
});

describe('review and decisions (8.2, 8.3)', () => {
  it('puts a suspected underage user first and logs who looked at the evidence', async () => {
    const { reportId, reported } = await filed('suspected_underage');
    await filed('other_inappropriate');
    const list = await mod.request('GET', '/admin/v1/reports');
    const reports = list.body['reports'] as unknown as { category: string; priority: number }[];
    expect(reports[0]!.category).toBe('suspected_underage');
    expect(reports.map((r) => r.priority)).toEqual([...reports.map((r) => r.priority)].sort((x, y) => y - x));
    const detail = await mod.request('GET', `/admin/v1/reports/${reportId}`);
    expect(detail.status).toBe(200);
    expect((detail.body['report'] as unknown as { reported: { userId: number } }).reported.userId).toBe(
      reported.userId,
    );
    expect(
      await count("SELECT 1 FROM administration.admin_audit_logs WHERE action = 'report.view' AND target_id = $1", [
        String(reportId),
      ]),
    ).toBe(1);
    // No restriction is applied automatically (OD-12 is open).
    expect(await services.safety.isMatchmakingRestricted(reported.userId)).toBe(false);
  });

  it('lets exactly one of two simultaneous decisions win', async () => {
    const { reportId, version, reported } = await filed();
    expect((await mod.request('POST', `/admin/v1/reports/${reportId}/claim`, { version })).status).toBe(204);
    expect((await boss.request('POST', `/admin/v1/reports/${reportId}/claim`, { version })).status).toBe(409);
    const decide = (who: Staff) =>
      who.request('POST', `/admin/v1/reports/${reportId}/decision`, {
        version: version + 1,
        decision: 'warning',
        notes: 'Confirmed on review.',
      });
    const results = await Promise.all([decide(mod), decide(boss)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await count('SELECT 1 FROM moderation.user_sanctions WHERE user_id = $1', [reported.userId])).toBe(1);
    expect(await count('SELECT 1 FROM moderation.report_reviews WHERE report_id = $1', [reportId])).toBe(1);
    expect(
      (
        await mod.request('POST', `/admin/v1/reports/${reportId}/decision`, {
          version: version + 2,
          decision: 'dismiss',
        })
      ).status,
    ).toBe(409);
    expect(await auditRows('report.decide.warning', 'failed')).toBe(1);
  });

  it('delivers a warning until it is confirmed, restricting nothing', async () => {
    const { reportId, version, reported } = await filed();
    expect(
      (await mod.request('POST', `/admin/v1/reports/${reportId}/decision`, { version, decision: 'warning' })).status,
    ).toBe(400); // a sanction needs a written reason
    await mod.request('POST', `/admin/v1/reports/${reportId}/decision`, {
      version,
      decision: 'warning',
      notes: 'Rude.',
    });
    expect((await reported.request('GET', '/v1/warnings')).body['warnings']).toEqual([
      { reason: 'harassment_bullying' },
    ]);
    expect(await services.safety.isMatchmakingRestricted(reported.userId)).toBe(false);
    expect((await reported.request('POST', '/v1/warnings/acknowledge')).status).toBe(204);
    expect((await reported.request('GET', '/v1/warnings')).body['warnings']).toEqual([]);
  });

  it('restricts matchmaking, lifts it once, and lets an expired restriction lapse', async () => {
    const { reportId, version, reported } = await filed();
    const other = await User.guest();
    const reserve = () =>
      services.orchestrator.reserve({
        a: reported.userId,
        b: other.userId,
        origin: 'matchmaking',
        claim: async () => undefined,
      });
    const done = await mod.request('POST', `/admin/v1/reports/${reportId}/decision`, {
      version,
      decision: 'matchmaking_restriction',
      durationHours: 24,
      notes: 'Repeated abuse.',
    });
    expect(done.status).toBe(200);
    await expect(reserve()).rejects.toMatchObject({ reason: 'restricted' });
    await expect(services.matchmaking.join(reported.userId, {})).rejects.toMatchObject({ code: 'restricted' });
    const { sanction_id: id } = await one<{ sanction_id: string }>(
      'SELECT sanction_id::text FROM moderation.user_sanctions WHERE user_id = $1',
      [reported.userId],
    );
    const active = (await mod.request('GET', '/admin/v1/sanctions')).body['sanctions'] as unknown as {
      userId: number;
    }[];
    expect(active.map((s) => s.userId)).toContain(reported.userId);
    expect((await mod.request('POST', `/admin/v1/sanctions/${id}/lift`, { reason: '' })).status).toBe(400);
    expect((await mod.request('POST', `/admin/v1/sanctions/${id}/lift`, { reason: 'Appeal' })).status).toBe(204);
    expect((await mod.request('POST', `/admin/v1/sanctions/${id}/lift`, { reason: 'Appeal' })).status).toBe(409);
    const call = await reserve();
    await services.orchestrator.endCall(call.matchId, 'ended');

    await mod.request('POST', `/admin/v1/users/${reported.userId}/sanctions`, {
      type: 'matchmaking_restriction',
      durationHours: 1,
      reason: 'Short',
    });
    await owner.query(
      `UPDATE moderation.user_sanctions SET starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour'
        WHERE user_id = $1 AND lifted_at IS NULL`,
      [reported.userId],
    );
    expect(await services.safety.isMatchmakingRestricted(reported.userId)).toBe(false);
    expect(await services.moderation.sweepExpired()).toBe(1);
    expect(await services.moderation.sweepExpired()).toBe(0);
  });

  it('a suspension during a call ends the call, revokes the session and refuses login', async () => {
    const { reportId, version, reported } = await filed('threats_abuse');
    const other = await User.registered();
    const call = await services.orchestrator.reserve({
      a: reported.userId,
      b: other.userId,
      origin: 'matchmaking',
      claim: async () => undefined,
    });
    // A fresh session: an earlier test's password confirmation must not carry over into this one.
    const fresh = await Staff.signedIn('boss');
    const body = { version, decision: 'temporary_suspension', durationHours: 48, notes: 'Threats.' };
    const refused = await fresh.request('POST', `/admin/v1/reports/${reportId}/decision`, body);
    expect(refused).toMatchObject({ status: 403, body: { error: 'step_up_required' } });
    await fresh.stepUp();
    expect((await fresh.request('POST', `/admin/v1/reports/${reportId}/decision`, body)).status).toBe(200);
    expect((await reported.request('GET', '/v1/profile')).status).toBe(403);
    await eventually(
      () => count('SELECT 1 FROM matching.matches WHERE match_id = $1', [call.matchId]),
      (rows) => rows === 0,
    );
    const again = new User();
    await again.request('POST', '/v1/session/age', { adult: true });
    const login = await again.request('POST', '/v1/account/login', { email: reported.email, password: PASSWORD });
    expect(login).toMatchObject({ status: 403, body: { error: 'account_restricted' } });
  });

  it('a ban of a guest ends the guest identity itself', async () => {
    const [reporter, guest] = [await User.registered(), await User.guest()];
    await reporter.report(guest, 'scam');
    const row = await reportOf(reporter, guest);
    await boss.stepUp();
    const done = await boss.request('POST', `/admin/v1/reports/${row.report_id}/decision`, {
      version: row.row_version,
      decision: 'permanent_ban',
      notes: 'Fraud.',
    });
    expect(done.status).toBe(200);
    expect((await guest.request('POST', '/v1/reports', { ref: 'x', category: 'scam' })).status).toBe(403);
    expect(
      (
        await one<{ account_status: string }>('SELECT account_status FROM identity.users WHERE user_id = $1', [
          guest.userId,
        ])
      ).account_status,
    ).toBe('expired');
  });
});

describe('permissions and audit (8.5, 8.7)', () => {
  it('keeps privileged operations from ordinary staff and records each refusal', async () => {
    const user = await User.registered();
    const attempts: [Method, string, unknown, string][] = [
      ['POST', `/admin/v1/users/${user.userId}/delete`, { reason: 'x' }, 'user.force_delete'],
      [
        'PUT',
        '/admin/v1/config/safety',
        { expectedVersion: 0, value: { matchmakingPaused: true }, reason: 'x' },
        'config.update',
      ],
      [
        'PUT',
        '/admin/v1/config/keywords',
        { expectedVersion: 0, value: { blocked: ['a'] }, reason: 'x' },
        'config.update',
      ],
      ['GET', '/admin/v1/staff', undefined, 'staff.list'],
      ['POST', '/admin/v1/staff', { login: 'evil', displayName: 'e', password: STAFF_PASSWORD }, 'staff.create'],
      ['PATCH', '/admin/v1/staff/1', { status: 'disabled' }, 'staff.update'],
    ];
    const fresh = await Staff.signedIn('mod.one');
    await fresh.stepUp(); // step-up must not stand in for a permission
    for (const [method, url, body, action] of attempts) {
      const before = await auditRows(action, 'denied');
      expect(await fresh.request(method, url, body), url).toMatchObject({ status: 403, body: { error: 'forbidden' } });
      expect(await auditRows(action, 'denied')).toBe(before + 1);
    }
    expect(await count("SELECT 1 FROM administration.admin_users WHERE login_name = 'evil'")).toBe(0);
  });

  it('grants and withdraws single permissions, never staff management', async () => {
    const me = await boss.request('GET', '/admin/v1/staff');
    const staffList = me.body['staff'] as unknown as { adminId: number; login: string; permissions: Permission[] }[];
    const target = staffList.find((s) => s.login === 'mod.one')!;
    await boss.stepUp();
    const patch = (permissions: string[]) =>
      boss.request('PATCH', `/admin/v1/staff/${target.adminId}`, { permissions });
    expect((await patch(['staff.manage'])).status).toBe(400);
    expect((await patch(['overview.view'])).status).toBe(200);
    const limited = await Staff.signedIn('mod.one');
    expect((await limited.request('GET', '/admin/v1/reports')).status).toBe(403);
    expect((await patch(target.permissions)).status).toBe(200);
    mod = await Staff.signedIn('mod.one');
    expect((await mod.request('GET', '/admin/v1/reports')).status).toBe(200);
    // The Super Admin account cannot be disabled through the console.
    const superId = staffList.find((s) => s.login === 'boss')!.adminId;
    expect((await boss.request('PATCH', `/admin/v1/staff/${superId}`, { status: 'disabled' })).status).toBe(409);
  });

  it('cannot be edited or deleted, and shows tampering by someone who can bypass that', async () => {
    await expect(db.query("UPDATE administration.admin_audit_logs SET action = 'x'")).rejects.toThrow();
    await expect(db.query('DELETE FROM administration.admin_audit_logs')).rejects.toThrow();
    await expect(owner.query("UPDATE administration.admin_audit_logs SET action = 'x'")).rejects.toThrow();
    await expect(owner.query('TRUNCATE administration.admin_audit_logs CASCADE')).rejects.toThrow();
    expect((await boss.request('GET', '/admin/v1/audit/verify')).body['brokenAt']).toBeNull();
    const { audit_id: id, reason } = await one<{ audit_id: string; reason: string | null }>(
      'SELECT audit_id::text, reason FROM administration.admin_audit_logs ORDER BY audit_id OFFSET 3 LIMIT 1',
    );
    const tamper = async (value: string | null) => {
      await owner.query('ALTER TABLE administration.admin_audit_logs DISABLE TRIGGER USER');
      await owner.query('UPDATE administration.admin_audit_logs SET reason = $1 WHERE audit_id = $2', [value, id]);
      await owner.query('ALTER TABLE administration.admin_audit_logs ENABLE TRIGGER USER');
    };
    await tamper('rewritten');
    expect((await verifyChain(db)).brokenAt).toBe(Number(id));
    await tamper(reason);
    expect((await verifyChain(db)).brokenAt).toBeNull();
  });

  it('does not perform an action, or show data, when the audit entry cannot be written', async () => {
    const { reportId, version, reported } = await filed();
    await owner.query('REVOKE INSERT ON administration.admin_audit_logs FROM jingle_application');
    try {
      const decided = await mod.request('POST', `/admin/v1/reports/${reportId}/decision`, {
        version,
        decision: 'warning',
        notes: 'x',
      });
      expect(decided.status).toBeGreaterThanOrEqual(500);
      const viewed = await mod.request('GET', `/admin/v1/reports/${reportId}`);
      expect(viewed.status).toBeGreaterThanOrEqual(500);
      expect(viewed.body['report']).toBeUndefined();
    } finally {
      await owner.query('GRANT INSERT ON administration.admin_audit_logs TO jingle_application');
    }
    const after = await one<{ status: string }>('SELECT status FROM moderation.user_reports WHERE report_id = $1', [
      reportId,
    ]);
    expect(after.status).toBe('open');
    expect(await count('SELECT 1 FROM moderation.user_sanctions WHERE user_id = $1', [reported.userId])).toBe(0);
  });

  it('holds no password, description or e-mail address', async () => {
    const all = JSON.stringify((await owner.query('SELECT * FROM administration.admin_audit_logs')).rows);
    expect(all).not.toContain(STAFF_PASSWORD);
    expect(all).not.toContain('@example.com');
    expect(all).not.toContain('detail 1');
  });
});

describe('configuration and safety controls (8.8)', () => {
  const put = async (who: Staff, key: string, body: Record<string, unknown>) =>
    who.request('PUT', `/admin/v1/config/${key}`, { reason: 'test', ...body });

  it('refuses an invalid value, keeps the previous one, applies a valid one and rolls back', async () => {
    const matching = {
      keywordWeight: 2000,
      genderMax: 100,
      languageMax: 100,
      geographyMax: 100,
      waitMax: 100,
      rematchCooldownSeconds: 60,
    };
    expect((await put(mod, 'matching', { expectedVersion: 0, value: matching })).status).toBe(200);
    expect(services.runtime.current().matching.keywordWeight).toBe(2000);
    expect((await put(mod, 'matching', { expectedVersion: 1, value: { ...matching, keywordWeight: 10 } })).status).toBe(
      400,
    );
    expect(services.runtime.current().matching.keywordWeight).toBe(2000);
    expect((await put(mod, 'matching', { expectedVersion: 0, value: matching })).status).toBe(409);
    expect(
      (await put(mod, 'matching', { expectedVersion: 1, value: { ...matching, keywordWeight: 3000 } })).status,
    ).toBe(200);
    expect((await put(mod, 'matching', { expectedVersion: 2, rollbackTo: 1 })).status).toBe(200);
    expect(services.runtime.current().matching.keywordWeight).toBe(2000);
    expect((await put(mod, 'matching', { expectedVersion: 3, rollbackTo: 99 })).status).toBe(404);
    expect(await auditRows('config.rollback', 'allowed')).toBe(1);
    expect(await count("SELECT 1 FROM platform.outbox_events WHERE event_type = 'config.changed'")).toBe(3);
  });

  it('pauses matchmaking, blocks keywords and turns connection requests off, in another process too', async () => {
    await boss.stepUp();
    expect((await put(boss, 'safety', { expectedVersion: 0, value: { matchmakingPaused: true } })).status).toBe(200);
    const user = await User.guest();
    await expect(services.matchmaking.join(user.userId, {})).rejects.toMatchObject({ code: 'unavailable' });
    expect(await services.matchmaking.runPass()).toEqual({ reserved: 0, seekers: 0 });
    expect((await put(boss, 'safety', { expectedVersion: 1, value: { matchmakingPaused: false } })).status).toBe(200);
    expect((await put(boss, 'keywords', { expectedVersion: 0, value: { blocked: ['Forbidden Word'] } })).status).toBe(
      200,
    );
    await expect(services.matchmaking.join(user.userId, { keywords: ['forbidden word'] })).rejects.toMatchObject({
      code: 'invalid',
    });
    expect((await put(boss, 'features', { expectedVersion: 0, value: { connectionRequests: false } })).status).toBe(
      200,
    );
    const sender = await User.registered();
    const sent = await sender.request(
      'POST',
      '/v1/requests',
      { ref: 'anything' },
      { headers: { 'x-page-session': 'page-0001' } },
    );
    expect(sent.body).toEqual({ status: 'unavailable' });
    expect((await put(boss, 'features', { expectedVersion: 1, value: { connectionRequests: true } })).status).toBe(200);
  });

  it('shows an announcement to users while it is active', async () => {
    const user = await User.guest();
    expect((await user.request('GET', '/v1/announcement')).body).toEqual({ message: null });
    await put(mod, 'announcement', { expectedVersion: 0, value: { active: true, message: 'Maintenance tonight.' } });
    expect((await user.request('GET', '/v1/announcement')).body).toEqual({ message: 'Maintenance tonight.' });
    await put(mod, 'announcement', { expectedVersion: 1, value: { active: false, message: '' } });
    expect((await user.request('GET', '/v1/announcement')).body).toEqual({ message: null });
  });
});

describe('monitoring and user management (8.9)', () => {
  it('shows aggregates with no identity in them', async () => {
    for (const url of ['/admin/v1/overview', '/admin/v1/monitoring', '/admin/v1/analytics']) {
      const r = await mod.request('GET', url);
      expect(r.status, url).toBe(200);
      expect(JSON.stringify(r.body)).not.toMatch(/ARIL|@|userId|matchId|callId/);
    }
  });

  it('finds users for permitted staff only and shows contact data only with the contact permission', async () => {
    const user = await User.registered();
    const aril = `ARIL${String(user.userId).padStart(8, '0')}`;
    for (const term of [user.username, aril]) {
      const found = await mod.request('GET', `/admin/v1/users?q=${encodeURIComponent(term)}`);
      expect(found.body['users']).toMatchObject([{ userId: user.userId, arilId: aril, name: user.username }]);
    }
    expect((await mod.request('GET', `/admin/v1/users?q=${encodeURIComponent(user.email)}`)).status).toBe(403);
    expect((await boss.request('GET', `/admin/v1/users?q=${encodeURIComponent(user.email)}`)).status).toBe(200);
    const seen = (await mod.request('GET', `/admin/v1/users/${user.userId}`)).body['user'] as unknown as {
      email: unknown;
    };
    expect(seen.email).toBeNull();
    const all = (await boss.request('GET', `/admin/v1/users/${user.userId}`)).body['user'] as unknown as {
      email: string;
    };
    expect(all.email).toBe(user.email);
    expect((await mod.request('GET', '/admin/v1/users/99999999')).status).toBe(404);
  });

  it('restores a pending deletion and permanently deletes on a founder order', async () => {
    const user = await User.registered();
    expect((await user.request('POST', '/v1/account/delete', { password: PASSWORD })).status).toBe(200);
    expect(
      (await mod.request('POST', `/admin/v1/users/${user.userId}/restore`, { reason: 'Asked for help' })).status,
    ).toBe(204);
    expect((await mod.request('POST', `/admin/v1/users/${user.userId}/restore`, { reason: 'again' })).status).toBe(409);

    const fresh = await Staff.signedIn('boss');
    const early = await User.registered();
    expect(await fresh.request('POST', `/admin/v1/users/${early.userId}/delete`, { reason: 'x' })).toMatchObject({
      status: 403,
      body: { error: 'step_up_required' },
    });
    await fresh.stepUp();
    expect(
      (await fresh.request('POST', `/admin/v1/users/${early.userId}/delete`, { reason: 'Legal request' })).status,
    ).toBe(204);
    expect((await early.request('GET', '/v1/profile')).status).toBe(403);
    expect(
      (
        await one<{ account_status: string }>('SELECT account_status FROM identity.users WHERE user_id = $1', [
          early.userId,
        ])
      ).account_status,
    ).toBe('purged');
    expect(await count('SELECT 1 FROM identity.credentials WHERE user_id = $1', [early.userId])).toBe(0);
  });

  it('never sends an ARIL ID to a user client, and logs no secret', async () => {
    expect(userTranscript.join('\n')).not.toMatch(/ARIL\d{8}/);
    const logs = logLines.join('\n');
    expect(logs).not.toContain(STAFF_PASSWORD);
    expect(logs).not.toContain(PASSWORD);
    expect(logs).not.toContain(mod.jar.get('jm_admin')!);
  });
});

describe('owner decisions of 2026-12-22 (OD-10, 11, 12, 20, 29, 32)', () => {
  const decide = (staff: Staff, r: { reportId: number; version: number }, body: Record<string, unknown>) =>
    staff.request('POST', `/admin/v1/reports/${r.reportId}/decision`, { version: r.version, ...body });
  const age = (reportId: number, closedMonthsAgo: number) =>
    owner.query(
      `UPDATE moderation.user_reports SET created_at = now() - make_interval(months => $2 + 1),
              closed_at = now() - make_interval(months => $2) WHERE report_id = $1`,
      [reportId, closedMonthsAgo],
    );
  const drain = async (step: () => Promise<number>) => {
    for (let i = 0; i < 50; i += 1) if ((await step()) === 0) return;
  };

  describe('OD-10: a category and a written description, nothing attached', () => {
    it('refuses every evidence field, and has nowhere to store one', async () => {
      const [a, b] = [await User.guest(), await User.registered()];
      const ref = await a.refTo(b);
      for (const field of ['evidence', 'attachment', 'screenshot', 'recording', 'chatLog', 'transcript', 'media']) {
        const r = await a.request('POST', '/v1/reports', { ref, category: 'scam', [field]: 'x' });
        expect(r.status, field).toBe(400);
      }
      expect(await count('SELECT 1 FROM moderation.user_reports WHERE reporter_user_id = $1', [a.userId])).toBe(0);
      const columns = await owner.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'moderation'
            AND column_name ~* '(evidence|attach|screenshot|recording|transcript|media|audio|video|snapshot|chat)'`,
      );
      expect(columns.rows).toEqual([]);
    });
  });

  describe('OD-11: guests', () => {
    it('keeps no address in a guest identity, a session or an account row', async () => {
      const guest = await User.guest();
      for (const table of ['identity.guest_sessions', 'identity.sessions', 'identity.users']) {
        expect(await count(`SELECT 1 FROM ${table} t WHERE t::text LIKE $1`, [`%${guest.ip}%`]), table).toBe(0);
      }
      const columns = await owner.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'identity'
            AND table_name IN ('guest_sessions', 'sessions', 'users')
            AND column_name ~* '(^ip|_ip|address|agent|device|fingerprint)'`,
      );
      expect(columns.rows).toEqual([]);
    });

    it('applies a sanction to the guest identity that was reported, and to nothing else', async () => {
      const [reporter, guest, other] = [await User.registered(), await User.guest(), await User.guest()];
      await reporter.report(guest, 'harassment_bullying');
      const row = await reportOf(reporter, guest);
      await boss.stepUp();
      expect(
        (
          await decide(
            boss,
            { reportId: Number(row.report_id), version: row.row_version },
            { decision: 'permanent_ban', notes: 'Abuse.' },
          )
        ).status,
      ).toBe(200);
      expect(await services.safety.isMatchmakingRestricted(other.userId)).toBe(false);
      // A new guest from the same address is a new identity: nothing links it to the sanctioned one (accepted limit).
      const again = await User.guest();
      expect(again.userId).not.toBe(guest.userId);
      expect((await again.request('POST', '/v1/reports', { ref: 'x', category: 'scam' })).status).toBe(409);
    });
  });

  describe('OD-12: self-attestation, and an accusation is not a finding', () => {
    it('refuses a suspension or a ban on a suspected-underage report without a credible finding', async () => {
      const r = await filed('suspected_underage');
      await boss.stepUp();
      for (const body of [
        { decision: 'permanent_ban', notes: 'Looks young.' },
        { decision: 'temporary_suspension', durationHours: 24, notes: 'Looks young.' },
        { decision: 'permanent_ban', notes: 'Looks young.', underageFinding: 'not_established' },
      ]) {
        expect((await decide(boss, r, body)).status, JSON.stringify(body)).toBe(400);
      }
      expect(await count('SELECT 1 FROM moderation.user_sanctions WHERE user_id = $1', [r.reported.userId])).toBe(0);
      expect((await reportOf(r.reporter, r.reported)).status).toBe('open');
    });

    it('needs the reasons in writing for a credible finding, and records the finding with the decision', async () => {
      const r = await filed('suspected_underage');
      await boss.stepUp();
      expect(
        (await decide(boss, r, { decision: 'permanent_ban', underageFinding: 'credible' })).status,
      ).toBeGreaterThanOrEqual(400);
      expect(await count('SELECT 1 FROM moderation.user_sanctions WHERE user_id = $1', [r.reported.userId])).toBe(0);
      const done = await decide(boss, r, {
        decision: 'temporary_suspension',
        durationHours: 72,
        underageFinding: 'credible',
        notes: 'The person said they are 15 in the call.',
      });
      expect(done.status).toBe(200);
      const review = await one<{ underage_finding: string }>(
        'SELECT underage_finding FROM moderation.report_reviews WHERE report_id = $1',
        [r.reportId],
      );
      expect(review.underage_finding).toBe('credible');
      const detail = await boss.request('GET', `/admin/v1/reports/${r.reportId}`);
      expect((detail.body['reviews'] as unknown as { underageFinding: string }[])[0]?.underageFinding).toBe('credible');
    });

    it('lets an unverified accusation be dismissed, escalated or warned about, and refuses a finding elsewhere', async () => {
      const dismissed = await filed('suspected_underage');
      expect((await decide(boss, dismissed, { decision: 'dismiss', underageFinding: 'not_established' })).status).toBe(
        200,
      );
      const escalated = await filed('suspected_underage');
      expect((await decide(boss, escalated, { decision: 'escalate' })).status).toBe(200);
      const warned = await filed('suspected_underage');
      expect((await decide(boss, warned, { decision: 'warning', notes: 'Please read the rules.' })).status).toBe(200);
      expect(
        await count("SELECT 1 FROM moderation.user_sanctions WHERE user_id = $1 AND sanction_type <> 'warning'", [
          dismissed.reported.userId,
        ]),
      ).toBe(0);
      const other = await filed('scam');
      expect((await decide(boss, other, { decision: 'dismiss', underageFinding: 'credible' })).status).toBe(400);
      expect((await decide(boss, other, { decision: 'dismiss', underageFinding: 'maybe' })).status).toBe(400);
    });
  });

  describe('OD-20: retention', () => {
    it('deletes a resolved report with its reviews and timeline a year after resolution, never an open or younger one', async () => {
      await drain(() => services.moderation.purgeExpired(100));
      const [old, young, open] = [await filed(), await filed(), await filed()];
      expect((await decide(boss, old, { decision: 'dismiss' })).status).toBe(200);
      expect((await decide(boss, young, { decision: 'dismiss' })).status).toBe(200);
      await age(old.reportId, 13);
      await age(young.reportId, 11);
      await owner.query(
        "UPDATE moderation.user_reports SET created_at = now() - interval '14 months' WHERE report_id = $1",
        [open.reportId],
      );
      expect(await services.moderation.purgeExpired(100)).toBeGreaterThanOrEqual(1);
      const has = (id: number) => count('SELECT 1 FROM moderation.user_reports WHERE report_id = $1', [id]);
      expect([await has(old.reportId), await has(young.reportId), await has(open.reportId)]).toEqual([0, 1, 1]);
      for (const table of ['report_reviews', 'moderation_events']) {
        expect(await count(`SELECT 1 FROM moderation.${table} WHERE report_id = $1`, [old.reportId]), table).toBe(0);
        expect(
          await count(`SELECT 1 FROM moderation.${table} WHERE report_id = $1`, [young.reportId]),
          table,
        ).toBeGreaterThan(0);
      }
    });

    it('works in bounded batches', async () => {
      await drain(() => services.moderation.purgeExpired(100));
      const made = [await filed(), await filed(), await filed()];
      for (const r of made) {
        expect((await decide(boss, r, { decision: 'dismiss' })).status).toBe(200);
        await age(r.reportId, 14);
      }
      expect(await services.moderation.purgeExpired(2)).toBe(2);
      expect(await services.moderation.purgeExpired(2)).toBe(1);
      expect(await services.moderation.purgeExpired(2)).toBe(0);
      await expect(db.query('SELECT moderation.purge_expired_moderation(0)')).rejects.toThrow();
      await expect(db.query('SELECT administration.purge_expired_audit(100000)')).rejects.toThrow();
    });

    it('keeps a sanction in effect, and deletes sanction history a year after it ended or was lifted', async () => {
      await drain(() => services.moderation.purgeExpired(100));
      const adminId = (
        await one<{ admin_id: string }>(
          'SELECT admin_id::text FROM administration.admin_users ORDER BY admin_id LIMIT 1',
        )
      ).admin_id;
      await boss.stepUp();
      const ban = await filed();
      expect((await decide(boss, ban, { decision: 'permanent_ban', notes: 'Abuse.' })).status).toBe(200);
      const ended = await filed();
      expect(
        (await decide(boss, ended, { decision: 'matchmaking_restriction', durationHours: 1, notes: 'Spam.' })).status,
      ).toBe(200);
      const recent = await filed();
      expect(
        (await decide(boss, recent, { decision: 'matchmaking_restriction', durationHours: 1, notes: 'Spam.' })).status,
      ).toBe(200);
      const lifted = await filed();
      expect((await decide(boss, lifted, { decision: 'permanent_ban', notes: 'Abuse.' })).status).toBe(200);
      for (const r of [ban, ended, recent, lifted]) await age(r.reportId, 13);
      await owner.query(
        `UPDATE moderation.user_sanctions SET created_at = now() - interval '14 months', starts_at = now() - interval '14 months',
                ends_at = now() - interval '13 months' WHERE user_id = $1`,
        [ended.reported.userId],
      );
      await owner.query(
        `UPDATE moderation.user_sanctions SET created_at = now() - interval '14 months', starts_at = now() - interval '14 months',
                ends_at = now() - interval '11 months' WHERE user_id = $1`,
        [recent.reported.userId],
      );
      await owner.query(
        `UPDATE moderation.user_sanctions SET lifted_at = now() - interval '13 months', lifted_by_admin_id = $2, lift_reason = 'Appeal.'
          WHERE user_id = $1`,
        [lifted.reported.userId, adminId],
      );
      await drain(() => services.moderation.purgeExpired(100));
      const sanctionsOf = (u: User) => count('SELECT 1 FROM moderation.user_sanctions WHERE user_id = $1', [u.userId]);
      expect(await sanctionsOf(ban.reported)).toBe(1); // in effect: never deleted
      expect(await sanctionsOf(ended.reported)).toBe(0);
      expect(await sanctionsOf(recent.reported)).toBe(1); // ended 11 months ago
      expect(await sanctionsOf(lifted.reported)).toBe(0);
      expect(
        await count('SELECT 1 FROM moderation.user_sanctions WHERE user_id = $1 AND report_id IS NULL', [
          ban.reported.userId,
        ]),
      ).toBe(1);
      expect(await services.safety.activeCount()).toBeGreaterThanOrEqual(1);
    });

    it('deletes resolved connection requests and their events after 90 days, never a pending or younger one', async () => {
      const [a, b, c, d, e, f] = [
        await User.registered(),
        await User.registered(),
        await User.registered(),
        await User.registered(),
        await User.registered(),
        await User.registered(),
      ];
      const insert = async (x: User, y: User, status: string, resolvedDaysAgo: number | null) => {
        const id = (
          await one<{ request_id: string }>(
            `INSERT INTO social.connection_requests (requester_user_id, recipient_user_id, status, created_at, expires_at, resolved_at)
             VALUES ($1, $2, $3, now() - interval '200 days', now() - interval '199 days',
                     CASE WHEN $4::int IS NULL THEN NULL ELSE now() - make_interval(days => $4::int) END)
             RETURNING request_id::text`,
            [x.userId, y.userId, status, resolvedDaysAgo],
          )
        ).request_id;
        await owner.query(
          "INSERT INTO social.connection_request_events (request_id, event_type, actor_user_id) VALUES ($1, 'created', $2)",
          [id, x.userId],
        );
        return id;
      };
      const [old, young, pending] = [
        await insert(a, b, 'declined', 91),
        await insert(c, d, 'accepted', 89),
        await insert(e, f, 'pending', null),
      ];
      expect(await services.requests.purgeResolved(90, 100)).toBeGreaterThanOrEqual(1);
      const has = (id: string) => count('SELECT 1 FROM social.connection_requests WHERE request_id = $1', [id]);
      expect([await has(old), await has(young), await has(pending)]).toEqual([0, 1, 1]);
      expect(await count('SELECT 1 FROM social.connection_request_events WHERE request_id = $1', [old])).toBe(0);
      expect(await count('SELECT 1 FROM social.connection_request_events WHERE request_id = $1', [young])).toBe(1);
    });

    it('deletes audit entries only after two years, only through the function, and keeps the chain intact', async () => {
      const staffRow = (
        await one<{ admin_id: string }>(
          'SELECT admin_id::text FROM administration.admin_users ORDER BY admin_id LIMIT 1',
        )
      ).admin_id;
      await expect(db.query('DELETE FROM administration.admin_audit_logs WHERE occurred_at < now()')).rejects.toThrow();
      const seed = (when: string) =>
        owner.query(
          `INSERT INTO administration.admin_audit_logs (occurred_at, actor_admin_id, action, outcome, entry_hash)
           VALUES (now() - $1::interval, $2, 'retention.test', 'allowed', '\\x00') RETURNING audit_id::text`,
          [when, staffRow],
        );
      const [expired, young] = [(await seed('3 years')).rows[0], (await seed('23 months')).rows[0]] as {
        audit_id: string;
      }[];
      // Nobody can edit an entry, and an entry under two years old cannot be deleted by anyone, the owner included.
      await expect(
        owner.query("UPDATE administration.admin_audit_logs SET action = 'x' WHERE audit_id = $1", [expired!.audit_id]),
      ).rejects.toThrow();
      await expect(
        owner.query('DELETE FROM administration.admin_audit_logs WHERE audit_id = $1', [young!.audit_id]),
      ).rejects.toThrow();
      await expect(owner.query('TRUNCATE administration.admin_audit_logs CASCADE')).rejects.toThrow();
      expect(await purgeExpiredAudit(db, 100)).toBe(1);
      expect(
        await count('SELECT 1 FROM administration.admin_audit_logs WHERE audit_id = $1', [expired!.audit_id]),
      ).toBe(0);
      expect(await count('SELECT 1 FROM administration.admin_audit_logs WHERE audit_id = $1', [young!.audit_id])).toBe(
        1,
      );
      expect(await purgeExpiredAudit(db, 100)).toBe(0);
      // Remove the seeded rows so the chain of real entries is as it was (the trigger lets the owner delete none of them
      // while they are young, so age the seed first through the trigger switch used by the tamper test).
      await owner.query('ALTER TABLE administration.admin_audit_logs DISABLE TRIGGER USER');
      await owner.query('DELETE FROM administration.admin_audit_logs WHERE audit_id = $1', [young!.audit_id]);
      await owner.query('ALTER TABLE administration.admin_audit_logs ENABLE TRIGGER USER');
      expect((await verifyChain(db)).brokenAt).toBeNull();
    });

    it('deletes metric hours older than 12 months, bounded, and nothing newer', async () => {
      const hour = (months: number) =>
        `(date_trunc('hour', (now() - interval '${months} months') AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
      await owner.query(
        `INSERT INTO administration.metrics_hourly (hour, metric, value) VALUES
           (${hour(13)}, 'calls_started', 1), (${hour(14)}, 'calls_started', 1), (${hour(11)}, 'calls_started', 1)`,
      );
      expect(await services.aggregateMetrics.purgeExpired(1)).toBe(1);
      expect(await services.aggregateMetrics.purgeExpired(10)).toBe(1);
      expect(await services.aggregateMetrics.purgeExpired(10)).toBe(0);
      expect(await count(`SELECT 1 FROM administration.metrics_hourly WHERE hour = ${hour(11)}`)).toBe(1);
      await owner.query(`DELETE FROM administration.metrics_hourly WHERE hour = ${hour(11)}`);
    });
  });

  describe('OD-29: aggregate analytics', () => {
    const analytics = async (staff: Staff, period = 'day') =>
      staff.request('GET', `/admin/v1/analytics?period=${period}`);
    const total = async (metric: string) =>
      Number(
        (
          await one<{ n: string }>(
            'SELECT COALESCE(sum(value), 0)::text AS n FROM administration.metrics_hourly WHERE metric = $1',
            [metric],
          )
        ).n,
      );

    it('counts calls from the live counters into durable hours, and reports the right totals and average', async () => {
      const before = {
        started: await total('calls_started'),
        done: await total('calls_completed'),
        secs: await total('call_seconds'),
      };
      services.stats.count('calls_started');
      services.stats.count('calls_started');
      services.stats.count('calls_started');
      services.stats.count('calls_completed');
      services.stats.count('calls_completed');
      services.stats.add('call_seconds', 100);
      services.stats.add('call_seconds', 50);
      services.stats.count('calls_failed');
      await eventually(
        async () => {
          await services.aggregateMetrics.rollup();
          return (await total('calls_started')) - before.started;
        },
        (n) => n >= 3,
      );
      expect((await total('calls_completed')) - before.done).toBe(2);
      expect((await total('call_seconds')) - before.secs).toBe(150);
      await services.aggregateMetrics.samplePeak(7);
      const r = await analytics(boss);
      expect(r.status).toBe(200);
      const totals = r.body['totals'] as unknown as Record<string, number | null>;
      expect(totals['callsStarted']).toBe(await total('calls_started'));
      expect(totals['callsCompleted']).toBe(await total('calls_completed'));
      expect(totals['averageCallSeconds']).toBe(
        Math.round((await total('call_seconds')) / (await total('calls_completed'))),
      );
      const series = r.body['series'] as unknown as { peakOnline: number | null }[];
      expect(series.some((s) => s.peakOnline !== null && s.peakOnline >= 7)).toBe(true);
    });

    it('serves day, week and month series, and refuses anything else', async () => {
      for (const p of ['day', 'week', 'month']) {
        const r = await analytics(boss, p);
        expect(r.status, p).toBe(200);
        expect(r.body['period']).toBe(p);
        expect(Array.isArray(r.body['series'])).toBe(true);
      }
      expect((await analytics(boss, 'hour')).status).toBe(400);
    });

    it('withholds counts of people from one to four, and shows no figure about one person', async () => {
      const r = await analytics(boss, 'month');
      expect(r.body['minimumGroup']).toBe(5);
      const people = (v: unknown) => v === null || v === 0 || (typeof v === 'number' && v >= 5);
      const totals = r.body['totals'] as unknown as Record<string, number | null>;
      expect(people(r.body['activeSanctions']), 'activeSanctions').toBe(true);
      for (const k of ['registrations', 'reports', 'moderationActions', 'sanctionsIssued'])
        expect(people(totals[k]), k).toBe(true);
      const series = r.body['series'] as unknown as Record<string, number | null>[];
      for (const s of series)
        for (const k of ['registrations', 'reports', 'moderationActions', 'sanctionsIssued'])
          expect(people(s[k]), k).toBe(true);
      for (const v of Object.values(r.body['reportsByCategory'] as unknown as Record<string, unknown>))
        expect(people(v)).toBe(true);
    });

    it('contains no user, session, call, address, name or content: only counts, dates and rates', async () => {
      const r = await analytics(boss, 'month');
      expect(Object.keys(r.body).sort()).toEqual(
        [
          'accounts',
          'activeSanctions',
          'from',
          'minimumGroup',
          'period',
          'rates',
          'reportsByCategory',
          'series',
          'totals',
        ].sort(),
      );
      const text = JSON.stringify(r.body);
      expect(text).not.toMatch(/ARIL|@|userId|username|matchId|callId|sessionId|email|description|notes|ip"/i);
      for (const s of r.body['series'] as unknown as Record<string, unknown>[]) {
        expect(Object.keys(s).sort()).toEqual(
          [
            'averageCallSeconds',
            'bucket',
            'callsCompleted',
            'callsEndedBeforeConnecting',
            'callsStarted',
            'moderationActions',
            'peakOnline',
            'peopleMatched',
            'registrations',
            'reports',
            'sanctionsIssued',
            'searches',
          ].sort(),
        );
      }
      const columns = await owner.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'administration' AND table_name = 'metrics_hourly'",
      );
      expect(columns.rows.map((c) => c.column_name).sort()).toEqual(['hour', 'metric', 'value']);
    });

    it('is shown only to staff with the analytics permission, and the view is audited', async () => {
      const me = await boss.request('GET', '/admin/v1/staff');
      const list = me.body['staff'] as unknown as { adminId: number; login: string; permissions: Permission[] }[];
      const target = list.find((s) => s.login === 'mod.one')!;
      await boss.stepUp();
      const patch = (permissions: string[]) =>
        boss.request('PATCH', `/admin/v1/staff/${target.adminId}`, { permissions });
      expect((await patch(['overview.view'])).status).toBe(200);
      const limited = await Staff.signedIn('mod.one');
      expect((await analytics(limited)).status).toBe(403);
      expect((await patch(target.permissions)).status).toBe(200);
      mod = await Staff.signedIn('mod.one');
      expect((await analytics(mod)).status).toBe(200);
      expect(await auditRows('analytics.view', 'denied')).toBeGreaterThanOrEqual(1);
      expect(await auditRows('analytics.view', 'allowed')).toBeGreaterThanOrEqual(1);
      expect((await new Staff('nobody').request('GET', '/admin/v1/analytics')).status).toBe(401);
    });
  });

  describe('OD-32: keywords', () => {
    it('refuses control characters and bad lists on the server, with the same field error as the client', async () => {
      const u = await User.registered();
      const patch = (keywords: unknown) => u.request('PATCH', '/v1/profile', { keywords });
      for (const bad of [
        ['a\tb'],
        ['jazz\n'],
        ['a\u200Bb'],
        [''],
        ['x'.repeat(31)],
        Array.from({ length: 11 }, (_, i) => `k${i}`),
        ['Chess', 'chess'],
        ['caf\u00e9', 'CAFE\u0301'],
      ]) {
        const r = await patch(bad);
        expect(r.status, JSON.stringify(bad)).toBe(400);
        expect(Object.keys((r.body['fields'] ?? {}) as object)).toEqual(['keywords']);
      }
    });

    it('stores trimmed, space-collapsed, NFC keywords that keep their case for display', async () => {
      const u = await User.registered();
      const r = await u.request('PATCH', '/v1/profile', {
        keywords: ['  Jazz   Music ', 'cafe\u0301', '\u{1F600}'.repeat(30)],
      });
      expect(r.status).toBe(200);
      const rows = await owner.query<{ keyword_display: string; keyword_normalized: string }>(
        'SELECT keyword_display, keyword_normalized FROM profiles.user_keywords WHERE user_id = $1 ORDER BY keyword_display',
        [u.userId],
      );
      expect(rows.rows.map((k) => k.keyword_display)).toContain('Jazz Music');
      expect(rows.rows.map((k) => k.keyword_display)).toContain('caf\u00e9');
      expect(rows.rows.map((k) => k.keyword_normalized)).toContain('jazz music');
    });

    it('limits how often the list can be changed', async () => {
      const u = await User.registered();
      const statuses: number[] = [];
      for (let i = 0; i < 22; i += 1)
        statuses.push((await u.request('PATCH', '/v1/profile', { keywords: [`k${i}`] })).status);
      expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
      expect(statuses.slice(20)).toEqual([429, 429]);
      // Other profile changes are not held back by it.
      expect((await u.request('PATCH', '/v1/profile', { matchmaking: {} })).status).not.toBe(429);
    });
  });
});

describe('permission matrix, route by route (closure review)', () => {
  type Call = readonly [Method, string, unknown?];
  const newStaff = { login: 'x.y', displayName: 'X', password: 'a-long-enough-password-1' };
  const calls: readonly Call[] = [
    ['GET', '/admin/v1/monitoring'],
    ['GET', '/admin/v1/analytics'],
    ['GET', '/admin/v1/reports'],
    ['GET', '/admin/v1/reports/1'],
    ['POST', '/admin/v1/reports/1/claim', { version: 1 }],
    ['POST', '/admin/v1/reports/1/decision', { version: 1, decision: 'dismiss' }],
    ['POST', '/admin/v1/users/1/sanctions', { type: 'warning', reason: 'x' }],
    ['GET', '/admin/v1/sanctions'],
    ['POST', '/admin/v1/sanctions/1/lift', { reason: 'x' }],
    ['GET', '/admin/v1/users?q=abc'],
    ['GET', '/admin/v1/users/1'],
    ['POST', '/admin/v1/users/1/restore', { reason: 'x' }],
    ['POST', '/admin/v1/users/1/delete', { reason: 'x' }],
    ['GET', '/admin/v1/config'],
    ['GET', '/admin/v1/config/features/history'],
    ['GET', '/admin/v1/audit'],
    ['GET', '/admin/v1/audit/verify'],
    ['GET', '/admin/v1/staff'],
    ['POST', '/admin/v1/departments', { code: 'zz-team', name: 'ZZ Team' }],
    ['POST', '/admin/v1/staff', newStaff],
    ['PATCH', '/admin/v1/staff/1', { status: 'active' }],
    ...(['features', 'safety', 'keywords', 'announcement', 'matching', 'product', 'limits'] as const).map(
      (key): Call => ['PUT', `/admin/v1/config/${key}`, { expectedVersion: 0, value: {}, reason: 'x' }],
    ),
  ];

  it('refuses every operation to staff who hold only the overview permission', async () => {
    const list = (await boss.request('GET', '/admin/v1/staff')).body['staff'] as unknown as {
      adminId: number;
      login: string;
      permissions: Permission[];
    }[];
    const target = list.find((s) => s.login === 'mod.one')!;
    await boss.stepUp();
    const patch = (permissions: string[]) =>
      boss.request('PATCH', `/admin/v1/staff/${target.adminId}`, { permissions });
    expect((await patch(['overview.view'])).status).toBe(200);
    try {
      const limited = await Staff.signedIn('mod.one');
      expect((await limited.request('GET', '/admin/v1/overview')).status).toBe(200);
      for (const [method, url, body] of calls) {
        expect((await limited.request(method, url, body)).status, `${method} ${url}`).toBe(403);
      }
    } finally {
      expect((await patch(target.permissions)).status).toBe(200);
      mod = await Staff.signedIn('mod.one');
    }
  });

  it('keeps privileged operations from ordinary staff who hold every permission that can be granted', async () => {
    const superOnly: readonly Call[] = [
      ['POST', '/admin/v1/users/1/delete', { reason: 'x' }],
      ['GET', '/admin/v1/staff'],
      ['POST', '/admin/v1/staff', newStaff],
      ['PATCH', '/admin/v1/staff/1', { status: 'disabled' }],
      ['PUT', '/admin/v1/config/safety', { expectedVersion: 0, value: {}, reason: 'x' }],
      ['PUT', '/admin/v1/config/keywords', { expectedVersion: 0, value: {}, reason: 'x' }],
    ];
    for (const [method, url, body] of superOnly) {
      expect((await mod.request(method, url, body)).status, `${method} ${url}`).toBe(403);
    }
    const someone = await User.registered();
    const detail = await mod.request('GET', `/admin/v1/users/${someone.userId}`);
    expect(detail.status).toBe(200);
    expect((detail.body['user'] as unknown as { email: string | null }).email).toBeNull();
  });

  it('shows a deleted audit entry to the chain check even when the table owner switches the trigger off', async () => {
    for (let i = 0; i < 2; i += 1) {
      await db.transaction((tx) => appendAudit(tx, { actorAdminId: null, action: 'matrix.test', outcome: 'allowed' }));
    }
    const ids = (
      await owner.query<{ audit_id: string }>(
        "SELECT audit_id::text FROM administration.admin_audit_logs WHERE action = 'matrix.test' ORDER BY audit_id",
      )
    ).rows.map((r) => r.audit_id);
    expect(ids).toHaveLength(2);
    const saved = await one<Record<string, unknown>>(
      'SELECT * FROM administration.admin_audit_logs WHERE audit_id = $1',
      [ids[0]],
    );
    const triggers = (on: boolean) =>
      owner.query(`ALTER TABLE administration.admin_audit_logs ${on ? 'ENABLE' : 'DISABLE'} TRIGGER USER`);
    await triggers(false);
    await owner.query('DELETE FROM administration.admin_audit_logs WHERE audit_id = $1', [ids[0]]);
    await triggers(true);
    expect((await verifyChain(db)).brokenAt).toBe(Number(ids[1]));
    await triggers(false);
    await owner.query(
      `INSERT INTO administration.admin_audit_logs (audit_id, occurred_at, actor_admin_id, action, outcome, target_kind,
                target_id, reason, before_state, after_state, request_id, previous_hash, entry_hash)
       OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        saved['audit_id'],
        saved['occurred_at'],
        saved['actor_admin_id'],
        saved['action'],
        saved['outcome'],
        saved['target_kind'],
        saved['target_id'],
        saved['reason'],
        saved['before_state'] === null ? null : JSON.stringify(saved['before_state']),
        saved['after_state'] === null ? null : JSON.stringify(saved['after_state']),
        saved['request_id'],
        saved['previous_hash'],
        saved['entry_hash'],
      ],
    );
    await triggers(true);
    expect((await verifyChain(db)).brokenAt).toBeNull();
  });
});

describe('owner decisions of 2026-12-22, second set (OD-18 founders and departments, OD-19 purge)', () => {
  const versionOf = async (who: Staff, key: string) =>
    (
      (await who.request('GET', '/admin/v1/config')).body['entries'] as unknown as { key: string; version: number }[]
    ).find((e) => e.key === key)!.version;
  const valueOf = async (who: Staff, key: string) =>
    (
      (await who.request('GET', '/admin/v1/config')).body['entries'] as unknown as { key: string; value: unknown }[]
    ).find((e) => e.key === key)!.value;
  const staffList = async (who: Staff) =>
    (await who.request('GET', '/admin/v1/staff')).body['staff'] as unknown as {
      adminId: number;
      login: string;
      role: string;
      permissions: string[];
      departments: string[];
    }[];

  describe('OD-18: all three founders are unrestricted, ordinary staff are not', () => {
    it('gives the Super Admin and both co-founder Admins every permission, and an ordinary member the default', async () => {
      const list = await staffList(boss);
      const all = [...PERMISSIONS].sort();
      expect(list.find((s) => s.login === 'boss')!.permissions.sort()).toEqual(all);
      expect(list.find((s) => s.login === 'founder.two')!.permissions.sort()).toEqual(all);
      const ordinary = list.find((s) => s.login === 'mod.one')!;
      expect(ordinary.permissions).not.toContain('staff.manage');
      expect(ordinary.permissions).not.toContain('users.delete');
      expect(ordinary.permissions.length).toBe(14);
    });

    it('lets a co-founder Admin do everything the Super Admin can, with step-up, and audits it', async () => {
      const founder = await Staff.signedIn('founder.two');
      const victim = await User.registered();
      // sees contact details
      const seen = await founder.request('GET', `/admin/v1/users/${victim.userId}`);
      expect((seen.body['user'] as unknown as { email: string | null }).email).toBe(victim.email);
      // every configuration key, including the safety ones, needs step-up first
      expect(
        (
          await founder.request('PUT', '/admin/v1/config/safety', {
            expectedVersion: await versionOf(founder, 'safety'),
            value: await valueOf(founder, 'safety'),
            reason: 'x',
          })
        ).body,
      ).toMatchObject({ error: 'step_up_required' });
      await founder.stepUp();
      for (const key of ['matching', 'features', 'product', 'limits', 'safety', 'keywords', 'announcement']) {
        const put = await founder.request('PUT', `/admin/v1/config/${key}`, {
          expectedVersion: await versionOf(founder, key),
          value: await valueOf(founder, key),
          reason: 'founder check',
        });
        expect(put.status, key).toBe(200);
      }
      // staff management, with permissions, and the audit log
      const made = await founder.request('POST', '/admin/v1/staff', {
        login: 'hr.lead',
        displayName: 'HR Lead',
        password: STAFF_PASSWORD,
        departments: ['hr'],
      });
      expect(made.status).toBe(200);
      const id = made.body['adminId'] as unknown as number;
      const before = await auditRows('staff.update', 'allowed');
      expect(
        (await founder.request('PATCH', `/admin/v1/staff/${id}`, { permissions: ['overview.view', 'reports.view'] }))
          .status,
      ).toBe(200);
      expect(await auditRows('staff.update', 'allowed')).toBe(before + 1);
      expect((await founder.request('PATCH', `/admin/v1/staff/${id}`, { status: 'disabled' })).status).toBe(200);
      expect((await founder.request('GET', '/admin/v1/audit/verify')).status).toBe(200);
      // permanent deletion
      expect(
        (await founder.request('POST', `/admin/v1/users/${victim.userId}/delete`, { reason: 'Founder order' })).status,
      ).toBe(204);
      expect(
        (
          await one<{ account_status: string }>('SELECT account_status FROM identity.users WHERE user_id = $1', [
            victim.userId,
          ])
        ).account_status,
      ).toBe('purged');
      expect(await auditRows('user.force_delete', 'allowed')).toBeGreaterThanOrEqual(1);
    });

    it('never lets an Admin disable the Super Admin, grant staff.manage, or lose their own staff.manage by editing the rest', async () => {
      const founder = await Staff.signedIn('founder.two');
      await founder.stepUp();
      const list = await staffList(founder);
      const superId = list.find((s) => s.login === 'boss')!.adminId;
      const selfId = list.find((s) => s.login === 'founder.two')!.adminId;
      const ordinaryId = list.find((s) => s.login === 'mod.one')!.adminId;
      expect((await founder.request('PATCH', `/admin/v1/staff/${superId}`, { status: 'disabled' })).status).toBe(409);
      expect(
        (await founder.request('PATCH', `/admin/v1/staff/${ordinaryId}`, { permissions: ['staff.manage'] })).status,
      ).toBe(400);
      expect(
        (await founder.request('PATCH', `/admin/v1/staff/${ordinaryId}`, { permissions: ['no.such'] })).status,
      ).toBe(400);
      const rest = PERMISSIONS.filter((p) => p !== 'staff.manage');
      expect(
        (await founder.request('PATCH', `/admin/v1/staff/${selfId}`, { permissions: ['overview.view'] })).status,
      ).toBe(200);
      // A change of rights ends the person's sessions (existing behaviour): sign in again, as the person would.
      expect((await founder.request('GET', '/admin/v1/overview')).status).toBe(401);
      const again = await Staff.signedIn('founder.two');
      await again.stepUp();
      const after = (await staffList(again)).find((s) => s.login === 'founder.two')!;
      expect(after.permissions.sort()).toEqual(['overview.view', 'staff.manage']);
      expect((await again.request('PATCH', `/admin/v1/staff/${selfId}`, { permissions: [...rest] })).status).toBe(200);
      const restored = await Staff.signedIn('founder.two');
      expect((await staffList(restored)).find((s) => s.login === 'founder.two')!.permissions.sort()).toEqual(
        [...PERMISSIONS].sort(),
      );
    });

    it('still refuses ordinary staff and strangers every privileged route', async () => {
      const privileged: readonly [Method, string, unknown?][] = [
        ['GET', '/admin/v1/staff'],
        ['POST', '/admin/v1/departments', { code: 'legal-x', name: 'Legal X' }],
        ['POST', '/admin/v1/users/1/delete', { reason: 'x' }],
        ['PUT', '/admin/v1/config/keywords', { expectedVersion: 0, value: {}, reason: 'x' }],
      ];
      for (const [method, url, body] of privileged) {
        expect((await mod.request(method, url, body)).status, url).toBe(403);
        expect((await new Staff('nobody').request(method, url, body)).status, url).toBe(401);
      }
    });
  });

  describe('OD-18: departments set a default focus and never limit access', () => {
    it('seeds the ten departments, and tells each person their default focus', async () => {
      const founder = await Staff.signedIn('founder.two');
      const names = (
        (await founder.request('GET', '/admin/v1/departments')).body['departments'] as unknown as { code: string }[]
      ).map((d) => d.code);
      for (const code of [
        'full-stack',
        'ai',
        'web-design',
        'backend',
        'system-design',
        'support',
        'business-development',
        'hr',
        'social-media',
        'planning',
      ]) {
        expect(names).toContain(code);
      }
      const me = await founder.request('GET', '/admin/v1/session');
      expect(me.body['departments']).toEqual(['backend', 'system-design']);
      expect((await boss.request('GET', '/admin/v1/session')).body['departments']).toEqual([]); // platform-wide
      expect((await mod.request('GET', '/admin/v1/session')).body['departments']).toEqual(['support']);
    });

    it("is not an access boundary: a backend co-founder acts in every other department's area", async () => {
      const founder = await Staff.signedIn('founder.two');
      for (const url of [
        '/admin/v1/reports',
        '/admin/v1/monitoring',
        '/admin/v1/analytics',
        '/admin/v1/audit',
        '/admin/v1/config',
        '/admin/v1/staff',
        '/admin/v1/sanctions',
      ]) {
        expect((await founder.request('GET', url)).status, url).toBe(200);
      }
    });

    it('creates and assigns departments with step-up and audit, refusing bad codes, duplicates and unknown ones', async () => {
      const founder = await Staff.signedIn('founder.two');
      const body = { code: 'legal', name: 'Legal' };
      expect((await founder.request('POST', '/admin/v1/departments', body)).body).toMatchObject({
        error: 'step_up_required',
      });
      await founder.stepUp();
      expect((await founder.request('POST', '/admin/v1/departments', body)).status).toBeLessThan(300);
      expect((await founder.request('POST', '/admin/v1/departments', body)).status).toBe(409);
      expect((await founder.request('POST', '/admin/v1/departments', { code: 'Bad Code', name: 'x' })).status).toBe(
        400,
      );
      expect(await auditRows('department.create', 'allowed')).toBe(1);
      const id = (await staffList(founder)).find((s) => s.login === 'mod.one')!.adminId;
      expect(
        (await founder.request('PATCH', `/admin/v1/staff/${id}`, { departments: ['support', 'legal'] })).status,
      ).toBe(200);
      expect((await staffList(founder)).find((s) => s.login === 'mod.one')!.departments).toEqual(['support', 'legal']);
      expect((await founder.request('PATCH', `/admin/v1/staff/${id}`, { departments: ['nope'] })).status).toBe(400);
      // moving someone between departments never changes what they may do
      const permissions = (await staffList(founder)).find((s) => s.login === 'mod.one')!.permissions;
      expect(permissions.length).toBe(14);
    });
  });

  describe('OD-19: at the purge, blocks go and reports stay, with the reporter anonymized', () => {
    const makeDue = (userId: number) =>
      owner.query(
        `UPDATE identity.users SET deletion_requested_at = now() - interval '30 days', purge_after = now() WHERE user_id = $1`,
        [userId],
      );
    async function scene() {
      const [leaver, p1, p2, p3] = [
        await User.registered(),
        await User.registered(),
        await User.registered(),
        await User.registered(),
      ];
      expect((await leaver.report(p1, 'harassment_bullying', 'they were rude')).status).toBe(202); // filed BY the leaver
      expect((await p2.report(leaver, 'scam')).status).toBe(202); // filed ABOUT the leaver
      expect((await leaver.request('POST', '/v1/blocked', { ref: await leaver.refTo(p1) })).status).toBeLessThan(300);
      expect((await p2.request('POST', '/v1/blocked', { ref: await p2.refTo(leaver) })).status).toBeLessThan(300);
      expect((await p1.request('POST', '/v1/blocked', { ref: await p1.refTo(p3) })).status).toBeLessThan(300);
      const by = await reportOf(leaver, p1);
      const about = await reportOf(p2, leaver);
      expect(
        (await boss.request('POST', `/admin/v1/reports/${by.report_id}/claim`, { version: by.row_version })).status,
      ).toBe(204);
      expect((await leaver.request('POST', '/v1/account/delete', { password: PASSWORD })).status).toBe(200);
      await makeDue(leaver.userId);
      expect(await services.identity.purgeDueAccounts(50, services.lifecycleHooks)).toContain(leaver.userId);
      return { leaver, p1, p2, p3, by: Number(by.report_id), about: Number(about.report_id) };
    }

    it('deletes blocks in both directions and keeps blocks between other people', async () => {
      const t = await scene();
      expect(
        await count('SELECT 1 FROM social.blocked_users WHERE blocker_user_id = $1 OR blocked_user_id = $1', [
          t.leaver.userId,
        ]),
      ).toBe(0);
      expect(
        await count('SELECT 1 FROM social.blocked_users WHERE blocker_user_id = $1 AND blocked_user_id = $2', [
          t.p1.userId,
          t.p3.userId,
        ]),
      ).toBe(1);
    });

    it('keeps reports filed by the purged person, without naming them, and keeps them reviewable', async () => {
      const t = await scene();
      const row = await one<{
        reporter_user_id: string | null;
        reporter_anonymized_at: Date | null;
        description: string | null;
        status: string;
      }>(
        'SELECT reporter_user_id::text, reporter_anonymized_at, description, status FROM moderation.user_reports WHERE report_id = $1',
        [t.by],
      );
      expect(row.reporter_user_id).toBeNull();
      expect(row.reporter_anonymized_at).not.toBeNull();
      expect(row.description).toBe('they were rude'); // the text about someone else's conduct stays
      expect(row.status).toBe('in_review');
      const detail = await boss.request('GET', `/admin/v1/reports/${t.by}`);
      expect(detail.status).toBe(200);
      const report = detail.body['report'] as unknown as { reporter: unknown; reported: { userId: number } };
      expect(report.reporter).toBeNull();
      expect(report.reported.userId).toBe(t.p1.userId);
      expect(detail.body['reportsFiledByReporter']).toBe(0);
      const version = (
        await one<{ row_version: number }>('SELECT row_version FROM moderation.user_reports WHERE report_id = $1', [
          t.by,
        ])
      ).row_version;
      expect(
        (await boss.request('POST', `/admin/v1/reports/${t.by}/decision`, { version, decision: 'dismiss' })).status,
      ).toBe(200);
      expect(JSON.stringify(detail.body)).not.toContain(t.leaver.email);
    });

    it('keeps reports about the purged person on the retired identity, with no name or e-mail anywhere', async () => {
      const t = await scene();
      const row = await one<{ reporter_user_id: string; reported_user_id: string }>(
        'SELECT reporter_user_id::text, reported_user_id::text FROM moderation.user_reports WHERE report_id = $1',
        [t.about],
      );
      expect(Number(row.reported_user_id)).toBe(t.leaver.userId);
      expect(Number(row.reporter_user_id)).toBe(t.p2.userId); // an active reporter is untouched
      const detail = await boss.request('GET', `/admin/v1/reports/${t.about}`);
      expect(detail.status).toBe(200);
      const text = JSON.stringify(detail.body);
      expect(text).not.toContain(t.leaver.email);
      expect(text).not.toContain(t.leaver.username);
      expect(await count('SELECT 1 FROM identity.credentials WHERE user_id = $1', [t.leaver.userId])).toBe(0);
      expect(await count('SELECT 1 FROM profiles.user_profiles WHERE user_id = $1', [t.leaver.userId])).toBe(0);
      expect(
        (
          await one<{ account_status: string }>('SELECT account_status FROM identity.users WHERE user_id = $1', [
            t.leaver.userId,
          ])
        ).account_status,
      ).toBe('purged');
    });

    it('keeps every foreign key intact, and the OD-20 schedule still removes the retained reports a year after they close', async () => {
      const t = await scene();
      const orphans = await count(
        `SELECT 1 FROM moderation.user_reports r
          WHERE NOT EXISTS (SELECT 1 FROM identity.users u WHERE u.user_id = r.reported_user_id)
             OR (r.reporter_user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM identity.users u WHERE u.user_id = r.reporter_user_id))`,
      );
      expect(orphans).toBe(0);
      for (const id of [t.by, t.about]) {
        const v = (
          await one<{ row_version: number }>('SELECT row_version FROM moderation.user_reports WHERE report_id = $1', [
            id,
          ])
        ).row_version;
        expect(
          (await boss.request('POST', `/admin/v1/reports/${id}/decision`, { version: v, decision: 'dismiss' })).status,
        ).toBe(200);
        await owner.query(
          `UPDATE moderation.user_reports SET created_at = now() - interval '14 months', closed_at = now() - interval '13 months' WHERE report_id = $1`,
          [id],
        );
      }
      for (let i = 0; i < 20 && (await services.moderation.purgeExpired(100)) > 0; i += 1);
      expect(
        await count('SELECT 1 FROM moderation.user_reports WHERE report_id = ANY ($1::bigint[])', [[t.by, t.about]]),
      ).toBe(0);
    });

    it('does nothing to a report whose reporter is still active, and a repeat purge changes nothing', async () => {
      const t = await scene();
      expect(
        await count('SELECT 1 FROM moderation.user_reports WHERE report_id = $1 AND reporter_user_id IS NOT NULL', [
          t.about,
        ]),
      ).toBe(1);
      expect(await services.identity.purgeDueAccounts(50, services.lifecycleHooks)).not.toContain(t.leaver.userId);
      expect(
        await count('SELECT 1 FROM moderation.user_reports WHERE report_id = $1 AND reporter_user_id IS NULL', [t.by]),
      ).toBe(1);
    });
  });
});
