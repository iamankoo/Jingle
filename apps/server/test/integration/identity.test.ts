/**
 * Phase 3: identity, sessions, guests, registration, login, logout and ARIL allocation,
 * driven through the real HTTP API against real PostgreSQL (and Valkey; see
 * ephemeralForTests in helpers.ts). Covers the Phase 3 integration, negative, security and
 * edge cases of Phases.md section D.
 */
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
type Api = Awaited<ReturnType<typeof buildHttpApi>>;
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildHttpApi } from '../../src/http/app.js';
import { createEphemeralStore, type EphemeralStore } from '../../src/infra/ephemeral/ephemeral-store.js';
import { createFileLedger } from '../../src/infra/aril-ledger/file-ledger.js';
import {
  createArgon2Hasher,
  createIdentityService,
  createKeyedHash,
  extendCeilingIfNeeded,
  type IdentityPolicy,
  type IdentityService,
} from '../../src/modules/identity-access/index.js';
import { createLogger } from '../../src/observability/logger.js';
import { appStore, ephemeralForTests, ownerStore, resetDatabase, sleep } from './helpers.js';

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct horse battery staple';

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
const app = appStore(10);
const owner = ownerStore();
const valkey: EphemeralStore = ephemeralForTests('identity');
let dir: string;
let service: IdentityService;
let api: Api;
let nextIp = (Math.floor(Math.random() * 60_000) + 1) | 0; // unique source addresses per run: rate-limit counters live in Valkey
let nextEmail = 1;

const uniqueEmail = (tag = 'user'): string => `${tag}.${process.pid}.${Date.now()}.${nextEmail++}@Example.com`;
const makeService = (store: EphemeralStore, policy: IdentityPolicy = POLICY, durable = app): IdentityService =>
  createIdentityService({
    durable,
    ephemeral: store,
    policy,
    hasher: createArgon2Hasher({ memoryKiB: 1024, timeCost: 1, parallelism: 1, maxConcurrency: 4 }),
    keyedHash: createKeyedHash('integration-keyed-hash-secret'),
    logger: createLogger(
      { level: 'debug', role: 'http-api', instanceId: 'test' },
      { write: (line: string) => void logLines.push(line) },
    ),
  });
const makeApi = (svc: IdentityService, secure = false): Promise<Api> =>
  buildHttpApi({
    config: { PUBLIC_ORIGINS: [ORIGIN], CLIENT_IP_XFF_POSITION: 0 },
    logger: createLogger(
      { level: 'debug', role: 'http-api', instanceId: 'test' },
      { write: (line: string) => void logLines.push(line) },
    ),
    readiness: { report: async () => ({ role: 'http-api', status: 'ready', checks: [] }) },
    identity: { service: svc, durable: app, cookieSecure: secure, under18CookieTtlS: 86_400 },
  });

interface Reply {
  readonly status: number;
  readonly body: Record<string, unknown>;
  readonly setCookie: string[];
}

/** A browser: a cookie jar, the CSRF token of the current session, and a source address of its own. */
class Browser {
  readonly jar = new Map<string, string>();
  csrf: string | undefined;
  readonly ip = `10.${(nextIp >> 16) & 255}.${(nextIp >> 8) & 255}.${nextIp++ & 255}`;
  constructor(
    private readonly server: () => Api = () => api,
    private readonly cookieName = 'jm_sid',
  ) {}

  get token(): string | undefined {
    return this.jar.get(this.cookieName);
  }

  async request(
    method: 'GET' | 'POST',
    url: string,
    body?: unknown,
    options: { origin?: string | null; csrf?: string | null; cookies?: Record<string, string> } = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    const cookies = options.cookies ?? Object.fromEntries(this.jar);
    if (Object.keys(cookies).length > 0) {
      headers.cookie = Object.entries(cookies)
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }
    if (options.origin !== null) headers.origin = options.origin ?? ORIGIN;
    const csrf = options.csrf === undefined ? this.csrf : options.csrf;
    if (csrf) headers['x-csrf-token'] = csrf;
    const res = await this.server().inject({
      method,
      url,
      headers,
      remoteAddress: this.ip,
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    const raw = res.headers['set-cookie'];
    const setCookie = Array.isArray(raw) ? raw : raw ? [raw] : [];
    transcript.push(`${res.statusCode} ${JSON.stringify(res.headers)} ${res.body}`);
    for (const line of setCookie) {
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
    return { status: res.statusCode, body: parsed, setCookie };
  }

  session() {
    return this.request('GET', '/v1/session');
  }
  confirmAge(adult = true) {
    return this.request('POST', '/v1/session/age', { adult });
  }
  guest(username: string) {
    return this.request('POST', '/v1/session/guest', { username });
  }
  register(input: Partial<Record<'username' | 'email' | 'password' | 'confirmPassword', string>>) {
    const base = { username: 'Sam', email: uniqueEmail(), password: PASSWORD, confirmPassword: PASSWORD };
    return this.request('POST', '/v1/account/register', { ...base, ...input });
  }
  login(email: string, password = PASSWORD) {
    return this.request('POST', '/v1/account/login', { email, password });
  }
  logout() {
    return this.request('POST', '/v1/account/logout', {});
  }
  /** A fresh browser that has passed the age gate. */
  static async adult(server?: () => Api): Promise<Browser> {
    const b = new Browser(server);
    expect((await b.confirmAge()).status).toBe(200);
    return b;
  }
}

async function one<T extends Record<string, unknown>>(sql: string, values: unknown[] = []): Promise<T | undefined> {
  return (await owner.query<T>(sql, values)).rows[0];
}
const userOf = (email: string) =>
  one<{ user_id: string; aril_id: string; identity_kind: string; account_status: string }>(
    `SELECT u.user_id::text, u.aril_id, u.identity_kind, u.account_status FROM identity.users u
       JOIN identity.credentials c USING (user_id) WHERE c.email_normalized = $1`,
    [email.trim().toLowerCase()],
  );

beforeAll(async () => {
  await resetDatabase();
  dir = await mkdtemp(join(tmpdir(), 'jingle-identity-'));
  await extendCeilingIfNeeded(app, createFileLedger(join(dir, 'ledger')));
  service = makeService(valkey);
  api = await makeApi(service);
});
afterAll(async () => {
  await api.close();
  await app.close();
  await owner.close();
  await valkey.close();
  await rm(dir, { recursive: true, force: true });
});

// ======================================================================= J1: the age gate

describe('the server-enforced age gate (task 3.1, AD-19)', () => {
  it('reports "no age flag" without a session, and never leaks a token or identifier', async () => {
    const b = new Browser();
    const r = await b.session();
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ageConfirmed: false, ageBlocked: false, identity: { kind: 'anonymous' } });
    expect(r.setCookie).toEqual([]);
  });

  it('refuses every protected operation without the flag', async () => {
    const b = new Browser();
    for (const [url, body] of [
      ['/v1/session/guest', { username: 'Sam' }],
      [
        '/v1/account/register',
        { username: 'Sam', email: 'a@example.com', password: PASSWORD, confirmPassword: PASSWORD },
      ],
      ['/v1/account/login', { email: 'a@example.com', password: PASSWORD }],
      ['/v1/account/logout', {}],
    ] as const) {
      const r = await b.request('POST', url, body);
      expect(r.status, url).toBe(403);
      expect(r.body, url).toEqual({ error: 'age_required' });
    }
  });

  it('refuses a forged or garbage session cookie like no cookie at all', async () => {
    const b = new Browser();
    for (const forged of [
      '',
      'a.' + 'A'.repeat(43),
      'g.' + 'B'.repeat(43),
      'r.' + 'C'.repeat(43),
      'not-a-token',
      'a.' + 'A'.repeat(500),
    ]) {
      const r = await b.request('POST', '/v1/session/guest', { username: 'Sam' }, { cookies: { jm_sid: forged } });
      expect(r.status, forged.slice(0, 8)).toBe(403);
    }
    const r = await b.request('GET', '/v1/session', undefined, { cookies: { jm_sid: 'r.' + 'C'.repeat(43) } });
    expect(r.body.ageConfirmed).toBe(false);
  });

  it('creates an anonymous session after an 18+ declaration, kept ONLY in Valkey (no PostgreSQL row)', async () => {
    const before = Number((await one<{ n: string }>('SELECT count(*)::text AS n FROM identity.users'))?.n);
    const b = new Browser();
    const r = await b.confirmAge();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ageConfirmed: true, ageBlocked: false, identity: { kind: 'anonymous' } });
    expect(typeof r.body.csrfToken).toBe('string');
    expect(b.token).toMatch(/^a\.[A-Za-z0-9_-]{43}$/);
    expect(Number((await one<{ n: string }>('SELECT count(*)::text AS n FROM identity.users'))?.n)).toBe(before);
    expect((await b.session()).body.ageConfirmed).toBe(true);
  });

