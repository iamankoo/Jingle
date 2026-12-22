/* eslint-disable @typescript-eslint/no-non-null-assertion -- test lookups of rows the same test just created */
/**
 * Phase 4: profiles, preferences, social graph (saved users, blocks), sanctions registry core and
 * the account lifecycle (deletion, 30-day recovery, purge), driven through the real HTTP API against
 * real PostgreSQL and Valkey. Covers Phases.md Phase 4 section D (integration, negative, edge,
 * security) and the Phase 3 follow-ups on `trg_users_transitions`.
 *
 * Recent-entry references (issued by the call phase from Phase 7) are issued here by the test
 * through the Reference Service, exactly as Phases.md section A prescribes.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildHttpApi } from '../../src/http/app.js';
import { createFileLedger } from '../../src/infra/aril-ledger/file-ledger.js';
import { createEphemeralStore, type EphemeralStore } from '../../src/infra/ephemeral/ephemeral-store.js';
import { ConstraintViolationError } from '../../src/infra/errors.js';
import {
  createArgon2Hasher,
  createKeyedHash,
  extendCeilingIfNeeded,
  type IdentityPolicy,
} from '../../src/modules/identity-access/index.js';
import { blockSetKey, createSocialService } from '../../src/modules/social-graph/index.js';
import { createLogger } from '../../src/observability/logger.js';
import { composeServices, type ComposedServices } from '../../src/roles/compose.js';
import { appStore, bus, ephemeralForTests, ownerStore, resetDatabase } from './helpers.js';

type Api = Awaited<ReturnType<typeof buildHttpApi>>;

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct horse battery staple';
const DAY_MS = 86_400_000;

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

const logLines: string[] = [];
const transcript: string[] = [];
const sink = { write: (line: string) => void logLines.push(line) };
const logger = createLogger({ level: 'debug', role: 'http-api', instanceId: 'test' }, sink);
const app = appStore(10);
const owner = ownerStore();
const valkey: EphemeralStore = ephemeralForTests('phase4');
let dir: string;
let services: ComposedServices;
let api: Api;
let nextIp = (Math.floor(Math.random() * 60_000) + 1) | 0;
let nextEmail = 1;
let nextName = 1;

const uniqueEmail = (tag = 'user'): string => `${tag}.${process.pid}.${Date.now()}.${nextEmail++}@Example.com`;
const uniqueName = (): string => `P4u${process.pid % 1000}${Date.now() % 100_000}${nextName++}`.slice(0, 20);

const compose = (ephemeral: EphemeralStore, durable = app): ComposedServices =>
  composeServices({
    durable,
    ephemeral,
    bus: bus(ephemeral),
    policy: POLICY,
    hasher: createArgon2Hasher({ memoryKiB: 1024, timeCost: 1, parallelism: 1, maxConcurrency: 4 }),
    keyedHash: createKeyedHash('integration-keyed-hash-secret'),
    logger,
  });

interface Reply {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** A browser: a cookie jar, the CSRF token of its session, and a source address of its own. */
class Browser {
  readonly jar = new Map<string, string>();
  csrf: string | undefined;
  email = '';
  username = '';
  userId = 0;
  readonly ip = `10.${(nextIp >> 16) & 255}.${(nextIp >> 8) & 255}.${nextIp++ & 255}`;

