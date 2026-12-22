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
    const person = (login: string, role: 'super_admin' | 'admin') => ({
      login,
      displayName: login,
      password: STAFF_PASSWORD,
      role,
    });
    await expect(staffService.bootstrap([person('nobody', 'admin')])).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      staffService.bootstrap([person('a.one', 'super_admin'), person('a.two', 'super_admin')]),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      staffService.bootstrap([{ ...person('weak', 'super_admin'), password: 'password123' }]),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(await count('SELECT 1 FROM administration.admin_users')).toBe(0);

    const made = await staffService.bootstrap([person('mod.one', 'admin'), person('boss', 'super_admin')]);
    expect(made.map((m) => m.login)).toEqual(['boss', 'mod.one']);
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
  it('keeps Super Admin operations from an Admin and records each refusal', async () => {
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

  it('finds users for permitted staff only and shows contact data to the Super Admin only', async () => {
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

  it('restores a pending deletion and permanently deletes on a Super Admin order', async () => {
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