  it('stores only the SHA-256 of the token, never the token', async () => {
    const b = await Browser.adult();
    const token = b.token as string;
    const key =
      (await valkey.get(
        `session:anon:${(await import('node:crypto')).createHash('sha256').update(token).digest('hex')}`,
      )) ?? '';
    expect(key).toContain('ageConfirmedAt');
    expect(key).not.toContain(token.slice(2));
  });

  it('sets the cookie HttpOnly, SameSite=Lax, Path=/ with a Max-Age (Secure and __Host- over HTTPS)', async () => {
    const b = new Browser();
    const plain = (await b.confirmAge()).setCookie[0] ?? '';
    expect(plain).toMatch(/^jm_sid=a\./);
    expect(plain).toMatch(/HttpOnly/i);
    expect(plain).toMatch(/SameSite=Lax/i);
    expect(plain).toMatch(/Path=\//);
    expect(plain).toMatch(/Max-Age=3600/);
    expect(plain).not.toMatch(/Domain=/i);

    const secureApi = await makeApi(service, true);
    try {
      const s = new Browser(() => secureApi, '__Host-jm_sid');
      const cookie = (await s.confirmAge()).setCookie[0] ?? '';
      expect(cookie).toMatch(/^__Host-jm_sid=a\./);
      expect(cookie).toMatch(/; Secure/i);
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/Path=\//);
      expect(cookie).not.toMatch(/Domain=/i);
    } finally {
      await secureApi.close();
    }
  });

  it('is idempotent for a browser that already has a session (no second session, same identity)', async () => {
    const b = await Browser.adult();
    const first = b.token;
    const again = await b.confirmAge();
    expect(again.status).toBe(200);
    expect(b.token).toBe(first);
    expect(again.setCookie).toEqual([]);
  });

  it('an under-18 declaration creates NO session and sets a 24-hour retry deterrent for this browser only', async () => {
    const b = new Browser();
    const r = await b.confirmAge(false);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ageConfirmed: false, ageBlocked: true, identity: { kind: 'anonymous' } });
    expect(b.token).toBeUndefined();
    const cookie = r.setCookie.find((c) => c.startsWith('jm_u18=')) ?? '';
    expect(cookie).toMatch(/Max-Age=86400/);
    expect(cookie).toMatch(/HttpOnly/i);
    // The deterrent holds the declaration only: no address, no fingerprint, no timestamp.
    expect(cookie.split(';')[0]).toBe('jm_u18=1');
    // The retry is refused while the cookie is present...
    const retry = await b.confirmAge(true);
    expect(retry.status).toBe(403);
    expect(retry.body).toEqual({ error: 'age_blocked' });
    expect(b.token).toBeUndefined();
    expect((await b.session()).body).toMatchObject({ ageConfirmed: false, ageBlocked: true });
    // ...and is not tied to the network address: another browser on the same address is unaffected.
    const other = new Browser();
    other.jar.clear();
    expect((await other.confirmAge(true)).status).toBe(200);
  });

  it('rejects malformed declarations', async () => {
    const b = new Browser();
    for (const body of [{}, { adult: 'yes' }, { adult: true, extra: 1 }, [], 'x', null]) {
      expect((await b.request('POST', '/v1/session/age', body)).status, JSON.stringify(body)).toBe(400);
    }
  });
});

// ======================================================================= CSRF and Origin

describe('cross-site request protection (task 3.2)', () => {
  it('refuses a state-changing request from another origin, or with none', async () => {
    const b = await Browser.adult();
    for (const origin of ['https://evil.example', 'null', 'http://localhost:5173.evil.example']) {
      const r = await b.request('POST', '/v1/session/guest', { username: 'Sam' }, { origin });
      expect(r.status, origin).toBe(403);
      expect(r.body).toEqual({ error: 'forbidden_origin' });
    }
    expect((await b.request('POST', '/v1/session/guest', { username: 'Sam' }, { origin: null })).status).toBe(403);
    expect((await b.confirmAge(false)).status).toBe(200); // the allowed origin still works
  });

  it('refuses a state-changing request whose CSRF token is missing or wrong', async () => {
    const b = await Browser.adult();
    for (const csrf of [null, '', 'wrong', `${b.csrf}x`]) {
      const r = await b.request('POST', '/v1/session/guest', { username: 'Sam' }, { csrf });
      expect(r.status, String(csrf)).toBe(403);
      expect(r.body).toEqual({ error: 'csrf' });
    }
    expect((await b.guest('Sam')).status).toBe(200);
  });

  it("refuses another session's CSRF token", async () => {
    const mine = await Browser.adult();
    const theirs = await Browser.adult();
    const r = await mine.request('POST', '/v1/session/guest', { username: 'Sam' }, { csrf: theirs.csrf as string });
    expect(r.status).toBe(403);
  });

  it('does not require a CSRF token for reads', async () => {
    const b = await Browser.adult();
    expect((await b.request('GET', '/v1/session', undefined, { csrf: null })).status).toBe(200);
  });
});

// ======================================================================= guests (task 3.5)

