/**
 * Moderation (Phase 8, tasks 8.1 to 8.3; reporting-and-moderation.md): report intake, the review queue and the
 * decision service.
 *
 *  - The reported identity is always resolved by the caller from a reference the reporter holds, never supplied by
 *    the client. No chat, media or call identifier is stored (AD-12, DBD-23).
 *  - A decision, the sanction it applies and the staff audit entry share one transaction (the caller's).
 *  - "Suspected underage user" goes to the top of the queue. No restriction is applied automatically: OD-12 is open.
 */
import type { DurableStore, Queryable } from '../../infra/durable/durable-store.js';
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import { writeOutboxEvent } from '../../infra/outbox/outbox-writer.js';
import { identityFacts } from '../identity-access/index.js';
import type { SafetyService, SanctionType } from '../safety-policy/index.js';

export const REPORT_CATEGORIES = [
  'nudity_sexual_content',
  'harassment_bullying',
  'threats_abuse',
  'suspected_underage',
  'spam_advertising',
  'impersonation',
  'scam',
  'other_inappropriate',
] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export const isReportCategory = (value: unknown): value is ReportCategory =>
  (REPORT_CATEGORIES as readonly unknown[]).includes(value);

/** Queue order by severity. Only the first place of `suspected_underage` is fixed by the design. */
const PRIORITY: Readonly<Record<ReportCategory, number>> = {
  suspected_underage: 5,
  threats_abuse: 4,
  nudity_sexual_content: 4,
  harassment_bullying: 3,
  scam: 3,
  impersonation: 2,
  spam_advertising: 2,
  other_inappropriate: 1,
};
export const ESCALATED_PRIORITY = 6;
export const priorityOf = (category: ReportCategory): number => PRIORITY[category];

export const DESCRIPTION_MAX = 500;
export const NOTES_MAX = 2000;

/** Line breaks are kept; other control characters are removed. An empty result is no description. */
export function cleanText(raw: string): string | null {
  const text = [...raw.normalize('NFC')]
    .filter((c) => c === '\n' || (c.charCodeAt(0) > 31 && c.charCodeAt(0) !== 127))
    .join('')
    .trim();
  return text === '' ? null : text;
}

export class ModerationError extends Error {
  override readonly name = 'ModerationError';
  constructor(readonly code: 'invalid' | 'not_found' | 'conflict' | 'throttled') {
    super(code);
  }
}

export type Decision = 'dismiss' | 'escalate' | SanctionType;

/**
 * Staff's finding on a "suspected underage user" report (OD-12). An accusation is not a finding: a suspension or a
 * ban needs `credible`, with the reasons in the notes; everything else is `not_established` or left out.
 */
export const UNDERAGE_FINDINGS = ['credible', 'not_established'] as const;
export type UnderageFinding = (typeof UNDERAGE_FINDINGS)[number];

/** True when the decision may be taken on this report with this finding. Pure, for the unit tests. */
export function findingAllowed(
  category: ReportCategory,
  decision: Decision,
  finding: UnderageFinding | undefined,
): boolean {
  if (category !== 'suspected_underage') return finding === undefined;
  const removesAccess = decision === 'temporary_suspension' || decision === 'permanent_ban';
  if (removesAccess) return finding === 'credible';
  return finding === undefined || finding === 'not_established';
}

export interface ModerationLimits {
  readonly reportsPer10Min: number;
  readonly reportsPerDay: number;
}
export const DEFAULT_MODERATION_LIMITS: ModerationLimits = { reportsPer10Min: 5, reportsPerDay: 20 };

export interface ModerationDeps {
  readonly durable: DurableStore;
  readonly ephemeral: EphemeralStore;
  readonly safety: SafetyService;
  readonly wakeOutbox?: () => Promise<void>;
  /** Read at each use, so a configuration change applies without a restart. */
  readonly limits?: ModerationLimits;
  readonly onReport?: (category: ReportCategory) => void;
}

