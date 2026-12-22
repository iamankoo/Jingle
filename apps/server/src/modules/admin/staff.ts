/**
 * Staff accounts and staff sessions (tasks 8.5 and 8.6). Staff are NOT user accounts: they have their own table,
 * sign-in and short-lived sessions, so no username or ARIL ID ever carries a staff right.
 *
 * Sign-in needs a password (Argon2id) and a one-time code (interim answer to OD-18, the stricter option). A session
 * ends after an idle time, after an absolute time, on sign-out, and as soon as the account is disabled or changed.
 * Destructive actions need the password and a fresh code again ("step-up").
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DurableStore, Queryable } from '../../infra/durable/durable-store.js';
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import { checkPassword, withinPasswordLimit, type PasswordHasher } from '../identity-access/index.js';
import { appendAudit } from './audit.js';
import { departmentsOf, setDepartmentsIn } from './departments.js';
import { FOUNDER_PERMISSIONS, PERMISSIONS, ROLE_PERMISSIONS, type Permission, type Role } from './permissions.js';
import { matchTotp, newTotpSecret, otpauthUri, seal, unseal } from './totp.js';

export type AdminErrorCode =
  'unauthorized' | 'forbidden' | 'step_up_required' | 'invalid' | 'not_found' | 'conflict' | 'throttled';
export class AdminError extends Error {
  override readonly name = 'AdminError';
  constructor(
    readonly code: AdminErrorCode,
    readonly fields?: Readonly<Record<string, string>>,
  ) {
    super(code);
  }
}

export const STAFF_PASSWORD_MIN = 12;
const LOGIN_RE = /^[a-z0-9][a-z0-9._-]{2,39}$/;

export interface StaffSessionSettings {
  readonly idleMs: number;
  readonly absoluteMs: number;
  readonly stepUpMs: number;
  readonly loginAttemptsPer15Min: number;
  readonly sourceAttemptsPer15Min: number;
}
export const DEFAULT_STAFF_SESSION: StaffSessionSettings = {
  idleMs: 15 * 60_000,
  absoluteMs: 8 * 3_600_000,
  stepUpMs: 5 * 60_000,
  loginAttemptsPer15Min: 5,
  sourceAttemptsPer15Min: 30,
};

export interface StaffPrincipal {
  readonly adminId: number;
  readonly login: string;
  readonly displayName: string;
  readonly role: Role;
  readonly permissions: ReadonlySet<Permission>;
  /** The default dashboard focus (department codes); empty means the whole platform. Never an access limit. */
  readonly departments: readonly string[];
  readonly csrfToken: string;
  readonly steppedUp: boolean;
  readonly sessionKey: string;
}

interface StoredSession {
  readonly adminId: number;
  readonly version: number;
  readonly createdAt: number;
  readonly csrf: string;
  readonly stepUpUntil: number;
}

interface AdminRow extends Record<string, unknown> {
  admin_id: string;
  login_name: string;
  display_name: string;
  role: Role;
  status: 'active' | 'disabled';
  password_hash: string;
  totp_secret_sealed: Buffer;
  row_version: number;
}

export interface StaffDeps {
  readonly durable: DurableStore;
  readonly ephemeral: EphemeralStore;
  readonly hasher: PasswordHasher;
  /** Seals the TOTP secrets (ADMIN_SECRET_KEY). */
  readonly secretKey: string;
  readonly settings?: StaffSessionSettings;
  readonly now?: () => number;
}

const sha = (value: string): string => createHash('sha256').update(value).digest('hex');
export const sameToken = (a: string, b: string): boolean => timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));
export const normalizeLogin = (login: string): string => login.trim().toLowerCase();

function assertStaffPassword(password: string): void {
  if ([...password].length < STAFF_PASSWORD_MIN || !checkPassword(password).ok) {
    throw new AdminError('invalid', { password: 'weak' });
  }
}

async function permissionsOf(db: Queryable, adminId: number, role: Role): Promise<ReadonlySet<Permission>> {
  if (role === 'super_admin') return new Set(PERMISSIONS);
  const rows = (
    await db.query<{ permission_code: string }>(
      'SELECT permission_code FROM administration.admin_permissions WHERE admin_id = $1',
      [adminId],
    )
  ).rows;
  // `staff.manage` is listed only if the bootstrap (or the database owner) recorded it; the console never grants it.
  return new Set(PERMISSIONS.filter((p) => rows.some((r) => r.permission_code === p)));
}