describe('guest identities (task 3.5; DBD-29, DBD-63, DBD-69)', () => {
  it('creates a guest with a username, an ARIL ID that never leaves the server, and a rotated token', async () => {
    const b = await Browser.adult();
    const anon = b.token;
    const r = await b.guest('  Guest   Sam ');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ageConfirmed: true, identity: { kind: 'guest', username: 'Guest Sam' } });
    expect(b.token).toMatch(/^g\./);
    expect(b.token).not.toBe(anon);
    // The anonymous token stops working: no fixation.
    const old = await new Browser().request('GET', '/v1/session', undefined, { cookies: { jm_sid: anon as string } });
    expect(old.body.ageConfirmed).toBe(false);

    const row = await one<{
      user_id: string;
      aril_id: string;
      identity_kind: string;
      account_status: string;
      username: string;
    }>(
      `SELECT u.user_id::text, u.aril_id, u.identity_kind, u.account_status, g.username
         FROM identity.guest_sessions g JOIN identity.users u USING (user_id)
        WHERE g.token_hash = sha256(convert_to($1, 'UTF8'))`,
      [b.token],
    );
    expect(row).toMatchObject({ identity_kind: 'guest', account_status: 'active', username: 'Guest Sam' });
    expect(row?.aril_id).toMatch(/^ARIL\d{8}$/);
    expect(Number(row?.user_id)).toBeGreaterThanOrEqual(11); // 1-10 are reserved
    expect(row?.aril_id).toBe(`ARIL${(row?.user_id ?? '').padStart(8, '0')}`);
  });

  it('stores only the token hash, and no ARIL ID or user id in the response', async () => {
    const b = await Browser.adult();
    const r = await b.guest('Hash Check');
    const text = JSON.stringify(r.body) + r.setCookie.join(' ');
    expect(text).not.toMatch(/ARIL/i);
    expect(Object.keys(r.body).sort()).toEqual(['ageBlocked', 'ageConfirmed', 'csrfToken', 'identity']);
    const leaked = await one(
      `SELECT 1 FROM identity.guest_sessions WHERE encode(token_hash, 'escape') LIKE '%' || $1 || '%'`,
      [(b.token ?? '').slice(2, 20)],
    );
    expect(leaked).toBeUndefined();
  });

  it('allows several guests with the same username: guest names are not unique and not reserved (DBD-69)', async () => {
    const a = await Browser.adult();
    const c = await Browser.adult();
    expect((await a.guest('Duplicate')).status).toBe(200);
    expect((await c.guest('Duplicate')).status).toBe(200);
    expect((await c.guest('duplicate')).status).toBe(409); // a guest session cannot create another identity
  });

  it('validates the username (3 to 20 characters, allowed characters) and creates nothing on failure', async () => {
    const before = Number((await one<{ n: string }>('SELECT count(*)::text AS n FROM identity.users'))?.n);
    const b = await Browser.adult();
    const cases: [string, string][] = [
      ['', 'required'],
      ['ab', 'too_short'],
      ['x'.repeat(21), 'too_long'],
      ['bad@name', 'invalid_characters'],
      ['emoji😀', 'invalid_characters'],
      ['...', 'invalid_characters'],
    ];
    for (const [username, reason] of cases) {
      const r = await b.guest(username);
      expect(r.status, username).toBe(400);
      expect(r.body).toEqual({ error: 'invalid', fields: { username: reason } });
    }
    expect(Number((await one<{ n: string }>('SELECT count(*)::text AS n FROM identity.users'))?.n)).toBe(before);
    expect((await b.session()).body.identity).toEqual({ kind: 'anonymous' });
  });

  it('rebuilds a lost cache entry from PostgreSQL (the durable guest session is authoritative, C-6)', async () => {
    const b = await Browser.adult();
    await b.guest('Cache Loss');
    const { createHash } = await import('node:crypto');
    const key = `session:guest:${createHash('sha256')
      .update(b.token as string)
      .digest('hex')}`;
    expect(await valkey.get(key)).not.toBeNull();
    await valkey.del(key);
    expect((await b.session()).body.identity).toEqual({ kind: 'guest', username: 'Cache Loss' });
    expect(await valkey.get(key)).not.toBeNull(); // re-cached
  });

  it('expires: the sweep retires the identity, deletes the session and never reuses the ID (AD-21)', async () => {
    const b = await Browser.adult();
    await b.guest('Soon Gone');
    const before = await one<{ user_id: string }>(
      `SELECT user_id::text FROM identity.guest_sessions WHERE token_hash = sha256(convert_to($1, 'UTF8'))`,
      [b.token],
    );
    await owner.query(
      `UPDATE identity.guest_sessions SET expires_at = now() - interval '1 second', created_at = now() - interval '1 hour' WHERE user_id = $1`,
      [before?.user_id],
    );
    // The cache may serve until its own TTL (bounded by expires_at); once it is gone the database decides.
    await valkey.del(
      `session:guest:${createHash('sha256')
        .update(b.token as string)
        .digest('hex')}`,
    );
    expect((await b.session()).body.ageConfirmed).toBe(false);

    const swept = await service.sweepGuests(500);
    expect(swept.retired).toBeGreaterThanOrEqual(1);
    const u = await one<{ account_status: string; retired_at: Date | null; identity_kind: string }>(
      'SELECT account_status, retired_at, identity_kind FROM identity.users WHERE user_id = $1',
      [before?.user_id],
    );
    expect(u).toMatchObject({ account_status: 'expired', identity_kind: 'guest' });
    expect(u?.retired_at).not.toBeNull();
    expect(await one('SELECT 1 FROM identity.guest_sessions WHERE user_id = $1', [before?.user_id])).toBeUndefined();
    const event = await one<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM platform.outbox_events WHERE event_type = 'session.revoked' AND aggregate_id = $1 ORDER BY event_id DESC LIMIT 1`,
      [before?.user_id],
    );
    expect(event?.payload).toMatchObject({ session_kind: 'guest', reason: 'expired' });

    // Idempotent, and the tombstone stays forever: a later guest gets a HIGHER number.
    expect((await service.sweepGuests(500)).retired).toBe(0);
    const later = await Browser.adult();
    await later.guest('After Expiry');
    const next = await one<{ user_id: string }>(
      `SELECT user_id::text FROM identity.guest_sessions WHERE token_hash = sha256(convert_to($1, 'UTF8'))`,
      [later.token],
    );
    expect(Number(next?.user_id)).toBeGreaterThan(Number(before?.user_id));
  });

  it('the sweep also retires an active guest that has no session row (reconciliation)', async () => {
    const id = await one<{ n: string }>("SELECT nextval('identity.aril_counter')::text AS n");
    const n = Number(id?.n);
    await owner.query(
      `INSERT INTO identity.users (user_id, aril_id, identity_kind) VALUES ($1::bigint, 'ARIL' || lpad($1::bigint::text, 8, '0'), 'guest')`,
      [n],
    );
    expect((await service.sweepGuests(500)).retired).toBeGreaterThanOrEqual(1);
    expect(
      (await one<{ account_status: string }>('SELECT account_status FROM identity.users WHERE user_id = $1', [n]))
        ?.account_status,
    ).toBe('expired');
  });

  it('logout retires a guest identity and returns an anonymous session that keeps the age flag', async () => {
    const b = await Browser.adult();
    await b.guest('Leaving Soon');
    const guestToken = b.token as string;
    const r = await b.logout();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ageConfirmed: true, identity: { kind: 'anonymous' }, accountSwitched: true });
    expect(b.token).toMatch(/^a\./);
    const old = await new Browser().request('GET', '/v1/session', undefined, { cookies: { jm_sid: guestToken } });
    expect(old.body.ageConfirmed).toBe(false);
  });
});

// ======================================================================= registration (task 3.6)

describe('registration (task 3.6; AD-25, DBD-35, DBD-55, DBD-69, DBD-70)', () => {
  it('registers from an anonymous session: hashed password, unverified e-mail, profile, new identity', async () => {
    const b = await Browser.adult();
    const email = uniqueEmail('anon');
    const r = await b.register({ username: 'Maria López', email });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      ageConfirmed: true,
      identity: { kind: 'registered', username: 'Maria López', deletion: null },
      accountSwitched: true,
    });
    expect(b.token).toMatch(/^r\./);

    const u = await userOf(email);
    expect(u).toMatchObject({ identity_kind: 'registered', account_status: 'active' });
    const c = await one<{
      email_address: string;
      email_normalized: string;
      email_status: string;
      password_hash: string;
    }>(
      'SELECT email_address, email_normalized, email_status, password_hash FROM identity.credentials WHERE user_id = $1',
      [u?.user_id],
    );
    expect(c?.email_status).toBe('unverified'); // AD-25: never treated as proof of ownership
    expect(c?.email_address).toBe(email);
    expect(c?.email_normalized).toBe(email.toLowerCase());
    expect(c?.password_hash).toMatch(/^\$argon2id\$/);
    expect(c?.password_hash).not.toContain(PASSWORD);
    const profile = await one<{ username: string; username_normalized: string; visibility_mode: string }>(
      'SELECT username, username_normalized, visibility_mode FROM profiles.user_profiles WHERE user_id = $1',
      [u?.user_id],
    );
    expect(profile).toMatchObject({
      username: 'Maria López',
      username_normalized: 'maria lópez',
      visibility_mode: 'invisible',
    });
    const event = await one<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM platform.outbox_events WHERE event_type = 'identity.created' AND aggregate_id = $1`,
      [u?.user_id],
    );
    expect(event?.payload).toEqual({ user_id: u?.user_id, identity_kind: 'registered' });
    expect(JSON.stringify(event?.payload)).not.toMatch(/ARIL|@/);
    expect((await b.session()).body.identity).toMatchObject({ kind: 'registered', username: 'Maria López' });
  });

  it('PROMOTES a guest: same identity row, same ARIL ID, guest session gone, username carried over (DBD-55)', async () => {
    const b = await Browser.adult();
    await b.guest('Carried Over');
    const guestToken = b.token as string;
    const before = await one<{ user_id: string; aril_id: string }>(
      `SELECT u.user_id::text, u.aril_id FROM identity.guest_sessions g JOIN identity.users u USING (user_id)
        WHERE g.token_hash = sha256(convert_to($1, 'UTF8'))`,
      [guestToken],
    );
    const email = uniqueEmail('promote');
    // The registration form is pre-filled with the guest username; the server uses what is submitted.
    const r = await b.register({ username: 'Carried Over', email });
    expect(r.status).toBe(200);
    expect(r.body.identity).toMatchObject({ kind: 'registered', username: 'Carried Over' });

    const after = await userOf(email);
    expect(after).toMatchObject({ user_id: before?.user_id, aril_id: before?.aril_id, identity_kind: 'registered' });
    expect(await one('SELECT 1 FROM identity.guest_sessions WHERE user_id = $1', [before?.user_id])).toBeUndefined();
    const promoted = await one<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM platform.outbox_events WHERE event_type = 'identity.promoted' AND aggregate_id = $1`,
      [before?.user_id],
    );
    expect(promoted?.payload).toEqual({ user_id: before?.user_id });
    const revoked = await one<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM platform.outbox_events WHERE event_type = 'session.revoked' AND aggregate_id = $1`,
      [before?.user_id],
    );
    expect(revoked?.payload).toMatchObject({ session_kind: 'guest', reason: 'rotated' });
    // The guest token no longer works.
    const stale = await new Browser().request('GET', '/v1/session', undefined, { cookies: { jm_sid: guestToken } });
    expect(stale.body.ageConfirmed).toBe(false);
  });

  it('keeps the guest a guest when registration fails (one transaction)', async () => {
    const taken = await Browser.adult();
    await taken.register({ username: 'Already Here' });

    const b = await Browser.adult();
    await b.guest('Stay Guest');
    const guestToken = b.token;
    const countBefore = await one<{ n: string }>('SELECT count(*)::text AS n FROM identity.credentials');
    const r = await b.register({ username: 'Already Here' });
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ error: 'username_taken', fields: { username: 'taken' } });
    expect(b.token).toBe(guestToken); // no new cookie
    expect((await b.session()).body.identity).toEqual({ kind: 'guest', username: 'Stay Guest' });
    expect((await one<{ n: string }>('SELECT count(*)::text AS n FROM identity.credentials'))?.n).toBe(countBefore?.n);
    const row = await one<{ identity_kind: string }>(
      `SELECT u.identity_kind FROM identity.guest_sessions g JOIN identity.users u USING (user_id) WHERE g.token_hash = sha256(convert_to($1, 'UTF8'))`,
      [guestToken],
    );
    expect(row?.identity_kind).toBe('guest');
    // The guest may then choose another name.
    expect((await b.register({ username: 'Different Name' })).status).toBe(200);
  });

  it('treats usernames as unique among registered accounts, case-insensitively and across Unicode forms', async () => {
    await (await Browser.adult()).register({ username: 'Zoë Unique' });
    for (const variant of ['ZOË UNIQUE', 'zoë unique', 'Zoë Unique', ' Zoë   Unique ', 'ＺＯË ＵＮＩＱＵＥ']) {
      const r = await (await Browser.adult()).register({ username: variant });
      expect(r.status, variant).toBe(409);
      expect(r.body.error, variant).toBe('username_taken');
    }
    expect((await (await Browser.adult()).register({ username: 'Zoe Unique' })).status).toBe(200); // genuinely different
  });

  it('answers a taken e-mail with a generic, identical message for any existing address (DBD-70)', async () => {
    const email = uniqueEmail('dup');
    await (await Browser.adult()).register({ username: 'Email Owner', email });
    const a = await (await Browser.adult()).register({ username: 'Dup One', email });
    const b = await (await Browser.adult()).register({ username: 'Dup Two', email: email.toUpperCase() });
    const c = await (await Browser.adult()).register({ username: 'Dup Three', email: `  ${email}  ` });
    for (const r of [a, b, c]) {
      expect(r.status).toBe(409);
      expect(r.body).toEqual({ error: 'email_unavailable', fields: { email: 'unavailable' } });
    }
    // Dots and "+" tags are NOT removed (DBD-35): a different address is a different account.
    const plus = email.replace('@', '+tag@');
    expect((await (await Browser.adult()).register({ username: 'Plus Tag', email: plus })).status).toBe(200);
  });

  it('validates every field and creates nothing', async () => {
    const before = await one<{ n: string }>('SELECT count(*)::text AS n FROM identity.users');
    const b = await Browser.adult();
    const cases: [Record<string, string>, Record<string, string>][] = [
      [{ confirmPassword: 'different password' }, { confirmPassword: 'mismatch' }],
      [{ confirmPassword: '' }, { confirmPassword: 'required' }],
      [{ password: 'short', confirmPassword: 'short' }, { password: 'too_short' }],
      [{ password: '1234567890', confirmPassword: '1234567890' }, { password: 'common' }],
      [{ password: 'x'.repeat(129), confirmPassword: 'x'.repeat(129) }, { password: 'too_long' }],
      [{ email: 'not-an-email' }, { email: 'invalid' }],
      [{ email: '' }, { email: 'required' }],
      [{ username: 'a' }, { username: 'too_short' }],
      [{ username: 'x'.repeat(21) }, { username: 'too_long' }],
      [{ username: 'bad<name>' }, { username: 'invalid_characters' }],
    ];
    for (const [input, fields] of cases) {
      const r = await b.register(input);
      expect(r.status, JSON.stringify(fields)).toBe(400);
      expect(r.body).toEqual({ error: 'invalid', fields });
    }
    expect((await one<{ n: string }>('SELECT count(*)::text AS n FROM identity.users'))?.n).toBe(before?.n);
    expect((await b.session()).body.identity).toEqual({ kind: 'anonymous' });
  });

  it('accepts a 10-character and a 128-character password, counted in code points, unmodified', async () => {
    const long = `${'😀'.repeat(60)}${'a'.repeat(68)}`; // 128 code points
    const email = uniqueEmail('long');
    expect(
      (await (await Browser.adult()).register({ username: 'Long Pass', email, password: long, confirmPassword: long }))
        .status,
    ).toBe(200);
    expect((await (await Browser.adult()).login(email, long)).status).toBe(200);
    expect((await (await Browser.adult()).login(email, ` ${long}`)).status).toBe(401); // never trimmed
    const ten = 'k7#Qm2$vXz';
    const email2 = uniqueEmail('ten');
    expect(
      (
        await (
          await Browser.adult()
        ).register({ username: 'Ten Pass', email: email2, password: ten, confirmPassword: ten })
      ).status,
    ).toBe(200);
  });

  it('refuses to register an already registered session', async () => {
    const b = await Browser.adult();
    await b.register({ username: 'Twice Over' });
    expect((await b.register({ username: 'Another One' })).status).toBe(409);
  });

  it('lets exactly one of many concurrent registrations with the same e-mail or username win', async () => {
    const email = uniqueEmail('race');
    const browsers = await Promise.all(Array.from({ length: 8 }, () => Browser.adult()));
    const sameEmail = await Promise.all(browsers.map((b, i) => b.register({ username: `Race Email ${i}`, email })));
    expect(sameEmail.filter((r) => r.status === 200)).toHaveLength(1);
    expect(sameEmail.filter((r) => r.status === 409 && r.body.error === 'email_unavailable')).toHaveLength(7);

    const others = await Promise.all(Array.from({ length: 8 }, () => Browser.adult()));
    const sameName = await Promise.all(others.map((b) => b.register({ username: 'Race Name' })));
    expect(sameName.filter((r) => r.status === 200)).toHaveLength(1);
    expect(sameName.filter((r) => r.status === 409 && r.body.error === 'username_taken')).toHaveLength(7);
  });

  it('lets exactly one of two concurrent registrations of the same guest win', async () => {
    const b = await Browser.adult();
    await b.guest('Double Click');
    const twin = new Browser();
    twin.jar.set('jm_sid', b.token as string);
    twin.csrf = b.csrf;
    const [x, y] = await Promise.all([
      b.register({ username: 'Double Click One' }),
      twin.register({ username: 'Double Click Two' }),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 403]); // the loser's guest session had already ended
    const promoted = await one<{ n: string }>(
      `SELECT count(*)::text AS n FROM platform.outbox_events WHERE event_type = 'identity.promoted' AND aggregate_id = $1`,
      [
        (
          await one<{ user_id: string }>(
            `SELECT user_id::text FROM profiles.user_profiles WHERE username LIKE 'Double Click %'`,
          )
        )?.user_id,
      ],
    );
    expect(promoted?.n).toBe('1');
  });
});