interface ReportRow extends Record<string, unknown> {
  report_id: string;
  reporter_user_id: string | null;
  reported_user_id: string;
  category: ReportCategory;
  description: string | null;
  status: 'open' | 'in_review' | 'actioned' | 'dismissed';
  priority: number;
  created_at: Date;
  updated_at: Date;
  row_version: number;
}

export interface Report {
  readonly reportId: number;
  /** Null once the reporter's account was purged (OD-19): the report stays, the reporter is no longer named. */
  readonly reporterUserId: number | null;
  readonly reportedUserId: number;
  readonly category: ReportCategory;
  readonly description: string | null;
  readonly status: ReportRow['status'];
  readonly priority: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly version: number;
}

const toReport = (r: ReportRow): Report => ({
  reportId: Number(r.report_id),
  reporterUserId: r.reporter_user_id === null ? null : Number(r.reporter_user_id),
  reportedUserId: Number(r.reported_user_id),
  category: r.category,
  description: r.description,
  status: r.status,
  priority: r.priority,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  version: r.row_version,
});

const COLUMNS = `report_id, reporter_user_id, reported_user_id, category, description, status, priority,
  created_at, updated_at, row_version`;

export function createModeration(deps: ModerationDeps) {
  const { durable, ephemeral, safety } = deps;
  const limits = deps.limits ?? DEFAULT_MODERATION_LIMITS;
  const wake = async (): Promise<void> => {
    try {
      await deps.wakeOutbox?.();
    } catch {
      /* hint only */
    }
  };

  async function event(
    tx: Queryable,
    e: {
      reportId?: number | null;
      sanctionId?: number | null;
      subjectUserId: number;
      type: string;
      actor: { kind: 'user' | 'system' } | { kind: 'admin'; adminId: number };
      details?: Record<string, unknown>;
    },
  ): Promise<void> {
    await tx.query(
      `INSERT INTO moderation.moderation_events
         (report_id, sanction_id, subject_user_id, event_type, actor_kind, actor_admin_id, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        e.reportId ?? null,
        e.sanctionId ?? null,
        e.subjectUserId,
        e.type,
        e.actor.kind,
        e.actor.kind === 'admin' ? e.actor.adminId : null,
        JSON.stringify(e.details ?? {}),
      ],
    );
  }

  /** The report, locked for the caller's transaction, at the version the staff member saw. */
  async function lockOpen(tx: Queryable, reportId: number, expectedVersion: number): Promise<Report> {
    const row = (
      await tx.query<ReportRow>(`SELECT ${COLUMNS} FROM moderation.user_reports WHERE report_id = $1 FOR UPDATE`, [
        reportId,
      ])
    ).rows[0];
    if (!row) throw new ModerationError('not_found');
    const report = toReport(row);
    if (report.version !== expectedVersion || report.status === 'actioned' || report.status === 'dismissed') {
      throw new ModerationError('conflict'); // someone else handled it first
    }
    return report;
  }

  async function setStatus(tx: Queryable, report: Report, status: ReportRow['status'], priority = report.priority) {
    await tx.query(
      `UPDATE moderation.user_reports
          SET status = $2, priority = $3, updated_at = now(), row_version = row_version + 1,
              closed_at = CASE WHEN $2 IN ('actioned', 'dismissed') THEN now() ELSE NULL END
        WHERE report_id = $1`,
      [report.reportId, status, priority],
    );
  }

  return {
    limits,

    /**
     * Stores a report, or silently accepts a repeat of one that is still open (same reporter, person and category).
     * The caller answers the same way in both cases.
     */
    async submit(input: {
      readonly reporterId: number;
      readonly reportedId: number;
      readonly category: ReportCategory;
      readonly description?: string | undefined;
    }): Promise<{ readonly created: boolean }> {
      const { reporterId, reportedId, category } = input;
      if (!isReportCategory(category) || reporterId === reportedId) throw new ModerationError('invalid');
      const description = input.description === undefined ? null : cleanText(input.description);
      if (description !== null && [...description].length > DESCRIPTION_MAX) throw new ModerationError('invalid');
      // Fails closed: without the counters no report is taken. Every attempt counts, repeats included.
      const tenMinutes = await ephemeral.incr(`rate_limit:report:10m:${reporterId}`, 10 * 60_000);
      const day = await ephemeral.incr(`rate_limit:report:1d:${reporterId}`, 24 * 3_600_000);
      if (tenMinutes > limits.reportsPer10Min || day > limits.reportsPerDay) throw new ModerationError('throttled');

      const created = await durable.transaction(async (tx) => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`report:${reporterId}`]);
        const open = await tx.query(
          `SELECT 1 FROM moderation.user_reports
            WHERE reporter_user_id = $1 AND reported_user_id = $2 AND category = $3 AND status IN ('open', 'in_review')`,
          [reporterId, reportedId, category],
        );
        if ((open.rowCount ?? 0) > 0) return false;
        const priority = priorityOf(category);
        const inserted = (
          await tx.query<{ report_id: string }>(
            `INSERT INTO moderation.user_reports (reporter_user_id, reported_user_id, category, description, priority)
             VALUES ($1, $2, $3, $4, $5) RETURNING report_id`,
            [reporterId, reportedId, category, description, priority],
          )
        ).rows[0];
        if (!inserted) throw new ModerationError('conflict');
        const id = inserted.report_id;
        await event(tx, {
          reportId: Number(id),
          subjectUserId: reportedId,
          type: 'report_created',
          actor: { kind: 'user' },
        });
        await writeOutboxEvent(tx, {
          aggregateType: 'report',
          aggregateId: id,
          eventType: 'report.created',
          payload: { report_id: id, reported_user_id: String(reportedId), priority },
        });
        return true;
      });
      if (created) {
        deps.onReport?.(category);
        await wake();
      }
      return { created };
    },

    /** Open and in-review reports (or the closed ones), most severe first, then oldest. */
    async queue(filter: {
      readonly closed?: boolean;
      readonly category?: ReportCategory | undefined;
      readonly limit?: number;
      readonly offset?: number;
    }): Promise<readonly Report[]> {
      const rows = (
        await durable.query<ReportRow>(
          `SELECT ${COLUMNS} FROM moderation.user_reports
            WHERE status = ANY($1::text[]) AND ($2::text IS NULL OR category = $2)
            ORDER BY ${filter.closed ? 'updated_at DESC' : 'priority DESC, created_at'}
            LIMIT $3 OFFSET $4`,
          [
            filter.closed ? ['actioned', 'dismissed'] : ['open', 'in_review'],
            filter.category ?? null,
            Math.min(filter.limit ?? 50, 100),
            filter.offset ?? 0,
          ],
        )
      ).rows;
      return rows.map(toReport);
    },

    async backlog(): Promise<{ readonly open: number; readonly underage: number; readonly oldestOpenS: number }> {
      const r = (
        await durable.query<{ open: string; underage: string; oldest: string | null }>(
          `SELECT count(*)::text AS open,
                  count(*) FILTER (WHERE category = 'suspected_underage')::text AS underage,
                  floor(extract(epoch FROM now() - min(created_at)))::text AS oldest
             FROM moderation.user_reports WHERE status IN ('open', 'in_review')`,
        )
      ).rows[0];
      return { open: Number(r?.open ?? 0), underage: Number(r?.underage ?? 0), oldestOpenS: Number(r?.oldest ?? 0) };
    },

    /** A report with its reviews, its timeline and how often each side appears in reports. */
    async detail(reportId: number) {
      const row = (
        await durable.query<ReportRow>(`SELECT ${COLUMNS} FROM moderation.user_reports WHERE report_id = $1`, [
          reportId,
        ])
      ).rows[0];
      if (!row) throw new ModerationError('not_found');
      const report = toReport(row);
      const [reviews, events, counts] = await Promise.all([
        durable.query<{
          reviewer_admin_id: string;
          outcome: string;
          notes: string | null;
          underage_finding: UnderageFinding | null;
          created_at: Date;
        }>(
          `SELECT reviewer_admin_id, outcome, notes, underage_finding, created_at FROM moderation.report_reviews
            WHERE report_id = $1 ORDER BY review_id`,
          [reportId],
        ),
        durable.query<{ event_type: string; actor_kind: string; occurred_at: Date }>(
          `SELECT event_type, actor_kind, occurred_at FROM moderation.moderation_events
            WHERE report_id = $1 ORDER BY event_id`,
          [reportId],
        ),
        durable.query<{ against: string; filed: string }>(
          `SELECT (SELECT count(*) FROM moderation.user_reports WHERE reported_user_id = $1)::text AS against,
                  (SELECT count(*) FROM moderation.user_reports WHERE reporter_user_id = $2)::text AS filed`,
          [report.reportedUserId, report.reporterUserId ?? 0],
        ),
      ]);
      return {
        report,
        reportsAgainstReported: Number(counts.rows[0]?.against ?? 0),
        reportsFiledByReporter: Number(counts.rows[0]?.filed ?? 0),
        reviews: reviews.rows.map((r) => ({
          reviewerAdminId: Number(r.reviewer_admin_id),
          outcome: r.outcome,
          notes: r.notes,
          underageFinding: r.underage_finding,
          at: r.created_at,
        })),
        timeline: events.rows.map((e) => ({ type: e.event_type, actor: e.actor_kind, at: e.occurred_at })),
      };
    },

    /** Report counts of the last 30 days, by category and by status. Counts only. */
    async analytics() {
      const rows = (
        await durable.query<{ category: ReportCategory; status: string; n: string }>(
          `SELECT category, status, count(*)::text AS n FROM moderation.user_reports
            WHERE created_at > now() - interval '30 days' GROUP BY category, status`,
        )
      ).rows;
      const reportsByCategory = Object.fromEntries(REPORT_CATEGORIES.map((c) => [c, 0])) as Record<
        ReportCategory,
        number
      >;
      const reportsByStatus = { open: 0, in_review: 0, actioned: 0, dismissed: 0 } as Record<string, number>;
      for (const r of rows) {
        reportsByCategory[r.category] += Number(r.n);
        reportsByStatus[r.status] = (reportsByStatus[r.status] ?? 0) + Number(r.n);
      }
      return { reportsByCategory, reportsByStatus };
    },

    /**
     * Reports filed and staff decisions recorded per UTC day, week or month since a date, and the reports of the period
     * by category. Counts only: the result names no person (OD-29).
     */
    async activity(bucket: 'day' | 'week' | 'month', since: Date) {
      const series = async (table: 'moderation.user_reports' | 'moderation.report_reviews') =>
        (
          await durable.query<{ bucket: string; n: string }>(
            `SELECT to_char(date_trunc($1, created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket, count(*)::text AS n
               FROM ${table} WHERE created_at >= $2 GROUP BY 1 ORDER BY 1`,
            [bucket, since],
          )
        ).rows.map((r) => ({ bucket: r.bucket, count: Number(r.n) }));
      const [reports, decisions, categories] = await Promise.all([
        series('moderation.user_reports'),
        series('moderation.report_reviews'),
        durable.query<{ category: ReportCategory; n: string }>(
          'SELECT category, count(*)::text AS n FROM moderation.user_reports WHERE created_at >= $1 GROUP BY category',
          [since],
        ),
      ]);
      const byCategory = Object.fromEntries(REPORT_CATEGORIES.map((c) => [c, 0])) as Record<ReportCategory, number>;
      for (const r of categories.rows) byCategory[r.category] = Number(r.n);
      return { reports, decisions, byCategory };
    },

    /**
     * Deletes, in one bounded batch, what the retention schedule allows (OD-20): reports and their reviews and events one
     * year after they were resolved, and sanction history one year after the sanction ended. A sanction in effect is never
     * touched. Returns how many rows were deleted; call again until it returns 0.
     */
    async purgeExpired(batch: number): Promise<number> {
      const row = (await durable.query<{ n: number }>('SELECT moderation.purge_expired_moderation($1) AS n', [batch]))
        .rows[0];
      return row?.n ?? 0;
    },

    async reportsAbout(userId: number) {
      const rows = (
        await durable.query<ReportRow>(
          `SELECT ${COLUMNS} FROM moderation.user_reports WHERE reported_user_id = $1 ORDER BY report_id DESC LIMIT 50`,
          [userId],
        )
      ).rows;
      return rows.map(toReport);
    },

    /** A staff member takes an open report into review. */
    async startReviewIn(tx: Queryable, input: { reportId: number; adminId: number; version: number }): Promise<void> {
      const report = await lockOpen(tx, input.reportId, input.version);
      if (report.status !== 'open') throw new ModerationError('conflict');
      await setStatus(tx, report, 'in_review');
      await event(tx, {
        reportId: report.reportId,
        subjectUserId: report.reportedUserId,
        type: 'report_status_changed',
        actor: { kind: 'admin', adminId: input.adminId },
        details: { status: 'in_review' },
      });
    },

    /**
     * Records a decision on the caller's transaction: dismiss, escalate, or a sanction against the reported person.
     * The caller commits and then calls `afterDecision` with the result.
     */
    async decideIn(
      tx: Queryable,
      input: {
        readonly reportId: number;
        readonly adminId: number;
        readonly version: number;
        readonly decision: Decision;
        readonly notes?: string | undefined;
        /** For a restriction or a suspension. */
        readonly durationHours?: number | undefined;
        /** Only for a suspected-underage report (OD-12). */
        readonly underageFinding?: UnderageFinding | undefined;
      },
    ) {
      const report = await lockOpen(tx, input.reportId, input.version);
      if (!findingAllowed(report.category, input.decision, input.underageFinding)) throw new ModerationError('invalid');
      const notes = input.notes === undefined ? null : cleanText(input.notes);
      if (notes !== null && notes.length > NOTES_MAX) throw new ModerationError('invalid');
      const actor = { kind: 'admin' as const, adminId: input.adminId };
      let outcome: 'dismissed' | 'escalated' | 'sanction_applied';
      let sanctionId: number | null = null;
      let hashes: readonly Buffer[] = [];
      if (input.decision === 'dismiss') {
        outcome = 'dismissed';
        await setStatus(tx, report, 'dismissed');
      } else if (input.decision === 'escalate') {
        outcome = 'escalated';
        await setStatus(tx, report, 'in_review', ESCALATED_PRIORITY);
      } else {
        const subject = (await identityFacts(tx, [report.reportedUserId])).get(report.reportedUserId);
        if (!subject || (subject.status !== 'active' && subject.status !== 'deletion_pending')) {
          throw new ModerationError('conflict'); // the identity no longer exists: dismiss instead
        }
        const timed = input.decision === 'matchmaking_restriction' || input.decision === 'temporary_suspension';
        const hours = input.durationHours;
        if (
          timed !== (hours !== undefined) ||
          (hours !== undefined && !(Number.isInteger(hours) && hours >= 1 && hours <= 8760))
        ) {
          throw new ModerationError('invalid');
        }
        const applied = await safety.applyIn(tx, {
          userId: report.reportedUserId,
          type: input.decision,
          reasonCode: report.category,
          reportId: report.reportId,
          issuedBy: actor,
          ...(hours === undefined ? {} : { endsAt: new Date(Date.now() + hours * 3_600_000) }),
        });
        sanctionId = applied.sanctionId;
        hashes = applied.hashes;
        outcome = 'sanction_applied';
        await setStatus(tx, report, 'actioned');
        await event(tx, {
          reportId: report.reportId,
          sanctionId,
          subjectUserId: report.reportedUserId,
          type: 'sanction_applied',
          actor,
          details: { type: input.decision },
        });
      }
      await tx.query(
        `INSERT INTO moderation.report_reviews (report_id, reviewer_admin_id, outcome, sanction_id, notes, underage_finding)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [report.reportId, input.adminId, outcome, sanctionId, notes, input.underageFinding ?? null],
      );
      await event(tx, {
        reportId: report.reportId,
        subjectUserId: report.reportedUserId,
        type: 'review_recorded',
        actor,
        details: { outcome },
      });
      await writeOutboxEvent(tx, {
        aggregateType: 'report',
        aggregateId: String(report.reportId),
        eventType: 'moderation.decided',
        payload: { report_id: String(report.reportId), reported_user_id: String(report.reportedUserId), outcome },
      });
      return { report, outcome, sanctionId, hashes };
    },

    async afterDecision(result: { readonly hashes: readonly Buffer[] }): Promise<void> {
      await safety.afterApply(result.hashes);
    },

    /** A sanction applied outside a report (Safety controls), with its timeline entry. */
    async sanctionIn(
      tx: Queryable,
      input: {
        readonly userId: number;
        readonly adminId: number;
        readonly type: SanctionType;
        readonly reasonCode: string;
        readonly durationHours?: number | undefined;
      },
    ) {
      const subject = (await identityFacts(tx, [input.userId])).get(input.userId);
      if (!subject || (subject.status !== 'active' && subject.status !== 'deletion_pending')) {
        throw new ModerationError('conflict');
      }
      const applied = await safety.applyIn(tx, {
        userId: input.userId,
        type: input.type,
        reasonCode: input.reasonCode,
        issuedBy: { kind: 'admin', adminId: input.adminId },
        ...(input.durationHours === undefined
          ? {}
          : { endsAt: new Date(Date.now() + input.durationHours * 3_600_000) }),
      });
      await event(tx, {
        sanctionId: applied.sanctionId,
        subjectUserId: input.userId,
        type: 'sanction_applied',
        actor: { kind: 'admin', adminId: input.adminId },
        details: { type: input.type },
      });
      return applied;
    },

    async liftIn(tx: Queryable, input: { sanctionId: number; adminId: number; reason: string }) {
      const lifted = await safety.liftIn(tx, input.sanctionId, { adminId: input.adminId, reason: input.reason });
      if (!lifted) throw new ModerationError('conflict');
      await event(tx, {
        sanctionId: input.sanctionId,
        subjectUserId: lifted.userId,
        type: 'sanction_lifted',
        actor: { kind: 'admin', adminId: input.adminId },
        details: { type: lifted.type },
      });
      return lifted;
    },

    /** Adds `sanction_expired` to the timeline once for each sanction that ran out. Restrictions end by time alone. */
    async sweepExpired(limit = 100): Promise<number> {
      let added = 0;
      for (const s of await safety.recentlyExpired(limit)) {
        const r = await durable.query(
          `INSERT INTO moderation.moderation_events (sanction_id, subject_user_id, event_type, actor_kind)
           SELECT $1::bigint, $2::bigint, 'sanction_expired', 'system'
            WHERE NOT EXISTS (SELECT 1 FROM moderation.moderation_events
                               WHERE sanction_id = $1::bigint AND event_type = 'sanction_expired')`,
          [s.sanctionId, s.userId],
        );
        added += r.rowCount ?? 0;
      }
      return added;
    },
  };
}

export type Moderation = ReturnType<typeof createModeration>;

/**
 * OD-19, at the permanent purge of an account: the reports that account FILED stay for the OD-20 schedule but stop
 * naming the reporter (the link is cut; nothing else about the reporter was ever stored on a report). Reports ABOUT
 * the account stay too, on the retired identity (a tombstone with no name or e-mail). Idempotent; same transaction as
 * the purge. Returns how many reports were anonymized.
 */
export async function anonymizeReporter(tx: Queryable, userId: number): Promise<number> {
  const done = await tx.query(
    `UPDATE moderation.user_reports
        SET reporter_user_id = NULL, reporter_anonymized_at = now(), row_version = row_version + 1
      WHERE reporter_user_id = $1`,
    [userId],
  );
  return done.rowCount ?? 0;
}