export function createStaffService(deps: StaffDeps) {
  const { durable, ephemeral, hasher, secretKey } = deps;
  const settings = deps.settings ?? DEFAULT_STAFF_SESSION;
  const now = deps.now ?? Date.now;

  const byLogin = async (db: Queryable, login: string): Promise<AdminRow | undefined> =>
    (await db.query<AdminRow>('SELECT * FROM administration.admin_users WHERE login_name_normalized = $1', [login]))
      .rows[0];
  const byId = async (db: Queryable, adminId: number): Promise<AdminRow | undefined> =>
    (await db.query<AdminRow>('SELECT * FROM administration.admin_users WHERE admin_id = $1', [adminId])).rows[0];

  /** Password and one-time code of an active account. A code is accepted once. */
  async function verifyFactors(row: AdminRow | undefined, password: string, code: string): Promise<boolean> {
    if (!withinPasswordLimit(password)) return false;
    if (!row || row.status !== 'active') {
      await hasher.verifyUnknown(password);
      return false;
    }
    if (!(await hasher.verify(row.password_hash, password))) return false;
    const step = matchTotp(unseal(secretKey, row.totp_secret_sealed), code, now());
    if (step === null) return false;
    const used = await durable.query(
      'UPDATE administration.admin_users SET totp_last_step = $2 WHERE admin_id = $1 AND totp_last_step < $2',
      [row.admin_id, step],
    );
    return used.rowCount === 1;
  }

  async function audit(adminId: number | null, action: string, outcome: 'allowed' | 'denied', requestId?: string) {
    await durable.transaction((tx) =>
      appendAudit(tx, {
        actorAdminId: adminId,
        action,
        outcome,
        requestId,
        ...(adminId === null ? {} : { target: { kind: 'staff', id: String(adminId) } }),
      }),
    );
  }

  /** Counts an attempt; fails closed when the counter store is down. */
  async function throttle(key: string, max: number): Promise<void> {
    if ((await ephemeral.incr(`rate_limit:admin:${key}`, 15 * 60_000)) > max) throw new AdminError('throttled');
  }

  /** Creates an account on the caller's transaction and returns the one-time authenticator link. */
  async function insertStaff(
    tx: Queryable,
    input: {
      login: string;
      displayName: string;
      password: string;
      role: Role;
      createdBy: number | null;
      /** The starting permissions; the role default when omitted. */
      permissions?: readonly Permission[];
    },
  ): Promise<{ readonly adminId: number; readonly otpauth: string }> {
    const login = normalizeLogin(input.login);
    if (!LOGIN_RE.test(login)) throw new AdminError('invalid', { login: 'invalid' });
    const displayName = input.displayName.trim();
    if (displayName === '' || displayName.length > 80) throw new AdminError('invalid', { displayName: 'invalid' });
    assertStaffPassword(input.password);
    if (await byLogin(tx, login)) throw new AdminError('conflict', { login: 'taken' });
    const secret = newTotpSecret();
    const inserted = (
      await tx.query<{ admin_id: string }>(
        `INSERT INTO administration.admin_users
           (login_name, login_name_normalized, display_name, role, password_hash, totp_secret_sealed, created_by_admin_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING admin_id`,
        [
          input.login.trim(),
          login,
          displayName,
          input.role,
          await hasher.hash(input.password),
          seal(secretKey, secret),
          input.createdBy,
        ],
      )
    ).rows[0];
    if (!inserted) throw new AdminError('conflict');
    const id = inserted.admin_id;
    for (const code of input.permissions ?? ROLE_PERMISSIONS[input.role]) {
      await tx.query(
        `INSERT INTO administration.admin_permissions (admin_id, permission_code, granted_by_admin_id)
         VALUES ($1, $2, $3)`,
        [id, code, input.createdBy],
      );
    }
    return { adminId: Number(id), otpauth: otpauthUri(login, secret) };
  }

  return {
    settings,
    insertStaff,

    async login(input: {
      readonly login: string;
      readonly password: string;
      readonly code: string;
      readonly source: string;
      readonly requestId?: string;
    }): Promise<{ readonly token: string; readonly csrfToken: string }> {
      const login = normalizeLogin(input.login).slice(0, 64);
      await throttle(`login:${sha(login)}`, settings.loginAttemptsPer15Min);
      await throttle(`source:${sha(input.source)}`, settings.sourceAttemptsPer15Min);
      const row = await byLogin(durable, login);
      if (!(await verifyFactors(row, input.password, input.code))) {
        await audit(row ? Number(row.admin_id) : null, 'staff.login', 'denied', input.requestId);
        throw new AdminError('unauthorized');
      }
      const account = row as AdminRow;
      await audit(Number(account.admin_id), 'staff.login', 'allowed', input.requestId);
      await ephemeral.del(`rate_limit:admin:login:${sha(login)}`);
      const token = randomBytes(32).toString('base64url');
      const session: StoredSession = {
        adminId: Number(account.admin_id),
        version: account.row_version,
        createdAt: now(),
        csrf: randomBytes(32).toString('base64url'),
        stepUpUntil: 0,
      };
      await ephemeral.setWithTtl(`session:admin:${sha(token)}`, JSON.stringify(session), settings.idleMs);
      return { token, csrfToken: session.csrf };
    },

    /** The signed-in staff member of a session token, or null. Refreshes the idle time, never the absolute one. */
    async resolve(token: string): Promise<StaffPrincipal | null> {
      const key = `session:admin:${sha(token)}`;
      const raw = await ephemeral.get(key);
      if (raw === null) return null;
      const session = JSON.parse(raw) as StoredSession;
      const left = session.createdAt + settings.absoluteMs - now();
      const row = left > 0 ? await byId(durable, session.adminId) : undefined;
      if (!row || row.status !== 'active' || row.row_version !== session.version) {
        await ephemeral.del(key);
        return null;
      }
      // Conditional: a concurrent sign-out is never undone by this refresh.
      await ephemeral.conditionalUpdate(
        [{ key, expected: raw, next: raw }],
        Math.ceil(Math.min(settings.idleMs, left)),
      );
      return {
        adminId: session.adminId,
        login: row.login_name,
        displayName: row.display_name,
        role: row.role,
        permissions: await permissionsOf(durable, session.adminId, row.role),
        departments: await departmentsOf(durable, session.adminId),
        csrfToken: session.csrf,
        steppedUp: session.stepUpUntil > now(),
        sessionKey: key,
      };
    },

    async stepUp(who: StaffPrincipal, password: string, code: string, requestId?: string): Promise<void> {
      await throttle(`stepup:${who.adminId}`, settings.loginAttemptsPer15Min);
      const ok = await verifyFactors(await byId(durable, who.adminId), password, code);
      await audit(who.adminId, 'staff.step_up', ok ? 'allowed' : 'denied', requestId);
      // 'invalid', not 'unauthorized': a mistyped code must not end the session.
      if (!ok) throw new AdminError('invalid', { credentials: 'wrong' });
      const raw = await ephemeral.get(who.sessionKey);
      if (raw === null) throw new AdminError('unauthorized');
      const session = JSON.parse(raw) as StoredSession;
      const next = JSON.stringify({ ...session, stepUpUntil: now() + settings.stepUpMs });
      const ttl = Math.min(settings.idleMs, session.createdAt + settings.absoluteMs - now());
      if (
        ttl <= 0 ||
        !(await ephemeral.conditionalUpdate([{ key: who.sessionKey, expected: raw, next }], Math.ceil(ttl)))
      ) {
        throw new AdminError('unauthorized');
      }
    },

    async logout(who: StaffPrincipal, requestId?: string): Promise<void> {
      await ephemeral.del(who.sessionKey);
      await audit(who.adminId, 'staff.logout', 'allowed', requestId);
    },

    async list(db: Queryable) {
      const rows = (
        await db.query<AdminRow & { created_at: Date }>('SELECT * FROM administration.admin_users ORDER BY admin_id')
      ).rows;
      return Promise.all(
        rows.map(async (r) => ({
          adminId: Number(r.admin_id),
          login: r.login_name,
          displayName: r.display_name,
          role: r.role,
          status: r.status,
          createdAt: r.created_at,
          permissions: [...(await permissionsOf(db, Number(r.admin_id), r.role))],
          departments: await departmentsOf(db, Number(r.admin_id)),
        })),
      );
    },

    /**
     * Changes on the caller's transaction. The single Super Admin account cannot be disabled or have its rights
     * edited through the console (there would be nobody left to manage staff).
     */
    async setStatusIn(tx: Queryable, adminId: number, status: 'active' | 'disabled'): Promise<void> {
      const done = await tx.query(
        `UPDATE administration.admin_users
            SET status = $2, disabled_at = CASE WHEN $2 = 'disabled' THEN now() ELSE NULL END,
                row_version = row_version + 1
          WHERE admin_id = $1 AND role <> 'super_admin' AND status <> $2`,
        [adminId, status],
      );
      if (done.rowCount !== 1) throw new AdminError('conflict');
    },

    async setPermissionsIn(tx: Queryable, adminId: number, codes: readonly string[], by: number): Promise<void> {
      const wanted = [...new Set(codes)];
      if (wanted.some((c) => c === 'staff.manage' || !(PERMISSIONS as readonly string[]).includes(c))) {
        throw new AdminError('invalid', { permissions: 'invalid' });
      }
      const done = await tx.query(
        `UPDATE administration.admin_users SET row_version = row_version + 1 WHERE admin_id = $1 AND role = 'admin'`,
        [adminId],
      );
      if (done.rowCount !== 1) throw new AdminError('conflict');
      // A founder's `staff.manage` is never removed by editing the rest (and can not be granted here).
      await tx.query(
        "DELETE FROM administration.admin_permissions WHERE admin_id = $1 AND permission_code <> 'staff.manage'",
        [adminId],
      );
      for (const code of wanted) {
        await tx.query(
          `INSERT INTO administration.admin_permissions (admin_id, permission_code, granted_by_admin_id)
           VALUES ($1, $2, $3)`,
          [adminId, code, by],
        );
      }
    },

    /** New password and authenticator for a staff member; their sessions end. */
    async resetCredentialsIn(tx: Queryable, adminId: number, password: string): Promise<{ otpauth: string }> {
      assertStaffPassword(password);
      const row = await byId(tx, adminId);
      if (!row || row.role === 'super_admin') throw new AdminError('conflict');
      const secret = newTotpSecret();
      await tx.query(
        `UPDATE administration.admin_users
            SET password_hash = $2, totp_secret_sealed = $3, totp_last_step = 0, row_version = row_version + 1
          WHERE admin_id = $1`,
        [adminId, await hasher.hash(password), seal(secretKey, secret)],
      );
      return { otpauth: otpauthUri(normalizeLogin(row.login_name), secret) };
    },

    /**
     * The one-time founder bootstrap (task 8.6): only while no staff account exists, exactly one Super Admin,
     * every creation audited. Nothing about the founders is stored in code or configuration.
     */
    async bootstrap(
      people: readonly {
        login: string;
        displayName: string;
        password: string;
        role: Role;
        departments?: readonly string[] | undefined;
      }[],
    ): Promise<readonly { login: string; role: Role; otpauth: string }[]> {
      if (people.filter((p) => p.role === 'super_admin').length !== 1) {
        throw new AdminError('invalid', { role: 'exactly one super_admin' });
      }
      return durable.transaction(async (tx) => {
        await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('jingle:staff-bootstrap', 0))`);
        const existing = await tx.query('SELECT 1 FROM administration.admin_users LIMIT 1');
        if ((existing.rowCount ?? 0) > 0) throw new AdminError('conflict', { bootstrap: 'already done' });
        const out: { login: string; role: Role; otpauth: string }[] = [];
        // The Super Admin first: the others are recorded as created by that account.
        const ordered = [...people].sort((a) => (a.role === 'super_admin' ? -1 : 1));
        let superId: number | null = null;
        for (const person of ordered) {
          const { departments, ...account } = person;
          // Every founder (Super Admin and both co-founder Admins) starts with every permission (OD-18).
          const made = await insertStaff(tx, { ...account, createdBy: superId, permissions: FOUNDER_PERMISSIONS });
          superId ??= made.adminId;
          if (departments && departments.length > 0) await setDepartmentsIn(tx, made.adminId, departments, superId);
          out.push({ login: normalizeLogin(person.login), role: person.role, otpauth: made.otpauth });
          await appendAudit(tx, {
            actorAdminId: null,
            action: 'staff.bootstrap',
            outcome: 'allowed',
            target: { kind: 'staff', id: String(made.adminId) },
            after: { role: person.role },
          });
        }
        return out;
      });
    },
  };
}

export type StaffService = ReturnType<typeof createStaffService>;