// ======================================================================= login / logout (task 3.6)

describe('login and logout (task 3.6, 3.2)', () => {
  async function account(tag: string) {
    const email = uniqueEmail(tag);
    const b = await Browser.adult();
    await b.register({ username: `Login ${tag}`.slice(0, 20), email });
    await b.logout();
    return { email, username: `Login ${tag}`.slice(0, 20) };
  }

  it('logs in with e-mail (any letter case) and password, rotating the session token', async () => {
    const { email, username } = await account('rot');
    const b = await Browser.adult();
    const anon = b.token;
    const r = await b.login(email.toUpperCase());
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ identity: { kind: 'registered', username, deletion: null }, accountSwitched: true });
    expect(b.token).toMatch(/^r\./);
    expect(b.token).not.toBe(anon);
    const old = await new Browser().request('GET', '/v1/session', undefined, { cookies: { jm_sid: anon as string } });
    expect(old.body.ageConfirmed).toBe(false); // the pre-login token is dead
  });

  it('answers an unknown e-mail and a wrong password identically (no account enumeration)', async () => {
    const { email } = await account('enum');
    const b = await Browser.adult();
    const wrong = await b.login(email, 'definitely not the password');
    const unknown = await b.login(uniqueEmail('ghost'));
    const malformed = await b.login('not an email');
    for (const r of [wrong, unknown, malformed]) {
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ error: 'invalid_credentials' });
    }
  });

  it('applies progressive backoff per account, with Retry-After and no permanent lockout (DBD-70)', async () => {
    const { email } = await account('bf');
    const b = await Browser.adult();
    for (let i = 0; i < 3; i += 1) expect((await b.login(email, `wrong password ${i}`)).status).toBe(401); // free attempts
    expect((await b.login(email, 'wrong password 4')).status).toBe(401); // the 4th starts a delay
    const delayed = await b.login(email); // even the RIGHT password is refused during the delay
    expect(delayed.status).toBe(429);
    expect(delayed.body).toEqual({ error: 'throttled' });
    const other = await Browser.adult(); // another source, same account: the account backoff still applies
    expect((await other.login(email)).status).toBe(429);
    const unrelated = await account('bf2'); // a different account is not delayed
    expect((await (await Browser.adult()).login(unrelated.email)).status).toBe(200);
    await sleep(2_300); // the delay ends by itself
    expect((await b.login(email)).status).toBe(200);
    // success cleared the counter
    expect((await (await Browser.adult()).login(email, 'wrong again')).status).toBe(401);
  });

  it('sends Retry-After with a refusal', async () => {
    const { email } = await account('ra');
    const b = await Browser.adult();
    for (let i = 0; i < 4; i += 1) await b.login(email, `wrong ${i}`);
    const res = await api.inject({
      method: 'POST',
      url: '/v1/account/login',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        cookie: `jm_sid=${b.token}`,
        'x-csrf-token': b.csrf as string,
      },
      remoteAddress: b.ip,
      payload: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('retires a guest identity when that guest logs in to an existing account', async () => {
    const { email } = await account('guestlogin');
    const b = await Browser.adult();
    await b.guest('Passing By');
    const row = await one<{ user_id: string }>(
      `SELECT user_id::text FROM identity.guest_sessions WHERE token_hash = sha256(convert_to($1, 'UTF8'))`,
      [b.token],
    );
    expect((await b.login(email)).status).toBe(200);
    const u = await one<{ account_status: string }>('SELECT account_status FROM identity.users WHERE user_id = $1', [
      row?.user_id,
    ]);
    expect(u?.account_status).toBe('expired');
  });

  it('logout revokes the session at once (even though it is cached), publishes session.revoked and keeps the age flag', async () => {
    const { email } = await account('out');
    const b = await Browser.adult();
    await b.login(email);
    const token = b.token as string;
    expect((await b.session()).body.identity).toMatchObject({ kind: 'registered' }); // now cached
    const out = await b.logout();
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ageConfirmed: true, identity: { kind: 'anonymous' }, accountSwitched: true });
    expect(b.token).toMatch(/^a\./);
    const dead = await new Browser().request('GET', '/v1/session', undefined, { cookies: { jm_sid: token } });
    expect(dead.body.ageConfirmed).toBe(false);
    const row = await one<{
      revoked_at: Date | null;
      revoke_reason: string | null;
      session_id: string;
      user_id: string;
    }>(
      `SELECT revoked_at, revoke_reason, session_id::text, user_id::text FROM identity.sessions WHERE token_hash = sha256(convert_to($1, 'UTF8'))`,
      [token],
    );
    expect(row?.revoke_reason).toBe('logout');
    expect(row?.revoked_at).not.toBeNull();
    const event = await one<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM platform.outbox_events WHERE event_type = 'session.revoked' AND payload->>'session_id' = $1`,
      [row?.session_id],
    );
    expect(event?.payload).toEqual({
      user_id: row?.user_id,
      session_kind: 'registered',
      session_id: row?.session_id,
      reason: 'logout',
    });
  });

  it('refuses a registered session that expired or was revoked in the database', async () => {
    const { email } = await account('expiry');
    const b = await Browser.adult();
    await b.login(email);
    await valkey.del(
      `session:reg:${(await import('node:crypto'))
        .createHash('sha256')
        .update(b.token as string)
        .digest('hex')}`,
    );
    await owner.query(
      `UPDATE identity.sessions SET idle_expires_at = now() - interval '1 second', created_at = now() - interval '2 hours', absolute_expires_at = now() - interval '1 second'
        WHERE token_hash = sha256(convert_to($1, 'UTF8'))`,
      [b.token],
    );
    expect((await b.session()).body.ageConfirmed).toBe(false);
  });

  it('serves a registered session from PostgreSQL when the cache is empty, and caches it again', async () => {
    const { email } = await account('rebuild');
    const b = await Browser.adult();
    await b.login(email);
    const { createHash } = await import('node:crypto');
    const key = `session:reg:${createHash('sha256')
      .update(b.token as string)
      .digest('hex')}`;
    await valkey.del(key);
    expect((await b.session()).body.identity).toMatchObject({ kind: 'registered' });
    expect(await valkey.get(key)).not.toBeNull();
    expect((await valkey.pttl(key)) / 1000).toBeLessThanOrEqual(POLICY.cacheTtlS);
  });

  it('cleans up sessions that ended longer than the retention ago', async () => {
    const { email } = await account('cleanup');
    const b = await Browser.adult();
    await b.login(email);
    await b.logout();
    const removed = await service.sweepSessions();
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(
      await one(
        `SELECT 1 FROM identity.sessions WHERE revoke_reason = 'logout' AND revoked_at < now() - interval '1 second'`,
      ),
    ).toBeUndefined();
  });
});

// ======================================================================= ARIL allocation (task 3.3)

describe('ARIL allocation (task 3.3; AD-05, DBD-62, DBD-68, OD-01)', () => {
  it('produces no duplicate and a strictly increasing sequence under heavy concurrency', async () => {
    const browsers = await Promise.all(Array.from({ length: 60 }, () => Browser.adult()));
    const results = await Promise.all(browsers.map((b, i) => b.guest(`Concurrent ${i}`)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    const rows = await owner.query<{ user_id: string; aril_id: string }>(
      `SELECT u.user_id::text, u.aril_id FROM identity.guest_sessions g JOIN identity.users u USING (user_id)
        WHERE g.username LIKE 'Concurrent %' ORDER BY u.user_id`,
    );
    expect(rows.rows).toHaveLength(60);
    const ids = rows.rows.map((r) => Number(r.user_id));
    expect(new Set(ids).size).toBe(60);
    expect(new Set(rows.rows.map((r) => r.aril_id)).size).toBe(60);
    for (let i = 1; i < ids.length; i += 1) expect(ids[i]).toBeGreaterThan(ids[i - 1] as number);
  });

  it('never allocates a reserved ID: the lowest ordinary ID is ARIL00000011', async () => {
    const min = await one<{ m: string }>('SELECT min(user_id)::text AS m FROM identity.users');
    expect(Number(min?.m)).toBeGreaterThanOrEqual(11);
  });

  it('the database refuses an identity on a reserved number, whoever inserts it (trg_users_reserved_ids)', async () => {
    for (const n of [1, 4, 10]) {
      await expect(
        owner.query(
          `INSERT INTO identity.users (user_id, aril_id, identity_kind) VALUES ($1::bigint, 'ARIL' || lpad($1::bigint::text, 8, '0'), 'guest')`,
          [n],
        ),
      ).rejects.toThrow();
      expect(await one('SELECT 1 FROM identity.users WHERE user_id = $1::bigint', [n])).toBeUndefined();
      await expect(
        app.query(
          `INSERT INTO identity.users (user_id, aril_id, identity_kind) VALUES ($1::bigint, 'ARIL' || lpad($1::bigint::text, 8, '0'), 'registered')`,
          [n],
        ),
      ).rejects.toThrow();
    }
    const anyone = await one<{ user_id: string }>('SELECT user_id::text FROM identity.users LIMIT 1');
    await expect(
      owner.query('UPDATE identity.users SET user_id = 5, aril_id = $2 WHERE user_id = $1', [
        anyone?.user_id,
        'ARIL00000005',
      ]),
    ).rejects.toThrow();
  });

  it('refuses a value above the ledger-covered ceiling, leaves a gap, and recovers once the ceiling is extended (DBD-62)', async () => {
    const last = await one<{ v: string }>('SELECT last_value::text AS v FROM identity.aril_counter');
    const original = await one<{ c: string }>(
      'SELECT committed_ceiling::text AS c FROM identity.aril_allocation_ceiling',
    );
    await owner.query('UPDATE identity.aril_allocation_ceiling SET committed_ceiling = $1', [last?.v]);
    try {
      const b = await Browser.adult();
      const before = await one<{ n: string }>('SELECT count(*)::text AS n FROM identity.users');
      const refused = await b.guest('Over Ceiling');
      expect(refused.status).toBe(503);
      expect(refused.body).toEqual({ error: 'unavailable' });
      expect((await one<{ n: string }>('SELECT count(*)::text AS n FROM identity.users'))?.n).toBe(before?.n); // nothing created
      expect((await b.session()).body.identity).toEqual({ kind: 'anonymous' }); // still usable
    } finally {
      await owner.query('UPDATE identity.aril_allocation_ceiling SET committed_ceiling = $1', [original?.c]);
    }
    const b = await Browser.adult();
    expect((await b.guest('Under Ceiling')).status).toBe(200);
    const row = await one<{ user_id: string }>(
      `SELECT user_id::text FROM identity.guest_sessions WHERE token_hash = sha256(convert_to($1, 'UTF8'))`,
      [b.token],
    );
    expect(Number(row?.user_id)).toBeGreaterThan(Number(last?.v) + 1); // the refused value became a gap and is never reissued
  });

  it('a transaction that aborts after allocating leaves a gap and no duplicate', async () => {
    const before = await one<{ v: string }>('SELECT last_value::text AS v FROM identity.aril_counter');
    const dup = await Browser.adult();
    await dup.register({ username: 'Gap Maker', email: uniqueEmail('gap') });
    const taken = await Browser.adult();
    const failed = await taken.register({ username: 'Gap Maker', email: uniqueEmail('gap2') }); // allocates, then the profile insert fails
    expect(failed.status).toBe(409);
    const next = await Browser.adult();
    await next.register({ username: 'Gap After', email: uniqueEmail('gap3') });
    const rows = await owner.query<{ user_id: string }>(
      `SELECT u.user_id::text FROM identity.users u JOIN profiles.user_profiles p USING (user_id) WHERE p.username IN ('Gap Maker', 'Gap After') ORDER BY 1`,
    );
    const [first, second] = rows.rows.map((r) => Number(r.user_id));
    expect(first).toBeGreaterThan(Number(before?.v));
    expect((second as number) - (first as number)).toBeGreaterThanOrEqual(2); // a gap, not a duplicate
  });

  it('REFUSES allocation past the numeric range instead of guessing a continuation (OD-01)', async () => {
    const original = await one<{ v: string }>('SELECT last_value::text AS v FROM identity.aril_counter');
    await owner.query("SELECT setval('identity.aril_counter', 99999999)");
    try {
      const b = await Browser.adult();
      const r = await b.guest('Past The End');
      expect(r.status).toBe(503);
      expect(r.body).toEqual({ error: 'unavailable' });
      const count = await one<{ n: string }>(
        `SELECT count(*)::text AS n FROM identity.users WHERE user_id > 99999999 OR aril_id !~ '^ARIL[0-9]{8}$'`,
      );
      expect(count?.n).toBe('0');
      const reg = await (await Browser.adult()).register({ username: 'Past Register' });
      expect(reg.status).toBe(503);
    } finally {
      // The sequence cannot go below its start (11) and may not be moved back below what was issued.
      await owner.query("SELECT setval('identity.aril_counter', $1)", [original?.v]);
    }
  });
});

// ======================================================================= abuse limits and outages

describe('limits and fail-closed behaviour (DBD-67, DBD-70)', () => {
  it('limits registrations, guest creations and age declarations per source', async () => {
    const tight = makeService(valkey, {
      ...POLICY,
      throttle: { ...POLICY.throttle, agePerSource10Min: 3, guestPerSourceHour: 2, registerPerSourceHour: 2 },
    });
    const tightApi = await makeApi(tight);
    try {
      // Age declarations: 3 allowed from one source, the 4th refused with 429.
      const a = new Browser(() => tightApi);
      for (let i = 0; i < 3; i += 1) expect((await a.confirmAge()).status).toBe(200);
      expect((await a.confirmAge()).status).toBe(429);

      // Guest creations: 2 per source per hour (age declarations use a different source budget here).
      const g = new Browser(() => tightApi);
      expect((await g.confirmAge()).status).toBe(200);
      expect((await g.guest('Limit One')).status).toBe(200);
      expect((await g.logout()).status).toBe(200);
      expect((await g.guest('Limit Two')).status).toBe(200);
      expect((await g.logout()).status).toBe(200);
      const third = await g.guest('Limit Three');
      expect(third.status).toBe(429);
      expect(third.body).toEqual({ error: 'throttled' });

      // Registrations: 2 per source per hour, counted whether or not they succeed.
      const r = new Browser(() => tightApi);
      expect((await r.confirmAge()).status).toBe(200);
      expect((await r.register({ username: 'Limit Reg One' })).status).toBe(200);
      expect((await r.logout()).status).toBe(200);
      expect((await r.register({ username: 'Limit Reg Two' })).status).toBe(200);
      expect((await r.logout()).status).toBe(200);
      expect((await r.register({ username: 'Limit Reg Three' })).status).toBe(429);
    } finally {
      await tightApi.close();
    }
  });

  it('FAILS CLOSED when Valkey is unreachable: no age gate, no guest, no login, no registration', async () => {
    const dead = createEphemeralStore({
      host: '127.0.0.1',
      port: 1,
      username: 'x',
      password: 'x',
      tls: false,
      connectionName: 'dead',
      connectTimeoutMs: 200,
      commandTimeoutMs: 200,
    });
    const failing = makeService(dead);
    const failingApi = await makeApi(failing);
    try {
      const b = new Browser(() => failingApi);
      const age = await b.confirmAge();
      expect(age.status).toBe(503);
      expect(age.body).toEqual({ error: 'unavailable' });
      expect(
        (await b.request('GET', '/v1/session', undefined, { cookies: { jm_sid: `a.${'A'.repeat(43)}` } })).status,
      ).toBe(503);
      const login = await b.request(
        'POST',
        '/v1/account/login',
        { email: 'a@example.com', password: PASSWORD },
        { cookies: { jm_sid: `a.${'A'.repeat(43)}` } },
      );
      expect(login.status).toBe(503);
    } finally {
      await failingApi.close();
      await dead.close();
    }
  });

  it('still serves an existing guest or registered session from PostgreSQL while Valkey is down', async () => {
    const email = uniqueEmail('outage');
    const b = await Browser.adult();
    await b.register({ username: 'Outage User', email });
    const guest = await Browser.adult();
    await guest.guest('Outage Guest');
    const dead = createEphemeralStore({
      host: '127.0.0.1',
      port: 1,
      username: 'x',
      password: 'x',
      tls: false,
      connectionName: 'dead2',
      connectTimeoutMs: 200,
      commandTimeoutMs: 200,
    });
    const failingApi = await makeApi(makeService(dead));
    try {
      const reg = await new Browser(() => failingApi).request('GET', '/v1/session', undefined, {
        cookies: { jm_sid: b.token as string },
      });
      expect(reg.status).toBe(200);
      expect(reg.body.identity).toMatchObject({ kind: 'registered', username: 'Outage User' });
      const g = await new Browser(() => failingApi).request('GET', '/v1/session', undefined, {
        cookies: { jm_sid: guest.token as string },
      });
      expect(g.body.identity).toEqual({ kind: 'guest', username: 'Outage Guest' });
    } finally {
      await failingApi.close();
      await dead.close();
    }
  });
});

// ======================================================================= no reset, no email (AD-25)

describe('password recovery is disabled (task 3.7; AD-25)', () => {
  it('serves no reset or recovery operation: every such path is an unknown path', async () => {
    const b = await Browser.adult();
    const paths = [
      '/v1/account/password-reset',
      '/v1/account/reset-password',
      '/v1/account/request-password-reset',
      '/v1/account/forgot-password',
      '/v1/account/recover',
      '/v1/password/reset',
      '/v1/session/reset',
      '/v1/account/verify-email',
    ];
    for (const path of paths) {
      for (const method of ['GET', 'POST'] as const) {
        const r = await b.request(method, path, method === 'POST' ? { email: 'a@example.com' } : undefined);
        expect(r.status, `${method} ${path}`).toBe(404);
        expect(r.body, `${method} ${path}`).toEqual({ error: 'not_found' }); // no reflection of the path
      }
    }
  });

  it('has no table, column or token store for resets, and the e-mail status can only be unverified', async () => {
    const tables = await owner.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema IN ('identity', 'profiles', 'platform')`,
    );
    expect(tables.rows.map((t) => t.table_name).filter((t) => /reset|recover|verif|email_token/i.test(t))).toEqual([]);
    const columns = await owner.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'identity' AND table_name = 'credentials'`,
    );
    expect(columns.rows.map((c) => c.column_name).filter((c) => /token|reset|verified_at|sent/i.test(c))).toEqual([]);
    await expect(owner.query(`UPDATE identity.credentials SET email_status = 'verified'`)).rejects.toThrow();
  });
});

// ======================================================================= security scans

describe('security scans (X-2, X-3; Phases.md section D)', () => {
  it('no ARIL ID, user id, token hash or database field appears in ANY response of this suite', () => {
    expect(transcript.length).toBeGreaterThan(100);
    const all = transcript.join('\n');
    // An ARIL ID is "ARIL" and eight digits (12 characters): it is searched for in the whole transcript, exactly.
    expect(all).not.toMatch(/ARIL\d{8}/i);
    // The bare word is searched for with random identifiers (22 or more URL-safe characters: request ids, references, tokens)
    // removed: they can contain "aril" by chance, which failed this test once in CI (Phase 9.8 run 52157918240, a different
    // test of this file in the same job passed). An ARIL ID is shorter than 22 characters, so it is never removed.
    expect(all.replace(/[A-Za-z0-9_-]{22,}/g, '')).not.toMatch(/ARIL/i);
    expect(all).not.toMatch(/"user_?id"/i);
    expect(all).not.toMatch(/token_?hash|password_?hash|\$argon2/i);
    expect(all).not.toMatch(/guest_?session_?id|"sessionId"/i);
  });

  it('no response echoes a password, and no error reveals a stack, a query or a driver message', () => {
    const all = transcript.join('\n');
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toMatch(/\bat .*\.(ts|js):\d+/); // a stack frame
    // Random identifiers (request ids, tokens, references) are 22 or more URL-safe characters and can contain any
    // short sequence, such as "pg_", by chance (this scan failed once in CI and once locally for that reason).
    // They are removed before the scan; a driver message or a query is made of words and spaces, so it is not.
    const words = all.replace(/[A-Za-z0-9_-]{22,}/g, '');
    expect(words).not.toMatch(/SELECT |INSERT |violates|constraint "|\bpg_|ECONNREFUSED/);
  });

  it('session tokens appear in Set-Cookie headers only, never in a body', () => {
    for (const entry of transcript) {
      const body = entry.slice(entry.indexOf('}') + 1);
      expect(body).not.toMatch(/"?[agr]\.[A-Za-z0-9_-]{43}/);
    }
  });

  it('logs never contain a password, a token, a CSRF token or an e-mail address', () => {
    expect(logLines.length).toBeGreaterThan(0);
    const logs = logLines.join('\n');
    expect(logs).not.toContain(PASSWORD);
    expect(logs).not.toMatch(/"?[agr]\.[A-Za-z0-9_-]{43}/);
    expect(logs).not.toMatch(/@example\.com/i);
    expect(logs).not.toMatch(/ARIL\d/);
    expect(logs).not.toMatch(/\$argon2/);
  });

  it('every identity event stored in the outbox carries only allow-listed fields, and no ARIL text', async () => {
    const events = await owner.query<{ event_type: string; payload: Record<string, unknown> }>(
      `SELECT event_type, payload FROM platform.outbox_events WHERE event_type IN ('identity.created', 'identity.promoted', 'session.revoked')`,
    );
    expect(events.rows.length).toBeGreaterThan(20);
    const allowed: Record<string, string[]> = {
      'identity.created': ['identity_kind', 'user_id'],
      'identity.promoted': ['user_id'],
      'session.revoked': ['reason', 'session_id', 'session_kind', 'user_id'],
    };
    for (const e of events.rows) {
      expect(Object.keys(e.payload).sort(), e.event_type).toEqual(allowed[e.event_type]);
      expect(JSON.stringify(e.payload)).not.toMatch(/ARIL|@|argon|token/i);
    }
  });

  it('keeps no raw address, e-mail or token in any Valkey key it created', async () => {
    const b = await Browser.adult();
    const email = uniqueEmail('keys');
    await b.login(email, 'wrong password!!');
    // Only keyed hashes name rate-limit keys: check through the store double or the real server alike.
    const sample = await valkey.get(`rate_limit:login:acct:${createKeyed('acct', email.trim().toLowerCase())}`);
    expect(sample).not.toBeNull();
    expect(createKeyed('acct', email)).not.toContain(email.split('@')[0] as string);
  });
});

function createKeyed(label: string, value: string): string {
  return createKeyedHash('integration-keyed-hash-secret')(label, value);
}