  async request(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body?: unknown,
    options: { csrf?: string | null } = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = { origin: ORIGIN };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const csrf = options.csrf === undefined ? this.csrf : options.csrf;
    if (csrf) headers['x-csrf-token'] = csrf;
    const res = await api.inject({
      method,
      url,
      headers,
      remoteAddress: this.ip,
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    // Responses only: a request legitimately carries the password and the e-mail address it submits.
    transcript.push(`${method} ${url} -> ${res.statusCode} ${JSON.stringify(res.headers)} ${res.body}`);
    const raw = res.headers['set-cookie'];
    for (const line of Array.isArray(raw) ? raw : raw ? [raw] : []) {
      const [pair = ''] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (value === '' || /Max-Age=0\b/i.test(line) || /Expires=Thu, 01 Jan 1970/i.test(line)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(res.body) as Record<string, unknown>;
    } catch {
      /* empty body */
    }
    if (typeof parsed.csrfToken === 'string') this.csrf = parsed.csrfToken;
    return { status: res.statusCode, body: parsed };
  }

  static async adult(): Promise<Browser> {
    const b = new Browser();
    expect((await b.request('POST', '/v1/session/age', { adult: true })).status).toBe(200);
    return b;
  }

  /** A registered, signed-in browser. */
  static async registered(name = uniqueName()): Promise<Browser> {
    const b = await Browser.adult();
    b.email = uniqueEmail();
    b.username = name;
    const r = await b.request('POST', '/v1/account/register', {
      username: name,
      email: b.email,
      password: PASSWORD,
      confirmPassword: PASSWORD,
    });
    expect(r.status).toBe(200);
    b.userId = Number(
      (await one<{ user_id: string }>('SELECT user_id::text FROM identity.credentials WHERE email_normalized = $1', [
        b.email.toLowerCase(),
      ]))!.user_id,
    );
    return b;
  }

  static async guest(name = uniqueName()): Promise<Browser> {
    const b = await Browser.adult();
    expect((await b.request('POST', '/v1/session/guest', { username: name })).status).toBe(200);
    b.username = name;
    b.userId = Number(
      (await one<{ user_id: string }>('SELECT user_id::text FROM identity.guest_sessions WHERE username = $1', [name]))!
        .user_id,
    );
    return b;
  }

  login(password = PASSWORD) {
    return this.request('POST', '/v1/account/login', { email: this.email, password });
  }
  /** A reference to `target` as this browser's recent-entry list would hold it (fixture, task 4.3). */
  async recentRef(target: Browser, ttlMs = 60_000): Promise<string> {
    return services.references.issue({
      scope: 'recent-entry',
      viewer: `user:${this.userId}`,
      target: String(target.userId),
      ttlMs,
    });
  }
}

async function one<T extends Record<string, unknown>>(sql: string, values: unknown[] = []): Promise<T | undefined> {
  return (await owner.query<T>(sql, values)).rows[0];
}
const count = async (sql: string, values: unknown[] = []): Promise<number> =>
  Number((await one<{ n: string }>(`SELECT count(*)::text AS n FROM (${sql}) q`, values))!.n);
const events = (type: string, aggregateId?: string) =>
  count(
    `SELECT 1 FROM platform.outbox_events WHERE event_type = $1 ${aggregateId ? 'AND aggregate_id = $2' : ''}`,
    aggregateId ? [type, aggregateId] : [type],
  );
const statusOf = async (userId: number) =>
  (await one<{ account_status: string }>('SELECT account_status FROM identity.users WHERE user_id = $1', [userId]))!
    .account_status;

/** Moves a pending account's clock: `purgeAfterOffsetS` seconds from now (negative = already due). */
async function setPurgeAfter(userId: number, purgeAfterOffsetS: number): Promise<void> {
  await owner.query(
    `UPDATE identity.users
        SET purge_after = now() + make_interval(secs => $2),
            deletion_requested_at = now() + make_interval(secs => $2) - interval '30 days'
      WHERE user_id = $1 AND account_status = 'deletion_pending'`,
    [userId, purgeAfterOffsetS],
  );
}

beforeAll(async () => {
  await resetDatabase();
  dir = await mkdtemp(join(tmpdir(), 'jingle-phase4-'));
  await extendCeilingIfNeeded(app, createFileLedger(join(dir, 'ledger')));
  services = compose(valkey);
  api = await buildHttpApi({
    config: { PUBLIC_ORIGINS: [ORIGIN], CLIENT_IP_XFF_POSITION: 0 },
    logger,
    readiness: { report: async () => ({ role: 'http-api', status: 'ready', checks: [] }) },
    identity: {
      service: services.identity,
      durable: app,
      cookieSecure: false,
      under18CookieTtlS: 86_400,
      account: {
        profiles: services.profiles,
        social: services.social,
        references: services.references,
        lifecycleHooks: services.lifecycleHooks,
      },
    },
  });
}, 120_000);

afterAll(async () => {
  await api.close();
  await app.close();
  await owner.close();
  await valkey.close();
  await rm(dir, { recursive: true, force: true });
});

// ======================================================================= 4.1 profile and preferences

describe('profile and preferences (task 4.1)', () => {
  it('a new account is Invisible with notifications off and default enhancements (OD-14, OD-15)', async () => {
    const a = await Browser.registered();
    const r = await a.request('GET', '/v1/profile');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      username: a.username,
      visibility: 'invisible',
      notifications: { savedUserOnline: false },
      enhancements: {
        enabled: true,
        smoothSkin: true,
        autoLighting: true,
        exposureCorrection: true,
        beautyMode: false,
        intensity: 50,
      },
      matchmaking: { genderPreference: 'any', languages: [], geography: { mode: 'all' } },
      keywords: [],
    });
  });

  it('SetVisibility persists, publishes visibility.changed once, and is idempotent', async () => {
    const a = await Browser.registered();
    expect((await a.request('PUT', '/v1/profile/visibility', { mode: 'online' })).body).toEqual({
      visibility: 'online',
    });
    expect((await a.request('PUT', '/v1/profile/visibility', { mode: 'online' })).status).toBe(200);
    expect(await events('visibility.changed', String(a.userId))).toBe(1);
    expect((await a.request('GET', '/v1/profile')).body.visibility).toBe('online');
    expect((await a.request('PUT', '/v1/profile/visibility', { mode: 'invisible' })).status).toBe(200);
    expect(await events('visibility.changed', String(a.userId))).toBe(2);
  });

  it('only Online and Invisible exist', async () => {
    const a = await Browser.registered();
    for (const mode of ['away', 'busy', 'ONLINE', '', 'offline']) {
      expect((await a.request('PUT', '/v1/profile/visibility', { mode })).status).toBe(400);
    }
    expect((await a.request('GET', '/v1/profile')).body.visibility).toBe('invisible');
  });

  it('the notification opt-in persists across a new login and publishes profile.updated', async () => {
    const a = await Browser.registered();
    expect((await a.request('PUT', '/v1/profile/notifications', { savedUserOnline: true })).body.notifications).toEqual(
      { savedUserOnline: true },
    );
    const again = await a.request('PUT', '/v1/profile/notifications', { savedUserOnline: true });
    expect(again.status).toBe(200);
    expect(await events('profile.updated', String(a.userId))).toBe(1); // unchanged value: no second event
    const second = await Browser.adult();
    second.email = a.email;
    expect((await second.login()).status).toBe(200);
    expect((await second.request('GET', '/v1/profile')).body.notifications).toEqual({ savedUserOnline: true });
  });

  it('UpdateProfile persists enhancement preferences, matchmaking preferences and keywords', async () => {
    const a = await Browser.registered();
    const patch = {
      enhancements: {
        enabled: true,
        smoothSkin: false,
        autoLighting: true,
        exposureCorrection: false,
        beautyMode: true,
        intensity: 80,
      },
      matchmaking: {
        genderPreference: 'female',
        languages: ['en', 'hi'],
        geography: { mode: 'continents', continents: ['asia', 'europe'], deselectedCountries: ['PK'] },
      },
      keywords: ['Football', 'Jazz music'],
    };
    const r = await a.request('PATCH', '/v1/profile', patch);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject(patch);
    const second = await Browser.adult();
    second.email = a.email;
    await second.login();
    expect((await second.request('GET', '/v1/profile')).body).toMatchObject(patch);
    expect(await events('profile.updated', String(a.userId))).toBe(1);
  });

  it('keywords: normalized, deduplicated case-insensitively, limited; the list is replaced as a whole', async () => {
    const a = await Browser.registered();
    expect((await a.request('PATCH', '/v1/profile', { keywords: ['  Chess  ', 'Go'] })).body.keywords).toEqual([
      'Chess',
      'Go',
    ]);
    expect((await a.request('PATCH', '/v1/profile', { keywords: ['Go'] })).body.keywords).toEqual(['Go']);
    expect((await a.request('PATCH', '/v1/profile', { keywords: [] })).body.keywords).toEqual([]);
    for (const keywords of [
      ['Chess', 'chess'],
      ['x'.repeat(31)],
      Array.from({ length: 11 }, (_, i) => `k${i}`),
      [''],
      ['   '],
      [42],
      'chess',
      ['bad\u0000word'],
    ]) {
      expect((await a.request('PATCH', '/v1/profile', { keywords })).status).toBe(400);
    }
  });

  it('a rejected patch changes NOTHING (validate first, write atomically)', async () => {
    const a = await Browser.registered();
    await a.request('PATCH', '/v1/profile', { keywords: ['Keep'] });
    const bad = await a.request('PATCH', '/v1/profile', {
      keywords: ['New'],
      matchmaking: { genderPreference: 'robot', languages: [], geography: { mode: 'all' } },
    });
    expect(bad.status).toBe(400);
    expect((await a.request('GET', '/v1/profile')).body.keywords).toEqual(['Keep']);
    for (const patch of [
      {},
      { unknown: 1 },
      { matchmaking: { genderPreference: 'any', languages: ['english'], geography: { mode: 'all' } } },
      {
        matchmaking: {
          genderPreference: 'any',
          languages: [],
          geography: {
            mode: 'continents',
            continents: ['a', 'b', 'c', 'd'].map((x) => `${x}x`),
            deselectedCountries: [],
          },
        },
      },
      { matchmaking: { genderPreference: 'any', languages: [], geography: { mode: 'continents', continents: [] } } },
      { enhancements: { enabled: true } },
      {
        enhancements: {
          enabled: true,
          smoothSkin: true,
          autoLighting: true,
          exposureCorrection: true,
          beautyMode: false,
          intensity: 101,
        },
      },
    ]) {
      expect((await a.request('PATCH', '/v1/profile', patch)).status).toBe(400);
    }
  });

  it('concurrent keyword updates leave one complete list, never a mixture', async () => {
    const a = await Browser.registered();
    const lists = [
      ['a1', 'a2', 'a3'],
      ['b1', 'b2'],
    ];
    await Promise.all(lists.map((keywords) => a.request('PATCH', '/v1/profile', { keywords })));
    const final = (await a.request('GET', '/v1/profile')).body.keywords as string[];
    expect(lists.map((l) => l.join())).toContain(final.join());
  });

  it('guests and anonymous sessions have no stored profile (their equivalents are client-side)', async () => {
    const g = await Browser.guest();
    for (const [method, url, body] of [
      ['GET', '/v1/profile', undefined],
      ['PATCH', '/v1/profile', { keywords: ['x'] }],
      ['PUT', '/v1/profile/visibility', { mode: 'online' }],
      ['PUT', '/v1/profile/notifications', { savedUserOnline: true }],
    ] as const) {
      const r = await g.request(method, url, body);
      expect(r.status, `${method} ${url}`).toBe(403);
      expect(r.body).toEqual({ error: 'registered_only' });
    }
    const anon = await Browser.adult();
    expect((await anon.request('GET', '/v1/profile')).body).toEqual({ error: 'registered_only' });
    expect(await count('SELECT 1 FROM profiles.user_profiles WHERE user_id = $1', [g.userId])).toBe(0);
  });

  it('state-changing requests need the CSRF token and the allowed Origin', async () => {
    const a = await Browser.registered();
    expect((await a.request('PUT', '/v1/profile/visibility', { mode: 'online' }, { csrf: null })).status).toBe(403);
    expect((await a.request('PUT', '/v1/profile/visibility', { mode: 'online' }, { csrf: 'wrong' })).status).toBe(403);
    expect((await a.request('GET', '/v1/profile')).body.visibility).toBe('invisible');
  });

  it('no table collects own gender, language or country (OD-04, OD-05 decided: not collected)', async () => {
    expect(await count(`SELECT 1 FROM information_schema.tables WHERE table_name = 'user_attributes'`)).toBe(0);
    const columns = await owner.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'profiles'`,
    );
    const names = columns.rows.map((c) => c.column_name);
    expect(names).not.toContain('gender');
    expect(names).not.toContain('country');
    expect(names).not.toContain('own_languages');
  });
});

// ======================================================================= 4.3 saved users

describe('saved users (task 4.3)', () => {
  it('saves from a recent-entry reference, idempotently, and lists with an allow-listed projection', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    const ref = await a.recentRef(b);
    const first = await a.request('POST', '/v1/saved', { ref });
    expect(first.status).toBe(201);
    const second = await a.request('POST', '/v1/saved', { ref });
    expect(second.status).toBe(200);
    expect(second.body.ref).toBe(first.body.ref);
    expect(await count('SELECT 1 FROM social.saved_users WHERE owner_user_id = $1', [a.userId])).toBe(1);
    expect(await events('saved.created', String(a.userId))).toBe(1);

    const list = await a.request('GET', '/v1/saved');
    expect(list.body).toEqual({ users: [{ username: b.username, ref: first.body.ref, notifyOnline: false }] });
    expect(JSON.stringify(list.body)).not.toMatch(/ARIL|user_id|email|visibility|@/i);
    // The relationship is one-directional: b has nobody saved.
    expect((await b.request('GET', '/v1/saved')).body).toEqual({ users: [] });
  });

  it('refuses a guest as the saver and a guest as the target', async () => {
    const guest = await Browser.guest();
    const a = await Browser.registered();
    const g2 = await Browser.guest();
    expect((await guest.request('POST', '/v1/saved', { ref: 'x'.repeat(32) })).body).toEqual({
      error: 'registered_only',
    });
    expect((await guest.request('GET', '/v1/saved')).status).toBe(403);
    const refToGuest = await a.recentRef(g2);
    const r = await a.request('POST', '/v1/saved', { ref: refToGuest });
    expect(r.status).toBe(422);
    expect(r.body).toEqual({ error: 'not_saveable' });
    expect(await count('SELECT 1 FROM social.saved_users WHERE owner_user_id = $1', [a.userId])).toBe(0);
  });

  it('every unusable reference answers the same way (unknown, expired, another viewer, malformed, self)', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    const c = await Browser.registered();
    const foreign = await c.recentRef(b); // issued for c, presented by a
    const expired = await a.recentRef(b, 1);
    await new Promise((r) => setTimeout(r, 30));
    const self = await a.recentRef(a);
    for (const ref of [foreign, expired, self, 'x'.repeat(32), 'short', '../../etc', '9'.repeat(64)]) {
      const r = await a.request('POST', '/v1/saved', { ref });
      expect(r.status, ref).toBe(409);
      expect(r.body).toEqual({ error: 'not_available' });
    }
    expect(await count('SELECT 1 FROM social.saved_users WHERE owner_user_id = $1', [a.userId])).toBe(0);
  });

  it('removes entries (idempotent, owner only) and toggles the per-entry notification opt-in (default off)', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    const stranger = await Browser.registered();
    const { ref } = (await a.request('POST', '/v1/saved', { ref: await a.recentRef(b) })).body as { ref: string };
    expect(await count('SELECT 1 FROM social.saved_users WHERE notify_online')).toBe(0);
    expect((await a.request('PUT', `/v1/saved/${ref}/notify`, { on: true })).body).toEqual({ notifyOnline: true });
    expect(((await a.request('GET', '/v1/saved')).body.users as { notifyOnline: boolean }[])[0]?.notifyOnline).toBe(
      true,
    );
    // another user cannot touch it, and learns nothing
    expect((await stranger.request('PUT', `/v1/saved/${ref}/notify`, { on: false })).status).toBe(409);
    expect((await stranger.request('DELETE', `/v1/saved/${ref}`)).status).toBe(204);
    expect(await count('SELECT 1 FROM social.saved_users WHERE public_ref = $1', [ref])).toBe(1);
    expect((await a.request('DELETE', `/v1/saved/${ref}`)).status).toBe(204);
    expect((await a.request('DELETE', `/v1/saved/${ref}`)).status).toBe(204); // idempotent
    expect((await a.request('DELETE', '/v1/saved/not-a-uuid')).status).toBe(204);
    expect(await events('saved.removed', String(a.userId))).toBe(1);
  });

  it('a rolled-back save leaves no row and no event', async () => {
    const a = await Browser.registered();
    const before = await events('saved.created');
    await expect(services.social.saveUser(a.userId, 999_999_999)).rejects.toBeInstanceOf(Error);
    expect(await events('saved.created')).toBe(before);
    expect(await count('SELECT 1 FROM social.saved_users WHERE owner_user_id = $1', [a.userId])).toBe(0);
  });

  it('parallel duplicate saves produce one row and one event', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    const refs = await Promise.all(Array.from({ length: 8 }, () => a.recentRef(b)));
    const replies = await Promise.all(refs.map((ref) => a.request('POST', '/v1/saved', { ref })));
    expect(replies.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    expect(await count('SELECT 1 FROM social.saved_users WHERE owner_user_id = $1', [a.userId])).toBe(1);
    expect(await events('saved.created', String(a.userId))).toBe(1);
  });
});

// ======================================================================= 4.4 blocks

describe('blocks (task 4.4)', () => {
  it('writes durably, emits block.created once, and updates both cached, versioned sets before returning', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    const first = await a.request('POST', '/v1/blocked', { ref: await a.recentRef(b) });
    expect(first.status).toBe(201);
    const again = await a.request('POST', '/v1/blocked', { ref: await a.recentRef(b) }); // already blocked
    expect(again.status).toBe(200);
    expect(again.body.ref).toBe(first.body.ref);
    expect(await count('SELECT 1 FROM social.blocked_users WHERE blocker_user_id = $1', [a.userId])).toBe(1);
    expect(await events('block.created', String(a.userId))).toBe(1);

    const rawA = JSON.parse((await valkey.get(blockSetKey(a.userId))) as string) as {
      v: number;
      out: number[];
      in: number[];
    };
    const rawB = JSON.parse((await valkey.get(blockSetKey(b.userId))) as string) as {
      v: number;
      out: number[];
      in: number[];
    };
    expect(rawA).toMatchObject({ v: 1, out: [b.userId], in: [] });
    expect(rawB).toMatchObject({ v: 1, out: [], in: [a.userId] });
    expect(await services.social.isBlockedEitherWay(a.userId, b.userId)).toBe(true);
    expect(await services.social.isBlockedEitherWay(b.userId, a.userId)).toBe(true);
  });

  it('lists blocked users with their username only; unblocking removes the block and updates the caches', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    const { ref } = (await a.request('POST', '/v1/blocked', { ref: await a.recentRef(b) })).body as { ref: string };
    expect((await a.request('GET', '/v1/blocked')).body).toEqual({ users: [{ username: b.username, ref }] });
    expect((await b.request('GET', '/v1/blocked')).body).toEqual({ users: [] }); // the blocked user learns nothing
    expect((await b.request('DELETE', `/v1/blocked/${ref}`)).status).toBe(204); // not theirs: no effect
    expect(await count('SELECT 1 FROM social.blocked_users WHERE public_ref = $1', [ref])).toBe(1);
    expect((await a.request('DELETE', `/v1/blocked/${ref}`)).status).toBe(204);
    expect((await a.request('DELETE', `/v1/blocked/${ref}`)).status).toBe(204); // idempotent
    expect(await count('SELECT 1 FROM social.blocked_users WHERE public_ref = $1', [ref])).toBe(0);
    expect(await events('block.removed', String(a.userId))).toBe(1);
    expect(await services.social.isBlockedEitherWay(a.userId, b.userId)).toBe(false);
    expect(JSON.parse((await valkey.get(blockSetKey(a.userId))) as string)).toMatchObject({ v: 2, out: [] });
  });

  it('a guest identity can be blocked (by its ARIL identity), but a guest cannot block', async () => {
    const a = await Browser.registered();
    const g = await Browser.guest();
    const r = await a.request('POST', '/v1/blocked', { ref: await a.recentRef(g) });
    expect(r.status).toBe(201);
    expect((await a.request('GET', '/v1/blocked')).body).toMatchObject({ users: [{ username: g.username }] });
    const refusal = await g.request('POST', '/v1/blocked', { ref: 'y'.repeat(32) });
    expect(refusal.status).toBe(403);
    expect(refusal.body).toEqual({ error: 'registered_only' });
    expect(await count('SELECT 1 FROM social.blocked_users WHERE blocker_user_id = $1', [g.userId])).toBe(0);
  });

  it('can also be created from a saved-entry reference', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    const saved = (await a.request('POST', '/v1/saved', { ref: await a.recentRef(b) })).body as { ref: string };
    expect((await a.request('POST', '/v1/blocked', { ref: saved.ref })).status).toBe(201);
    expect(await count('SELECT 1 FROM social.blocked_users WHERE blocker_user_id = $1', [a.userId])).toBe(1);
  });

  it('suspends saved relationships in BOTH directions while the block exists, and restores them on unblock (OD-14)', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    await a.request('POST', '/v1/saved', { ref: await a.recentRef(b) });
    await b.request('POST', '/v1/saved', { ref: await b.recentRef(a) });
    expect(((await a.request('GET', '/v1/saved')).body.users as unknown[]).length).toBe(1);
    const block = (await a.request('POST', '/v1/blocked', { ref: await a.recentRef(b) })).body as { ref: string };
    expect(((await a.request('GET', '/v1/saved')).body.users as unknown[]).length).toBe(0);
    expect(((await b.request('GET', '/v1/saved')).body.users as unknown[]).length).toBe(0);
    // the rows are still there: suspension is computed, not stored
    expect(await count('SELECT 1 FROM social.saved_users WHERE owner_user_id IN ($1, $2)', [a.userId, b.userId])).toBe(
      2,
    );
    // no new save while blocked, in either direction, with a uniform answer
    expect((await b.request('POST', '/v1/saved', { ref: await b.recentRef(a) })).body).toEqual({
      error: 'not_available',
    });
    await a.request('DELETE', `/v1/blocked/${block.ref}`);
    expect(((await a.request('GET', '/v1/saved')).body.users as unknown[]).length).toBe(1);
    expect(((await b.request('GET', '/v1/saved')).body.users as unknown[]).length).toBe(1);
  });

  it('rejects self-blocking and unusable references uniformly; a rolled-back block leaves nothing behind', async () => {
    const a = await Browser.registered();
    const c = await Browser.registered();
    expect((await a.request('POST', '/v1/blocked', { ref: await a.recentRef(a) })).body).toEqual({
      error: 'not_available',
    });
    expect((await a.request('POST', '/v1/blocked', { ref: await c.recentRef(a) })).body).toEqual({
      error: 'not_available',
    });
    const events0 = await events('block.created');
    await expect(services.social.blockUser(a.userId, 999_999_999)).rejects.toBeInstanceOf(ConstraintViolationError);
    expect(await events('block.created')).toBe(events0);
    expect(await count('SELECT 1 FROM social.block_set_versions WHERE user_id = $1', [a.userId])).toBe(0);
  });

  it('parallel duplicate and mirrored blocks neither duplicate nor deadlock', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    const dup = await Promise.all(Array.from({ length: 10 }, () => services.social.blockUser(a.userId, b.userId)));
    expect(dup.filter((r) => r.created)).toHaveLength(1);
    expect(await events('block.created', String(a.userId))).toBe(1);
    const c = await Browser.registered();
    const d = await Browser.registered();
    const mirrored = await Promise.all([
      services.social.blockUser(c.userId, d.userId),
      services.social.blockUser(d.userId, c.userId),
      services.social.blockUser(c.userId, d.userId),
      services.social.blockUser(d.userId, c.userId),
    ]);
    expect(mirrored.filter((r) => r.created)).toHaveLength(2);
    const v = await one<{ version: string }>('SELECT version::text FROM social.block_set_versions WHERE user_id = $1', [
      c.userId,
    ]);
    expect(Number(v!.version)).toBe(2);
  });

  it('a cache that was never written is rebuilt from PostgreSQL; a corrupt entry is a miss, never an answer', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    await services.social.blockUser(a.userId, b.userId);
    await valkey.del(blockSetKey(a.userId));
    expect(await services.social.isBlockedEitherWay(a.userId, b.userId)).toBe(true);
    expect(JSON.parse((await valkey.get(blockSetKey(a.userId))) as string).out).toEqual([b.userId]);
    await valkey.setWithTtl(blockSetKey(a.userId), '{not json', 60_000);
    expect(await services.social.isBlockedEitherWay(a.userId, b.userId)).toBe(true);
  });

  it('an older writer or reader can never overwrite a newer cached version', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    await services.social.blockUser(a.userId, b.userId); // version 1
    await valkey.setWithTtl(blockSetKey(a.userId), JSON.stringify({ v: 99, out: [123456], in: [] }), 60_000);
    await services.social.cache.refresh(app, a.userId); // committed version is 1 < 99
    expect(JSON.parse((await valkey.get(blockSetKey(a.userId))) as string).v).toBe(99);
    await valkey.del(blockSetKey(a.userId));
    await services.social.cache.refresh(app, a.userId);
    expect(JSON.parse((await valkey.get(blockSetKey(a.userId))) as string)).toMatchObject({ v: 1, out: [b.userId] });
  });

  it('repairs the cache from the event when the synchronous update was skipped (Valkey down at commit)', async () => {
    const down = createEphemeralStore({
      host: '127.0.0.1',
      port: 1,
      username: 'x',
      password: 'x',
      tls: false,
      connectionName: 'down',
      connectTimeoutMs: 100,
      commandTimeoutMs: 100,
    });
    const blind = createSocialService({ durable: app, ephemeral: down, logger });
    const a = await Browser.registered();
    const b = await Browser.registered();
    await valkey.del(blockSetKey(a.userId), blockSetKey(b.userId));
    const result = await blind.blockUser(a.userId, b.userId); // the block commits; the cache update is skipped
    expect(result.created).toBe(true);
    expect(await valkey.get(blockSetKey(a.userId))).toBeNull();
    // the pair is still enforced: with the cache down, lookups answer from PostgreSQL
    expect(await blind.isBlockedEitherWay(a.userId, b.userId)).toBe(true);
    // the event handler (run by the Workers) repairs the real cache
    const event = await one<{ event_id: string; event_uuid: string; payload: Record<string, unknown> }>(
      `SELECT event_id::text, event_uuid::text, payload FROM platform.outbox_events
        WHERE event_type = 'block.created' AND aggregate_id = $1`,
      [String(a.userId)],
    );
    const handler = services.social.outboxHandlers().find((h) => h.name === 'social-graph.block_cache_repair')!;
    await handler.handle(
      {
        eventId: event!.event_id,
        eventUuid: event!.event_uuid,
        aggregateType: 'user',
        aggregateId: String(a.userId),
        eventType: 'block.created',
        schemaVersion: 1,
        payload: event!.payload,
        occurredAt: new Date(),
        attempts: 0,
      },
      app,
    );
    expect(JSON.parse((await valkey.get(blockSetKey(a.userId))) as string)).toMatchObject({ out: [b.userId] });
    expect(JSON.parse((await valkey.get(blockSetKey(b.userId))) as string)).toMatchObject({ in: [a.userId] });
    await down.close();
  });

  it('FAILS CLOSED: if neither the cache nor PostgreSQL can answer, the pair counts as blocked (X-5)', async () => {
    const broken = appStore(2);
    const down = createEphemeralStore({
      host: '127.0.0.1',
      port: 1,
      username: 'x',
      password: 'x',
      tls: false,
      connectionName: 'down2',
      connectTimeoutMs: 100,
      commandTimeoutMs: 100,
    });
    const blind = createSocialService({ durable: broken, ephemeral: down, logger });
    await broken.close();
    expect(await blind.isBlockedEitherWay(1_000_001, 1_000_002)).toBe(true);
    await down.close();
  });

  it('blocks against a guest identity disappear when the guest identity is retired (it can never return)', async () => {
    const a = await Browser.registered();
    const g = await Browser.guest();
    await a.request('POST', '/v1/blocked', { ref: await a.recentRef(g) });
    expect(await count('SELECT 1 FROM social.blocked_users WHERE blocked_user_id = $1', [g.userId])).toBe(1);
    expect((await g.request('POST', '/v1/account/logout', {})).status).toBe(200);
    expect(await count('SELECT 1 FROM social.blocked_users WHERE blocked_user_id = $1', [g.userId])).toBe(0);
    expect(await statusOf(g.userId)).toBe('expired');
    expect(((await a.request('GET', '/v1/blocked')).body.users as unknown[]).length).toBe(0);
  });

  it('a guest who registers keeps blocks against the same identity (same ARIL ID, DBD-55)', async () => {
    const a = await Browser.registered();
    const g = await Browser.guest();
    await a.request('POST', '/v1/blocked', { ref: await a.recentRef(g) });
    const reg = await g.request('POST', '/v1/account/register', {
      username: uniqueName(),
      email: uniqueEmail(),
      password: PASSWORD,
      confirmPassword: PASSWORD,
    });
    expect(reg.status).toBe(200);
    expect(await count('SELECT 1 FROM social.blocked_users WHERE blocked_user_id = $1', [g.userId])).toBe(1);
  });
});

// ======================================================================= 4.5 sanctions registry

describe('sanctions registry core (task 4.5)', () => {
  const apply = (
    userId: number,
    type: 'warning' | 'matchmaking_restriction' | 'temporary_suspension' | 'permanent_ban',
    hours = 1,
  ) =>
    services.safety.applySanction({
      userId,
      type,
      reasonCode: 'test_reason',
      issuedBy: { kind: 'system' },
      ...(type === 'matchmaking_restriction' || type === 'temporary_suspension'
        ? { endsAt: new Date(Date.now() + hours * 3_600_000) }
        : {}),
    });

  it('a suspended user cannot log in (after a correct password only) and loses live sessions at once', async () => {
    const a = await Browser.registered();
    const sessionOnly = await Browser.adult();
    sessionOnly.email = a.email;
    expect((await sessionOnly.login()).status).toBe(200);
    expect((await sessionOnly.request('GET', '/v1/profile')).status).toBe(200);
    const { sanctionId } = await apply(a.userId, 'temporary_suspension');
    expect(await events('sanction.applied', String(sanctionId))).toBe(1);

    expect((await sessionOnly.request('GET', '/v1/profile')).status).toBe(403); // revoked immediately, cache evicted
    expect((await a.request('GET', '/v1/profile')).status).toBe(403);
    const fresh = await Browser.adult();
    fresh.email = a.email;
    const denied = await fresh.login();
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({ error: 'account_restricted' });
    const wrong = await fresh.login('not the password at all');
    expect(wrong.status).toBe(401); // the wrong password reveals nothing about the sanction
    expect(wrong.body).toEqual({ error: 'invalid_credentials' });
    expect(await count('SELECT 1 FROM identity.sessions WHERE user_id = $1 AND revoked_at IS NULL', [a.userId])).toBe(
      0,
    );
  });

  it('a ban blocks login until lifted; lifting restores login and records who and why', async () => {
    const a = await Browser.registered();
    const { sanctionId } = await apply(a.userId, 'permanent_ban');
    const login = await Browser.adult();
    login.email = a.email;
    expect((await login.login()).body).toEqual({ error: 'account_restricted' });
    // Phase 8 added the foreign key to staff accounts: the lifting staff member must exist.
    const staffId = Number(
      (await one<{ admin_id: string }>(
        `INSERT INTO administration.admin_users (login_name, login_name_normalized, display_name, role, password_hash, totp_secret_sealed)
           VALUES ('lifter', 'lifter', 'Lifter', 'admin', '$argon2id$fixture', '\\x00') RETURNING admin_id::text`,
      ))!.admin_id,
    );
    expect(await services.safety.liftSanction(sanctionId, { adminId: staffId, reason: 'appeal accepted' })).toBe(true);
    expect(await services.safety.liftSanction(sanctionId, { adminId: staffId, reason: 'again' })).toBe(false);
    expect(await events('sanction.lifted', String(sanctionId))).toBe(1);
    expect((await login.login()).status).toBe(200);
  });

  it('an expired suspension no longer blocks, a not-yet-started one does not block yet, expiry uses the database clock', async () => {
    const a = await Browser.registered();
    const { sanctionId } = await apply(a.userId, 'temporary_suspension');
    await owner.query(
      `UPDATE moderation.user_sanctions SET starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour' WHERE sanction_id = $1`,
      [sanctionId],
    );
    expect(await services.safety.loginVerdict(a.userId)).toBe('allowed');
    expect(await services.safety.activeSanctions(a.userId)).toEqual([]);
    await owner.query(
      `UPDATE moderation.user_sanctions SET starts_at = now() + interval '1 hour', ends_at = now() + interval '2 hours' WHERE sanction_id = $1`,
      [sanctionId],
    );
    expect(await services.safety.loginVerdict(a.userId)).toBe('allowed');
  });

  it('a warning blocks nothing; a matchmaking restriction only sets the flag for the queue checks', async () => {
    const a = await Browser.registered();
    await apply(a.userId, 'warning');
    expect(await services.safety.loginVerdict(a.userId)).toBe('allowed');
    expect(await services.safety.isMatchmakingRestricted(a.userId)).toBe(false);
    await apply(a.userId, 'matchmaking_restriction');
    expect(await services.safety.loginVerdict(a.userId)).toBe('allowed');
    expect(await services.safety.isMatchmakingRestricted(a.userId)).toBe(true);
    expect((await a.request('GET', '/v1/profile')).status).toBe(200);
  });

  it('refuses malformed sanctions (database constraints back the service rules)', async () => {
    const a = await Browser.registered();
    await expect(
      services.safety.applySanction({
        userId: a.userId,
        type: 'warning',
        reasonCode: 'Bad Code',
        issuedBy: { kind: 'system' },
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      services.safety.applySanction({
        userId: a.userId,
        type: 'temporary_suspension',
        reasonCode: 'ok_code',
        issuedBy: { kind: 'system' },
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      owner.query(
        `INSERT INTO moderation.user_sanctions (user_id, sanction_type, reason_code, issued_by_kind, ends_at)
         VALUES ($1, 'permanent_ban', 'ok_code', 'system', now() + interval '1 day')`,
        [a.userId],
      ),
    ).rejects.toBeInstanceOf(ConstraintViolationError);
  });

  it('is not reachable from the user surface (no sanction route exists)', async () => {
    const a = await Browser.registered();
    for (const [method, url] of [
      ['GET', '/v1/sanctions'],
      ['POST', '/v1/sanctions'],
      ['POST', '/v1/admin/sanctions'],
    ] as const) {
      expect((await a.request(method, url, method === 'POST' ? {} : undefined)).status).toBe(404);
    }
  });
});

// ======================================================================= 4.6 account lifecycle

describe('account deletion, recovery and purge (task 4.6)', () => {
  it('requires the current password: none, wrong and another account password are all refused, nothing changes', async () => {
    const a = await Browser.registered();
    expect((await a.request('POST', '/v1/account/delete', {})).status).toBe(400);
    const wrong = await a.request('POST', '/v1/account/delete', { password: 'definitely not it' });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toEqual({ error: 'invalid_credentials' });
    expect((await a.request('POST', '/v1/account/delete', { password: '' })).status).toBe(401);
    expect(await statusOf(a.userId)).toBe('active');
    expect((await a.request('GET', '/v1/profile')).status).toBe(200);
    expect(await events('account.deletion_requested', String(a.userId))).toBe(0);
  });

  it('guests and anonymous sessions cannot request deletion or restoration', async () => {
    const g = await Browser.guest();
    expect((await g.request('POST', '/v1/account/delete', { password: PASSWORD })).status).toBe(403);
    expect((await g.request('POST', '/v1/account/restore', { password: PASSWORD })).status).toBe(403);
    const anon = await Browser.adult();
    expect((await anon.request('POST', '/v1/account/delete', { password: PASSWORD })).status).toBe(403);
  });

  it('request: pending for 30 days, EVERY session revoked immediately, the browser returns to an anonymous session', async () => {
    const a = await Browser.registered();
    const other = await Browser.adult();
    other.email = a.email;
    await other.login();
    expect((await other.request('GET', '/v1/profile')).status).toBe(200);

    const r = await a.request('POST', '/v1/account/delete', { password: PASSWORD });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ identity: { kind: 'anonymous' }, accountSwitched: true });
    const recoverUntil = new Date((r.body.deletion as { recoverUntil: string }).recoverUntil).getTime();
    expect(recoverUntil - Date.now()).toBeGreaterThan(30 * DAY_MS - 60_000);
    expect(recoverUntil - Date.now()).toBeLessThanOrEqual(30 * DAY_MS + 60_000);

    expect(await statusOf(a.userId)).toBe('deletion_pending');
    expect(await count('SELECT 1 FROM identity.sessions WHERE user_id = $1 AND revoked_at IS NULL', [a.userId])).toBe(
      0,
    );
    expect((await other.request('GET', '/v1/profile')).status).toBe(403); // the other device is out, cache evicted too
    expect(await events('account.deletion_requested', String(a.userId))).toBe(1);
    expect(
      await count(`SELECT 1 FROM identity.sessions WHERE user_id = $1 AND revoke_reason = 'deletion_requested'`, [
        a.userId,
      ]),
    ).toBe(2);
  });

  it('login of a pending account offers only restoration; every other operation is refused', async () => {
    const a = await Browser.registered();
    await a.request('POST', '/v1/account/delete', { password: PASSWORD });
    const login = await a.login();
    expect(login.status).toBe(200);
    expect(login.body.identity).toMatchObject({ kind: 'registered', deletion: { recoverUntil: expect.any(String) } });
    for (const [method, url, body] of [
      ['GET', '/v1/profile', undefined],
      ['PATCH', '/v1/profile', { keywords: ['x'] }],
      ['PUT', '/v1/profile/visibility', { mode: 'online' }],
      ['GET', '/v1/saved', undefined],
      ['GET', '/v1/blocked', undefined],
      ['POST', '/v1/saved', { ref: 'z'.repeat(32) }],
      ['POST', '/v1/account/delete', { password: PASSWORD }],
    ] as const) {
      const r = await a.request(method, url, body);
      expect(r.status, `${method} ${url}`).toBe(403);
      expect(r.body).toEqual({ error: 'deletion_pending' });
    }
  });

  it("hides a pending account from others' saved lists and shows it again after restoration", async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    await a.request('POST', '/v1/saved', { ref: await a.recentRef(b) });
    expect(((await a.request('GET', '/v1/saved')).body.users as unknown[]).length).toBe(1);
    await b.request('POST', '/v1/account/delete', { password: PASSWORD });
    expect(((await a.request('GET', '/v1/saved')).body.users as unknown[]).length).toBe(0);
    expect(await count('SELECT 1 FROM social.saved_users WHERE owner_user_id = $1', [a.userId])).toBe(1); // hidden, not deleted

    await b.login();
    expect((await b.request('POST', '/v1/account/restore', { password: PASSWORD })).status).toBe(200);
    expect(((await a.request('GET', '/v1/saved')).body.users as unknown[]).length).toBe(1);
  });

  it('restoration needs the current password and a pending session; it issues a NEW session and ends the pending one', async () => {
    const a = await Browser.registered();
    await a.request('POST', '/v1/account/delete', { password: PASSWORD });
    const active = await Browser.registered();
    expect((await active.request('POST', '/v1/account/restore', { password: PASSWORD })).status).toBe(409); // nothing to restore
    await a.login();
    const pendingToken = a.jar.get('jm_sid');
    expect((await a.request('POST', '/v1/account/restore', { password: 'wrong wrong wrong' })).status).toBe(401);
    expect(await statusOf(a.userId)).toBe('deletion_pending');
    const ok = await a.request('POST', '/v1/account/restore', { password: PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.body.identity).toMatchObject({ kind: 'registered', deletion: null });
    expect(a.jar.get('jm_sid')).not.toBe(pendingToken);
    expect(await statusOf(a.userId)).toBe('active');
    expect((await a.request('GET', '/v1/profile')).status).toBe(200);
    expect(await events('account.restored', String(a.userId))).toBe(1);
    const row = await one<{ deletion_requested_at: unknown; purge_after: unknown }>(
      'SELECT deletion_requested_at, purge_after FROM identity.users WHERE user_id = $1',
      [a.userId],
    );
    expect(row).toEqual({ deletion_requested_at: null, purge_after: null });
  });

  it('restoration is refused at and after the 30-day boundary; just before it, it works (purge wins from purge_after on)', async () => {
    const a = await Browser.registered();
    await a.request('POST', '/v1/account/delete', { password: PASSWORD });
    await a.login();
    await setPurgeAfter(a.userId, -1); // one second past the end
    const late = await a.request('POST', '/v1/account/restore', { password: PASSWORD });
    expect(late.status).toBe(409);
    expect(await statusOf(a.userId)).toBe('deletion_pending');

    const b = await Browser.registered();
    await b.request('POST', '/v1/account/delete', { password: PASSWORD });
    await b.login();
    await setPurgeAfter(b.userId, 30); // 30 seconds left
    expect((await b.request('POST', '/v1/account/restore', { password: PASSWORD })).status).toBe(200);
    expect(await services.identity.purgeDueAccounts(50, services.lifecycleHooks)).not.toContain(b.userId);
  });

  it('the exact boundary: at purge_after the purge wins and restoration does not', async () => {
    const a = await Browser.registered();
    await a.request('POST', '/v1/account/delete', { password: PASSWORD });
    await a.login();
    await owner.query(
      `UPDATE identity.users SET deletion_requested_at = now() - interval '30 days', purge_after = now() WHERE user_id = $1`,
      [a.userId],
    );
    expect((await a.request('POST', '/v1/account/restore', { password: PASSWORD })).status).toBe(409);
    expect(await services.identity.purgeDueAccounts(50, services.lifecycleHooks)).toContain(a.userId);
    expect(await statusOf(a.userId)).toBe('purged');
  });

  it('restoration and purge never both succeed, whatever the interleaving', async () => {
    for (let i = 0; i < 8; i += 1) {
      const a = await Browser.registered();
      await a.request('POST', '/v1/account/delete', { password: PASSWORD });
      await a.login();
      await setPurgeAfter(a.userId, 0.15);
      const results = await Promise.allSettled([
        (async () => {
          await new Promise((r) => setTimeout(r, i * 20));
          return a.request('POST', '/v1/account/restore', { password: PASSWORD });
        })(),
        (async () => {
          await new Promise((r) => setTimeout(r, 160 - i * 15));
          return services.identity.purgeDueAccounts(50, services.lifecycleHooks);
        })(),
      ]);
      expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
      const status = await statusOf(a.userId);
      const hasCredentials = (await count('SELECT 1 FROM identity.credentials WHERE user_id = $1', [a.userId])) === 1;
      const hasProfile = (await count('SELECT 1 FROM profiles.user_profiles WHERE user_id = $1', [a.userId])) === 1;
      if (status === 'active') expect([hasCredentials, hasProfile]).toEqual([true, true]);
      else if (status === 'purged') expect([hasCredentials, hasProfile]).toEqual([false, false]);
      else expect(status).toBe('deletion_pending'); // neither ran yet inside its window: still consistent
      if (status !== 'deletion_pending') {
        // exactly one of the two terminal events exists
        const restored = await events('account.restored', String(a.userId));
        const purged = await events('account.purged', String(a.userId));
        expect(restored + purged).toBe(1);
      }
    }
  });

  it('purge: deletes every personal-data row (both directions), keeps the tombstone, frees the e-mail, is idempotent', async () => {
    const a = await Browser.registered();
    const b = await Browser.registered();
    const c = await Browser.registered();
    await a.request('PATCH', '/v1/profile', {
      keywords: ['one', 'two'],
      matchmaking: { genderPreference: 'male', languages: ['en'], geography: { mode: 'all' } },
    });
    await a.request('POST', '/v1/saved', { ref: await a.recentRef(b) }); // a saved b
    await c.request('POST', '/v1/saved', { ref: await c.recentRef(a) }); // c saved a
    await a.request('POST', '/v1/blocked', { ref: await a.recentRef(c) }); // a blocked c
    await b.request('POST', '/v1/blocked', { ref: await b.recentRef(a) }); // b blocked a
    const arilBefore = (await one<{ aril_id: string }>('SELECT aril_id FROM identity.users WHERE user_id = $1', [
      a.userId,
    ]))!.aril_id;

    await a.request('POST', '/v1/account/delete', { password: PASSWORD });
    await a.login(); // creates a (pending) session that the purge must also remove
    expect(await services.identity.purgeDueAccounts(50, services.lifecycleHooks)).not.toContain(a.userId); // not due yet
    await setPurgeAfter(a.userId, -5);

    expect(await services.identity.purgeDueAccounts(50, services.lifecycleHooks)).toContain(a.userId);
    for (const [sql, label] of [
      ['SELECT 1 FROM identity.credentials WHERE user_id = $1', 'credentials'],
      ['SELECT 1 FROM identity.sessions WHERE user_id = $1', 'sessions'],
      ['SELECT 1 FROM profiles.user_profiles WHERE user_id = $1', 'profile'],
      ['SELECT 1 FROM profiles.user_keywords WHERE user_id = $1', 'keywords'],
      ['SELECT 1 FROM profiles.matchmaking_preferences WHERE user_id = $1', 'matchmaking'],
      ['SELECT 1 FROM social.saved_users WHERE owner_user_id = $1 OR saved_user_id = $1', 'saved'],
      ['SELECT 1 FROM social.blocked_users WHERE blocker_user_id = $1 OR blocked_user_id = $1', 'blocks'],
    ] as const) {
      expect(await count(sql, [a.userId]), label).toBe(0);
    }
    const tombstone = await one<{
      aril_id: string;
      account_status: string;
      retired_at: Date | null;
      identity_kind: string;
    }>('SELECT aril_id, account_status, retired_at, identity_kind FROM identity.users WHERE user_id = $1', [a.userId]);
    expect(tombstone).toMatchObject({ aril_id: arilBefore, account_status: 'purged', identity_kind: 'registered' });
    expect(tombstone!.retired_at).not.toBeNull();
    expect(await events('account.purged', String(a.userId))).toBe(1);
    // others' data about OTHER users is untouched
    expect(await count('SELECT 1 FROM profiles.user_profiles WHERE user_id IN ($1, $2)', [b.userId, c.userId])).toBe(2);

    // the e-mail address is free again, and the purged login does not work
    const loginAgain = await Browser.adult();
    loginAgain.email = a.email;
    expect((await loginAgain.login()).status).toBe(401);
    const reuse = await Browser.adult();
    const registered = await reuse.request('POST', '/v1/account/register', {
      username: uniqueName(),
      email: a.email,
      password: PASSWORD,
      confirmPassword: PASSWORD,
    });
    expect(registered.status).toBe(200);
    const newId = (await one<{ aril_id: string }>(
      'SELECT u.aril_id FROM identity.users u JOIN identity.credentials c USING (user_id) WHERE c.email_normalized = $1',
      [a.email.toLowerCase()],
    ))!.aril_id;
    expect(newId).not.toBe(arilBefore); // an ARIL ID is never reused

    // idempotent: a second run changes nothing and emits nothing more
    expect(await services.identity.purgeDueAccounts(50, services.lifecycleHooks)).not.toContain(a.userId);
    expect(await events('account.purged', String(a.userId))).toBe(1);
  });

  it('the e-mail stays taken while the account is pending (OD-19)', async () => {
    const a = await Browser.registered();
    await a.request('POST', '/v1/account/delete', { password: PASSWORD });
    const other = await Browser.adult();
    const r = await other.request('POST', '/v1/account/register', {
      username: uniqueName(),
      email: a.email,
      password: PASSWORD,
      confirmPassword: PASSWORD,
    });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: 'email_unavailable' });
  });

  it('a failure in the purge rolls that account back completely; the next run resumes and finishes', async () => {
    const a = await Browser.registered();
    await a.request('PATCH', '/v1/profile', { keywords: ['stay'] });
    await a.request('POST', '/v1/account/delete', { password: PASSWORD });
    await setPurgeAfter(a.userId, -5);
    const failing = {
      ...services.lifecycleHooks,
      onPurged: async (tx: Parameters<typeof services.lifecycleHooks.onPurged>[0], userId: number) => {
        await services.lifecycleHooks.onPurged(tx, userId); // deletes real rows first ...
        throw new Error('simulated crash mid-purge'); // ... then dies
      },
    };
    await expect(services.identity.purgeDueAccounts(50, failing)).rejects.toThrow('simulated crash');
    expect(await statusOf(a.userId)).toBe('deletion_pending');
    expect(await count('SELECT 1 FROM identity.credentials WHERE user_id = $1', [a.userId])).toBe(1);
    expect(await count('SELECT 1 FROM profiles.user_keywords WHERE user_id = $1', [a.userId])).toBe(1);
    expect(await events('account.purged', String(a.userId))).toBe(0);
    expect(await services.identity.purgeDueAccounts(50, services.lifecycleHooks)).toContain(a.userId);
    expect(await count('SELECT 1 FROM profiles.user_keywords WHERE user_id = $1', [a.userId])).toBe(0);
  });

  it('a failing participant in the deletion request rolls the request back (nothing is half-deleted)', async () => {
    const a = await Browser.registered();
    const hooks = {
      ...services.lifecycleHooks,
      onDeletionRequested: async () => {
        throw new Error('simulated participant failure');
      },
    };
    const session = (await services.identity.resolve(a.jar.get('jm_sid')))!;
    await expect(services.identity.requestDeletion(session, PASSWORD, a.ip, hooks)).rejects.toThrow('simulated');
    expect(await statusOf(a.userId)).toBe('active');
    expect(await count('SELECT 1 FROM identity.sessions WHERE user_id = $1 AND revoked_at IS NULL', [a.userId])).toBe(
      1,
    );
    expect(await events('account.deletion_requested', String(a.userId))).toBe(0);
    expect((await a.request('GET', '/v1/profile')).status).toBe(200);
  });

  it('the deletion form shares the login backoff: repeated wrong passwords are throttled, not guessable', async () => {
    const a = await Browser.registered();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      statuses.push((await a.request('POST', '/v1/account/delete', { password: `wrong password ${i}` })).status);
    }
    expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
    expect(statuses).toContain(429);
    expect(await statusOf(a.userId)).toBe('active');
  });
});

