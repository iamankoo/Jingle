/**
 * The staff operations (tasks 8.2, 8.3, 8.5, 8.9; admin-dashboard.md §7). Every operation goes through `read` or
 * `write`, which check the permission on the server and record the outcome, denials included:
 *  - a write and its audit entry are one transaction, so an action that cannot be audited does not happen;
 *  - a read returns its data only after its audit entry is stored.
 */
import type { DurableStore, Queryable } from '../../infra/durable/durable-store.js';
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import { callStats } from '../call-orchestrator/index.js';
import {
  countIdentities,
  deleteByStaff,
  findStaffSubject,
  registrationsByBucket,
  restoreByStaff,
  staffIdentities,
  usernameKey,
  type StaffTransitionHooks,
} from '../identity-access/index.js';
import { queueStats } from '../matchmaking/index.js';
import {
  ModerationError,
  REPORT_CATEGORIES,
  type Decision,
  type Moderation,
  type ReportCategory,
  type UnderageFinding,
} from '../moderation/index.js';
import { findUserIdsByUsername, getUsernames, validateKeywords } from '../profile-preferences/index.js';
import type { PresenceService } from '../presence/index.js';
import { SafetyError, type SafetyService, type SanctionType } from '../safety-policy/index.js';
import { appendAudit, listAudit, verifyChain, type AuditEntry, type AuditOutcome } from './audit.js';
import {
  CONFIG_KEYS,
  CONFIG_PERMISSION,
  ConfigValidationError,
  configHistory,
  readActiveConfig,
  versionValue,
  writeConfigIn,
  type ConfigKey,
  type ConfigValues,
} from './config-store.js';
import { createDepartmentIn, listDepartments, setDepartmentsIn } from './departments.js';
import type { Permission } from './permissions.js';
import { AdminError, type StaffPrincipal, type StaffService } from './staff.js';
import { createMetrics, guard, MIN_GROUP, PERIOD_WINDOW_DAYS, PERIODS, type Metrics, type Period } from './metrics.js';
import type { Stats } from './stats.js';

export interface AdminDeps {
  readonly durable: DurableStore;
  readonly ephemeral: EphemeralStore;
  readonly staff: StaffService;
  readonly moderation: Moderation;
  readonly safety: SafetyService;
  readonly stats: Stats;
  /** The durable hourly aggregates; created from `durable` and `stats` when not given. */
  readonly metrics?: Metrics;
  /** For the live online count: an aggregate only. */
  readonly presence: Pick<PresenceService, 'recount'>;
  readonly lifecycleHooks: StaffTransitionHooks;
  /** The values in effect for keys without a stored version. */
  readonly configDefaults: ConfigValues;
  /** Tells the running processes to reload (a hint; they also poll). */
  readonly onConfigChanged?: () => Promise<void>;
  readonly wakeOutbox?: () => Promise<void>;
}

export interface Actor {
  readonly who: StaffPrincipal;
  readonly requestId?: string | undefined;
}

interface Op {
  readonly permission: Permission;
  readonly action: string;
  readonly target?: { readonly kind: string; readonly id: string } | undefined;
  readonly reason?: string | undefined;
  readonly stepUp?: boolean;
}

const DESTRUCTIVE: readonly SanctionType[] = ['temporary_suspension', 'permanent_ban'];
const SANCTION_PRESET: readonly SanctionType[] = ['warning', 'matchmaking_restriction', ...DESTRUCTIVE];

/** Domain errors of the lower modules as staff-surface errors. */
function translate(error: unknown): unknown {
  if (error instanceof ModerationError) return new AdminError(error.code);
  if (error instanceof ConfigValidationError) return new AdminError(error.code);
  if (error instanceof SafetyError) return new AdminError('invalid');
  return error;
}

function requireReason(reason: unknown): string {
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (text === '' || text.length > 500) throw new AdminError('invalid', { reason: 'required' });
  return text;
}