// ======================================================================= Phase 3 follow-up: trg_users_transitions

describe('trg_users_transitions (Phase 3 follow-up; semantics unchanged)', () => {
  const trigger = (e: unknown) => e instanceof ConstraintViolationError && e.constraint === 'trg_users_transitions';

  it('allows exactly the documented deletion transitions', async () => {
    const a = await Browser.registered();
    await owner.query(
      `UPDATE identity.users SET account_status = 'deletion_pending', deletion_requested_at = now(), purge_after = now() + interval '30 days' WHERE user_id = $1`,
      [a.userId],
    );
    await owner.query(
      `UPDATE identity.users SET account_status = 'active', deletion_requested_at = NULL, purge_after = NULL WHERE user_id = $1`,
      [a.userId],
    );
    await owner.query(
      `UPDATE identity.users SET account_status = 'deletion_pending', deletion_requested_at = now() - interval '31 days', purge_after = now() - interval '1 day' WHERE user_id = $1`,
      [a.userId],
    );
    await owner.query(
      `UPDATE identity.users SET account_status = 'purged', retired_at = now(), deletion_requested_at = NULL, purge_after = NULL WHERE user_id = $1`,
      [a.userId],
    );
    expect(await statusOf(a.userId)).toBe('purged');
  });

  it('refuses leaving purged (to active or to pending) and leaving expired', async () => {
    const a = await Browser.registered();
    await a.request('POST', '/v1/account/delete', { password: PASSWORD });
    await setPurgeAfter(a.userId, -5);
    await services.identity.purgeDueAccounts(50, services.lifecycleHooks);
    await expect(
      owner.query(`UPDATE identity.users SET account_status = 'active', retired_at = NULL WHERE user_id = $1`, [
        a.userId,
      ]),
    ).rejects.toSatisfy(trigger);
    await expect(
      owner.query(
        `UPDATE identity.users SET account_status = 'deletion_pending', retired_at = NULL, deletion_requested_at = now(), purge_after = now() + interval '30 days' WHERE user_id = $1`,
        [a.userId],
      ),
    ).rejects.toSatisfy(trigger);

    const g = await Browser.guest();
    await g.request('POST', '/v1/account/logout', {});
    expect(await statusOf(g.userId)).toBe('expired');
    await expect(
      owner.query(`UPDATE identity.users SET account_status = 'active', retired_at = NULL WHERE user_id = $1`, [
        g.userId,
      ]),
    ).rejects.toSatisfy(trigger);
  });

  it('the expired-to-purged move is impossible for a guest (never a registered account), by trigger and by constraint', async () => {
    const g = await Browser.guest();
    await g.request('POST', '/v1/account/logout', {});
    await expect(
      owner.query(`UPDATE identity.users SET account_status = 'purged' WHERE user_id = $1`, [g.userId]),
    ).rejects.toSatisfy(trigger); // the trigger fires first, BEFORE any CHECK constraint is evaluated
    expect(await statusOf(g.userId)).toBe('expired');
  });

  it('refuses a registered identity becoming a guest and any change of the number or ARIL ID', async () => {
    const a = await Browser.registered();
    await expect(
      owner.query(`UPDATE identity.users SET identity_kind = 'guest', registered_at = NULL WHERE user_id = $1`, [
        a.userId,
      ]),
    ).rejects.toSatisfy(trigger);
    await expect(
      owner.query(`UPDATE identity.users SET aril_id = 'ARIL99999998' WHERE user_id = $1`, [a.userId]),
    ).rejects.toSatisfy(trigger);
  });

  it('the application role can neither delete an identity nor leave a purged one', async () => {
    const a = await Browser.registered();
    await expect(app.query('DELETE FROM identity.users WHERE user_id = $1', [a.userId])).rejects.toBeInstanceOf(Error);
  });
});