export function createAdminService(deps: AdminDeps) {
  const { durable, staff, safety, moderation: cases } = deps;
  const metrics = deps.metrics ?? createMetrics({ durable, stats: deps.stats });

  async function record(actor: Actor, op: Op, outcome: AuditOutcome, extra: Partial<AuditEntry> = {}, tx?: Queryable) {
    const entry: AuditEntry = {
      actorAdminId: actor.who.adminId,
      action: op.action,
      outcome,
      target: op.target,
      reason: op.reason,
      requestId: actor.requestId,
      ...extra,
    };
    if (tx) await appendAudit(tx, entry);
    else await durable.transaction((t) => appendAudit(t, entry));
  }

  async function authorize(actor: Actor, op: Op): Promise<void> {
    if (!actor.who.permissions.has(op.permission)) {
      await record(actor, op, 'denied');
      throw new AdminError('forbidden');
    }
    if (op.stepUp && !actor.who.steppedUp) {
      await record(actor, op, 'denied');
      throw new AdminError('step_up_required');
    }
  }

  async function failed(actor: Actor, op: Op, error: unknown): Promise<never> {
    const mapped = translate(error);
    if (mapped instanceof AdminError) await record(actor, op, 'failed');
    throw mapped;
  }

  async function read<T>(actor: Actor, op: Op, fn: () => Promise<T>): Promise<T> {
    await authorize(actor, op);
    let result: T;
    try {
      result = await fn();
    } catch (error) {
      return failed(actor, op, error);
    }
    await record(actor, op, 'allowed');
    return result;
  }

  async function write<T>(
    actor: Actor,
    op: Op,
    fn: (tx: Queryable) => Promise<{ readonly result: T; readonly audit?: Partial<AuditEntry> }>,
  ): Promise<T> {
    await authorize(actor, op);
    try {
      return await durable.transaction(async (tx) => {
        const done = await fn(tx);
        await record(actor, op, 'allowed', done.audit, tx);
        return done.result;
      });
    } catch (error) {
      return failed(actor, op, error);
    }
  }

  const wake = async (): Promise<void> => {
    try {
      await deps.wakeOutbox?.();
    } catch {
      /* hint only */
    }
  };

  /** Display names of identities, registered or guest. */
  async function names(userIds: readonly number[]): Promise<Map<number, string>> {
    const [registered, identities] = await Promise.all([
      getUsernames(durable, userIds),
      staffIdentities(durable, userIds),
    ]);
    const out = new Map<number, string>();
    for (const id of userIds) out.set(id, registered.get(id) ?? identities.get(id)?.guestUsername ?? '(no name)');
    return out;
  }

  async function currentConfig() {
    const active = await readActiveConfig(durable);
    return CONFIG_KEYS.map((key) => ({
      key,
      value: active.values[key] ?? deps.configDefaults[key],
      version: active.versions[key] ?? 0,
      permission: CONFIG_PERMISSION[key],
    }));
  }

  const userTarget = (userId: number) => ({ kind: 'user', id: String(userId) });

  return {
    // ------------------------------------------------------------------ overview and monitoring (aggregates only)

    overview: (actor: Actor) =>
      read(actor, { permission: 'overview.view', action: 'overview.view' }, async () => {
        const [accounts, queue, calls, reports, activeSanctions, config] = await Promise.all([
          countIdentities(durable),
          queueStats(durable),
          callStats(durable),
          cases.backlog(),
          safety.activeCount(),
          currentConfig(),
        ]);
        const paused = (config.find((c) => c.key === 'safety')?.value as ConfigValues['safety']).matchmakingPaused;
        return { accounts, queue, calls, reports, activeSanctions, matchmakingPaused: paused };
      }),

    monitoring: (actor: Actor) =>
      read(actor, { permission: 'monitoring.view', action: 'monitoring.view' }, async () => {
        const alive = (p: Promise<unknown>) =>
          p.then(
            () => true,
            () => false,
          );
        const [online, queue, calls, hourly, database, store] = await Promise.all([
          deps.presence.recount().catch(() => null),
          queueStats(durable),
          callStats(durable),
          deps.stats.hourly(24).catch(() => null),
          alive(durable.query('SELECT 1')),
          alive(deps.ephemeral.ping()),
        ]);
        return { online, queue, calls, hourly, services: { database, ephemeralStore: store } };
      }),

    /**
     * Aggregate analytics (OD-29): counts per day, week or month, for the last 30 days, 26 weeks or 12 months. Nothing
     * per user is read, stored or returned. A count about people (registrations, reports, decisions, sanctions) below
     * `MIN_GROUP` is returned as null so that a small group cannot point at one person.
     */
    analytics: (actor: Actor, period: Period = 'day') =>
      read(actor, { permission: 'analytics.view', action: 'analytics.view' }, async () => {
        if (!PERIODS.includes(period)) throw new AdminError('invalid');
        const since = new Date(Date.now() - PERIOD_WINDOW_DAYS[period] * 86_400_000);
        const [accounts, activeSanctions, series, registrations, activity, sanctions] = await Promise.all([
          countIdentities(durable),
          safety.activeCount(),
          metrics.series(period, since),
          registrationsByBucket(durable, period, since),
          cases.activity(period, since),
          safety.issuedByBucket(period, since),
        ]);
        const people = (rows: readonly { bucket: string; count: number }[]) =>
          new Map(rows.map((r) => [r.bucket, r.count]));
        const reg = people(registrations);
        const rep = people(activity.reports);
        const dec = people(activity.decisions);
        const san = people(sanctions);
        const live = new Map(series.map((s) => [s.bucket, s.values]));
        const buckets = [
          ...new Set([...live.keys(), ...reg.keys(), ...rep.keys(), ...dec.keys(), ...san.keys()]),
        ].sort();
        const sum = (name: string) => series.reduce((total, s) => total + (s.values[name] ?? 0), 0);
        const total = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
        const callsStarted = sum('calls_started');
        const callsCompleted = sum('calls_completed');
        const searches = sum('matching_joined');
        const ratio = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 1000 : null);
        return {
          period,
          from: since.toISOString(),
          accounts: { registered: accounts.registered },
          // A count of people under sanction: withheld when it is 1 to 4, like the other counts about people.
          activeSanctions: guard(activeSanctions),
          totals: {
            searches,
            peopleMatched: sum('matching_matched'),
            callsStarted,
            callsCompleted,
            callsEndedBeforeConnecting: sum('calls_failed'),
            averageCallSeconds: callsCompleted > 0 ? Math.round(sum('call_seconds') / callsCompleted) : null,
            registrations: guard(total(reg)),
            reports: guard(total(rep)),
            moderationActions: guard(total(dec)),
            sanctionsIssued: guard(total(san)),
          },
          rates: {
            // People who were matched out of searches started; a search can also end because the person gave up.
            searchMatched: ratio(Math.min(sum('matching_matched'), searches), searches),
            callConnected: ratio(callsStarted - Math.min(sum('calls_failed'), callsStarted), callsStarted),
          },
          series: buckets.map((bucket) => {
            const v = live.get(bucket) ?? {};
            const completed = v['calls_completed'] ?? 0;
            return {
              bucket,
              searches: v['matching_joined'] ?? 0,
              peopleMatched: v['matching_matched'] ?? 0,
              callsStarted: v['calls_started'] ?? 0,
              callsCompleted: completed,
              callsEndedBeforeConnecting: v['calls_failed'] ?? 0,
              averageCallSeconds: completed > 0 ? Math.round((v['call_seconds'] ?? 0) / completed) : null,
              peakOnline: v['online_peak'] ?? null,
              registrations: guard(reg.get(bucket) ?? 0),
              reports: guard(rep.get(bucket) ?? 0),
              moderationActions: guard(dec.get(bucket) ?? 0),
              sanctionsIssued: guard(san.get(bucket) ?? 0),
            };
          }),
          reportsByCategory: Object.fromEntries(Object.entries(activity.byCategory).map(([c, n]) => [c, guard(n)])),
          minimumGroup: MIN_GROUP,
        };
      }),

    // ------------------------------------------------------------------ reports (tasks 8.2, 8.3)

    listReports: (actor: Actor, filter: { closed?: boolean; category?: string | undefined; offset?: number }) =>
      read(actor, { permission: 'reports.view', action: 'report.list' }, async () => {
        const category = filter.category as ReportCategory | undefined;
        if (category !== undefined && !REPORT_CATEGORIES.includes(category)) throw new AdminError('invalid');
        const reports = await cases.queue({
          closed: filter.closed ?? false,
          category,
          offset: filter.offset ?? 0,
        });
        const display = await names(reports.map((r) => r.reportedUserId));
        return {
          backlog: await cases.backlog(),
          reports: reports.map((r) => ({
            reportId: r.reportId,
            category: r.category,
            status: r.status,
            priority: r.priority,
            createdAt: r.createdAt,
            version: r.version,
            reported: { userId: r.reportedUserId, name: display.get(r.reportedUserId) },
          })),
        };
      }),

    /** Opening a report is evidence viewing, and is logged as such. */
    getReport: (actor: Actor, reportId: number) =>
      read(
        actor,
        { permission: 'reports.view', action: 'report.view', target: { kind: 'report', id: String(reportId) } },
        async () => {
          const d = await cases.detail(reportId);
          const display = await names(
            d.report.reporterUserId === null
              ? [d.report.reportedUserId]
              : [d.report.reportedUserId, d.report.reporterUserId],
          );
          const person = (userId: number) => ({ userId, name: display.get(userId) });
          const { reporterUserId, reportedUserId, ...report } = d.report;
          return {
            ...d,
            report: {
              ...report,
              reported: person(reportedUserId),
              reporter: reporterUserId === null ? null : person(reporterUserId),
            },
            sanctions: await safety.history(reportedUserId),
          };
        },
      ),

    claimReport: (actor: Actor, reportId: number, version: number) =>
      write(
        actor,
        { permission: 'reports.decide', action: 'report.claim', target: { kind: 'report', id: String(reportId) } },
        async (tx) => {
          await cases.startReviewIn(tx, { reportId, adminId: actor.who.adminId, version });
          return { result: undefined };
        },
      ),

    async decideReport(
      actor: Actor,
      input: {
        reportId: number;
        version: number;
        decision: Decision;
        notes?: string | undefined;
        durationHours?: number | undefined;
        underageFinding?: UnderageFinding | undefined;
      },
    ) {
      const sanction = input.decision !== 'dismiss' && input.decision !== 'escalate';
      if (sanction && !SANCTION_PRESET.includes(input.decision as SanctionType)) throw new AdminError('invalid');
      const op: Op = {
        permission: 'reports.decide',
        action: `report.decide.${input.decision}`,
        target: { kind: 'report', id: String(input.reportId) },
        stepUp: DESTRUCTIVE.includes(input.decision as SanctionType),
      };
      await authorize(actor, op);
      if (sanction) {
        // A sanction needs the sanction right too, and a written reason.
        await authorize(actor, { ...op, permission: 'sanctions.apply' });
        requireReason(input.notes);
      }
      const done = await write(actor, op, async (tx) => {
        const result = await cases.decideIn(tx, { ...input, adminId: actor.who.adminId });
        return {
          result,
          audit: {
            reason: input.notes?.trim().slice(0, 500),
            before: { status: result.report.status },
            after: {
              outcome: result.outcome,
              ...(result.sanctionId === null ? {} : { sanctionId: result.sanctionId }),
              ...(input.durationHours === undefined ? {} : { durationHours: input.durationHours }),
              ...(input.underageFinding === undefined ? {} : { underageFinding: input.underageFinding }),
            },
          },
        };
      });
      await cases.afterDecision(done);
      await wake();
      return { outcome: done.outcome };
    },

    // ------------------------------------------------------------------ sanctions

    async applySanction(
      actor: Actor,
      input: { userId: number; type: SanctionType; durationHours?: number | undefined; reason: string },
    ) {
      if (!SANCTION_PRESET.includes(input.type)) throw new AdminError('invalid');
      const reason = requireReason(input.reason);
      const timed = input.type === 'matchmaking_restriction' || input.type === 'temporary_suspension';
      const h = input.durationHours;
      if (timed !== (h !== undefined) || (h !== undefined && !(Number.isInteger(h) && h >= 1 && h <= 8760))) {
        throw new AdminError('invalid', { durationHours: 'invalid' });
      }
      const applied = await write(
        actor,
        {
          permission: 'sanctions.apply',
          action: `sanction.apply.${input.type}`,
          target: userTarget(input.userId),
          reason,
          stepUp: DESTRUCTIVE.includes(input.type),
        },
        async (tx) => {
          const done = await cases.sanctionIn(tx, {
            userId: input.userId,
            adminId: actor.who.adminId,
            type: input.type,
            reasonCode: 'staff_action',
            durationHours: h,
          });
          return {
            result: done,
            audit: { after: { sanctionId: done.sanctionId, ...(h ? { durationHours: h } : {}) } },
          };
        },
      );
      await cases.afterDecision(applied);
      await wake();
      return { sanctionId: applied.sanctionId };
    },

    listSanctions: (actor: Actor) =>
      read(actor, { permission: 'safety.view', action: 'sanction.list' }, async () => {
        const active = await safety.activeList();
        const display = await names(active.map((s) => s.userId));
        return { sanctions: active.map((s) => ({ ...s, name: display.get(s.userId) })) };
      }),

    async liftSanction(actor: Actor, sanctionId: number, rawReason: string) {
      const reason = requireReason(rawReason);
      await write(
        actor,
        {
          permission: 'sanctions.lift',
          action: 'sanction.lift',
          target: { kind: 'sanction', id: String(sanctionId) },
          reason,
        },
        async (tx) => {
          const lifted = await cases.liftIn(tx, { sanctionId, adminId: actor.who.adminId, reason });
          return { result: undefined, audit: { before: { type: lifted.type, userId: lifted.userId } } };
        },
      );
      await wake();
    },

    // ------------------------------------------------------------------ user management (ARIL IDs appear only here)

    searchUsers: (actor: Actor, term: string) =>
      read(actor, { permission: 'users.view', action: 'user.search' }, async () => {
        const q = term.trim();
        if (q.length < 2 || q.length > 254) throw new AdminError('invalid', { q: 'invalid' });
        const contact = actor.who.permissions.has('users.view_contact');
        if (q.includes('@') && !contact) throw new AdminError('forbidden');
        const ids = [
          ...new Set([
            ...(await findStaffSubject(durable, q)),
            ...(await findUserIdsByUsername(durable, usernameKey(q))),
          ]),
        ];
        const [identities, display] = await Promise.all([staffIdentities(durable, ids), names(ids)]);
        return {
          users: [...identities.values()].map((u) => ({
            userId: u.userId,
            arilId: u.arilId,
            name: display.get(u.userId),
            kind: u.kind,
            status: u.status,
          })),
        };
      }),

    getUser: (actor: Actor, userId: number) =>
      read(actor, { permission: 'users.view', action: 'user.view', target: userTarget(userId) }, async () => {
        const u = (await staffIdentities(durable, [userId])).get(userId);
        if (!u) throw new AdminError('not_found');
        const [display, sanctions, reports] = await Promise.all([
          names([userId]),
          safety.history(userId),
          cases.reportsAbout(userId),
        ]);
        return {
          user: {
            userId,
            arilId: u.arilId,
            name: display.get(userId),
            kind: u.kind,
            status: u.status,
            createdAt: u.createdAt,
            purgeAfter: u.purgeAfter,
            email: actor.who.permissions.has('users.view_contact') ? u.email : null,
          },
          sanctions,
          reports: reports.map((r) => ({
            reportId: r.reportId,
            category: r.category,
            status: r.status,
            createdAt: r.createdAt,
          })),
        };
      }),

    async restoreUser(actor: Actor, userId: number, rawReason: string) {
      const reason = requireReason(rawReason);
      await write(
        actor,
        { permission: 'users.restore', action: 'user.restore', target: userTarget(userId), reason },
        async (tx) => {
          if (!(await restoreByStaff(tx, userId, deps.lifecycleHooks))) throw new AdminError('conflict');
          return { result: undefined };
        },
      );
      await wake();
    },

    async deleteUser(actor: Actor, userId: number, rawReason: string) {
      const reason = requireReason(rawReason);
      const hashes = await write(
        actor,
        { permission: 'users.delete', action: 'user.force_delete', target: userTarget(userId), reason, stepUp: true },
        async (tx) => {
          const done = await deleteByStaff(tx, userId, deps.lifecycleHooks);
          if (!done) throw new AdminError('conflict');
          return { result: done.tokenHashes };
        },
      );
      await safety.afterApply(hashes); // drops the cached sessions
      await wake();
    },

    // ------------------------------------------------------------------ configuration, safety controls, announcements

    getConfig: (actor: Actor) =>
      read(actor, { permission: 'config.view', action: 'config.view' }, async () => ({
        entries: await currentConfig(),
      })),

    configHistory: (actor: Actor, key: ConfigKey) =>
      read(
        actor,
        { permission: 'config.view', action: 'config.history', target: { kind: 'config', id: key } },
        async () => ({
          versions: await configHistory(durable, key),
        }),
      ),

    /** Change a key, or roll it back by naming an earlier version instead of a value. */
    async updateConfig(
      actor: Actor,
      input: {
        key: ConfigKey;
        expectedVersion: number;
        value?: unknown;
        rollbackTo?: number | undefined;
        reason: string;
      },
    ) {
      const { key } = input;
      const reason = requireReason(input.reason);
      const permission = CONFIG_PERMISSION[key];
      const sensitive = permission === 'config.update_safety' || permission === 'safety.emergency';
      const result = await write(
        actor,
        {
          permission,
          action: input.rollbackTo === undefined ? 'config.update' : 'config.rollback',
          target: { kind: 'config', id: key },
          reason,
          stepUp: sensitive,
        },
        async (tx) => {
          let value = input.rollbackTo === undefined ? input.value : await versionValue(tx, key, input.rollbackTo);
          if (key === 'keywords') value = normalizeKeywords(value);
          const done = await writeConfigIn(tx, {
            key,
            value,
            expectedVersion: input.expectedVersion,
            adminId: actor.who.adminId,
          });
          return {
            result: { version: done.version },
            audit: {
              before: { version: input.expectedVersion, value: done.before ?? deps.configDefaults[key] },
              after: { version: done.version, value: done.after },
            },
          };
        },
      );
      await deps.onConfigChanged?.().catch(() => undefined);
      await wake();
      return result;
    },

    // ------------------------------------------------------------------ audit log and staff

    listAudit: (actor: Actor, filter: Parameters<typeof listAudit>[1]) =>
      read(actor, { permission: 'audit.view', action: 'audit.view' }, async () => ({
        entries: await listAudit(durable, filter),
      })),

    verifyAudit: (actor: Actor) =>
      read(actor, { permission: 'audit.view', action: 'audit.verify' }, () => verifyChain(durable)),

    listStaff: (actor: Actor) =>
      read(actor, { permission: 'staff.manage', action: 'staff.list' }, async () => ({
        staff: await staff.list(durable),
      })),

    /** The departments, for the switcher. Names only: any signed-in staff member with the overview may read them. */
    listDepartments: (actor: Actor) =>
      read(actor, { permission: 'overview.view', action: 'department.list' }, async () => ({
        departments: await listDepartments(durable),
      })),

    createDepartment: (actor: Actor, input: { code: string; name: string }) =>
      write(actor, { permission: 'staff.manage', action: 'department.create', stepUp: true }, async (tx) => {
        await createDepartmentIn(tx, input, actor.who.adminId);
        return {
          result: undefined,
          audit: {
            target: { kind: 'department', id: input.code.trim().toLowerCase() },
            after: { name: input.name.trim() },
          },
        };
      }),

    createStaff: (
      actor: Actor,
      input: { login: string; displayName: string; password: string; departments?: readonly string[] | undefined },
    ) =>
      write(actor, { permission: 'staff.manage', action: 'staff.create', stepUp: true }, async (tx) => {
        const { departments, ...account } = input;
        const made = await staff.insertStaff(tx, { ...account, role: 'admin', createdBy: actor.who.adminId });
        if (departments && departments.length > 0) {
          await setDepartmentsIn(tx, made.adminId, departments, actor.who.adminId);
        }
        return {
          result: made,
          audit: {
            target: { kind: 'staff', id: String(made.adminId) },
            after: {
              role: 'admin',
              ...(departments && departments.length > 0 ? { departments: [...departments] } : {}),
            },
          },
        };
      }),

    updateStaff: (
      actor: Actor,
      adminId: number,
      change: {
        status?: 'active' | 'disabled' | undefined;
        permissions?: readonly string[] | undefined;
        departments?: readonly string[] | undefined;
        password?: string | undefined;
      },
    ) =>
      write(
        actor,
        {
          permission: 'staff.manage',
          action: 'staff.update',
          target: { kind: 'staff', id: String(adminId) },
          stepUp: true,
        },
        async (tx) => {
          let otpauth: string | undefined;
          if (change.status) await staff.setStatusIn(tx, adminId, change.status);
          if (change.permissions) await staff.setPermissionsIn(tx, adminId, change.permissions, actor.who.adminId);
          if (change.departments) await setDepartmentsIn(tx, adminId, change.departments, actor.who.adminId);
          if (change.password !== undefined) {
            otpauth = (await staff.resetCredentialsIn(tx, adminId, change.password)).otpauth;
          }
          return {
            result: { otpauth },
            audit: {
              after: {
                ...(change.status ? { status: change.status } : {}),
                ...(change.permissions ? { permissions: [...change.permissions] } : {}),
                ...(change.departments ? { departments: [...change.departments] } : {}),
                ...(change.password === undefined ? {} : { credentialsReset: true }),
              },
            },
          };
        },
      ),
  };
}

function normalizeKeywords(value: unknown): unknown {
  const blocked = (value as { blocked?: unknown } | null)?.blocked;
  if (!Array.isArray(blocked)) return value; // the schema refuses it
  try {
    return {
      ...(value as object),
      blocked: [...new Set(blocked.flatMap((k) => validateKeywords([k]).map((v) => v.key)))],
    };
  } catch {
    throw new AdminError('invalid', { keywords: 'invalid' });
  }
}

export type AdminService = ReturnType<typeof createAdminService>;