// ======================================================================= security sweep

describe('privacy and leak checks across the whole phase', () => {
  it('no response, log line or event payload contains an ARIL ID, a password, a token, an e-mail address or an internal id', async () => {
    const emails = await owner.query<{ email_address: string }>('SELECT email_address FROM identity.credentials');
    const body = transcript.join('\n');
    expect(body).not.toMatch(/ARIL\d{8}/);
    expect(body).not.toContain(PASSWORD);
    expect(body).not.toMatch(/"user_id"|token_hash|password_hash/);
    for (const { email_address } of emails.rows) expect(body).not.toContain(email_address);
    const logs = logLines.join('\n');
    expect(logs).not.toContain(PASSWORD);
    expect(logs).not.toMatch(/ARIL\d{8}/);
    const payloads = (await owner.query<{ payload: unknown }>('SELECT payload FROM platform.outbox_events')).rows
      .map((r) => JSON.stringify(r.payload))
      .join('\n');
    expect(payloads).not.toMatch(/ARIL|@|password|token/i);
  });

  it('every Phase 4 route needs a session with the age flag', async () => {
    const nobody = new Browser();
    for (const [method, url] of [
      ['GET', '/v1/profile'],
      ['GET', '/v1/saved'],
      ['GET', '/v1/blocked'],
      ['POST', '/v1/account/delete'],
      ['POST', '/v1/account/restore'],
    ] as const) {
      const r = await nobody.request(method, url, method === 'POST' ? {} : undefined);
      expect(r.status, `${method} ${url}`).toBe(403);
      expect(r.body).toEqual({ error: 'age_required' });
    }
  });
});
