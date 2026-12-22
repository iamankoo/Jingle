/**
 * The staff audit log (task 8.7; postgresql-schema.md §7.3; AD-20). Entries are appended in the transaction of the
 * action they describe, so an action whose entry cannot be written does not happen. The application role cannot
 * update or delete (grants and a trigger), and each entry's hash covers the previous one, so a change made by someone
 * who can bypass both is detectable by `verifyChain`. It is tamper evidence, not immutability.
 */
import { createHash } from 'node:crypto';
import type { Queryable } from '../../infra/durable/durable-store.js';

export type AuditOutcome = 'allowed' | 'denied' | 'failed';

export interface AuditEntry {
  readonly actorAdminId: number | null;
  readonly action: string;
  readonly outcome: AuditOutcome;
  readonly target?: { readonly kind: string; readonly id: string } | undefined;
  readonly reason?: string | undefined;
  readonly before?: Record<string, unknown> | undefined;
  readonly after?: Record<string, unknown> | undefined;
  readonly requestId?: string | undefined;
}

/** A stable text form: object keys sorted, so a value read back from jsonb hashes as it was written. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
    .join(',')}}`;
}

interface Stored extends Record<string, unknown> {
  audit_id: string;
  occurred_at: Date;
  actor_admin_id: string | null;
  action: string;
  outcome: AuditOutcome;
  target_kind: string | null;
  target_id: string | null;
  reason: string | null;
  before_state: unknown;
  after_state: unknown;
  request_id: string | null;
  previous_hash: Buffer | null;
  entry_hash: Buffer;
}

const hashOf = (
  r: Pick<
    Stored,
    | 'occurred_at'
    | 'actor_admin_id'
    | 'action'
    | 'outcome'
    | 'target_kind'
    | 'target_id'
    | 'reason'
    | 'before_state'
    | 'after_state'
    | 'request_id'
    | 'previous_hash'
  >,
): Buffer =>
  createHash('sha256')
    .update(
      canonical([
        r.occurred_at,
        r.actor_admin_id === null ? null : String(r.actor_admin_id),
        r.action,
        r.outcome,
        r.target_kind,
        r.target_id,
        r.reason,
        r.before_state,
        r.after_state,
        r.request_id,
        r.previous_hash === null ? null : r.previous_hash.toString('hex'),
      ]),
    )
    .digest();

/** Must run inside a transaction; take it LAST, after the action's own locks. */
export async function appendAudit(tx: Queryable, entry: AuditEntry): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('jingle:audit-chain', 0))`);
  const previous = (
    await tx.query<{ entry_hash: Buffer }>(
      'SELECT entry_hash FROM administration.admin_audit_logs ORDER BY audit_id DESC LIMIT 1',
    )
  ).rows[0]?.entry_hash;
  const row = {
    occurred_at: new Date(),
    actor_admin_id: entry.actorAdminId === null ? null : String(entry.actorAdminId),
    action: entry.action,
    outcome: entry.outcome,
    target_kind: entry.target?.kind ?? null,
    target_id: entry.target?.id ?? null,
    reason: entry.reason ?? null,
    before_state: entry.before ?? null,
    after_state: entry.after ?? null,
    request_id: entry.requestId ?? null,
    previous_hash: previous ?? null,
  };
  await tx.query(
    `INSERT INTO administration.admin_audit_logs
       (occurred_at, actor_admin_id, action, outcome, target_kind, target_id, reason, before_state, after_state,
        request_id, previous_hash, entry_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12)`,
    [
      row.occurred_at,
      row.actor_admin_id,
      row.action,
      row.outcome,
      row.target_kind,
      row.target_id,
      row.reason,
      row.before_state === null ? null : JSON.stringify(row.before_state),
      row.after_state === null ? null : JSON.stringify(row.after_state),
      row.request_id,
      row.previous_hash,
      hashOf(row),
    ],
  );
}

export async function listAudit(
  db: Queryable,
  filter: {
    readonly actorAdminId?: number | undefined;
    readonly action?: string | undefined;
    readonly outcome?: AuditOutcome | undefined;
    readonly beforeId?: number | undefined;
    readonly limit?: number | undefined;
  },
) {
  const rows = (
    await db.query<Stored & { actor_login: string | null }>(
      `SELECT l.*, a.login_name AS actor_login
         FROM administration.admin_audit_logs l
         LEFT JOIN administration.admin_users a ON a.admin_id = l.actor_admin_id
        WHERE ($1::bigint IS NULL OR l.actor_admin_id = $1) AND ($2::text IS NULL OR l.action = $2)
          AND ($3::text IS NULL OR l.outcome = $3) AND ($4::bigint IS NULL OR l.audit_id < $4)
        ORDER BY l.audit_id DESC LIMIT $5`,
      [
        filter.actorAdminId ?? null,
        filter.action ?? null,
        filter.outcome ?? null,
        filter.beforeId ?? null,
        Math.min(filter.limit ?? 50, 200),
      ],
    )
  ).rows;
  return rows.map((r) => ({
    id: Number(r.audit_id),
    at: r.occurred_at,
    actor: r.actor_login,
    action: r.action,
    outcome: r.outcome,
    target: r.target_kind === null ? null : { kind: r.target_kind, id: r.target_id },
    reason: r.reason,
    before: r.before_state,
    after: r.after_state,
  }));
}

/**
 * Deletes, in one bounded batch, audit entries older than two years (OD-20) through the database function that holds the
 * schedule. The application role has no DELETE privilege on the table, and a trigger refuses any other deletion.
 * Returns how many entries were deleted; call again until it returns 0.
 */
export async function purgeExpiredAudit(db: Queryable, batch: number): Promise<number> {
  const row = (await db.query<{ n: number }>('SELECT administration.purge_expired_audit($1) AS n', [batch])).rows[0];
  return row?.n ?? 0;
}

/** Walks the chain oldest first. `brokenAt` is the first entry that does not match, or null. */
export async function verifyChain(
  db: Queryable,
): Promise<{ readonly checked: number; readonly brokenAt: number | null }> {
  let after = 0;
  let previous: Buffer | null = null;
  let checked = 0;
  for (;;) {
    const rows: Stored[] = (
      await db.query<Stored>(
        'SELECT * FROM administration.admin_audit_logs WHERE audit_id > $1 ORDER BY audit_id LIMIT 1000',
        [after],
      )
    ).rows;
    if (rows.length === 0) return { checked, brokenAt: null };
    for (const r of rows) {
      const linked = previous === null ? true : r.previous_hash !== null && r.previous_hash.equals(previous);
      if (!linked || !hashOf(r).equals(r.entry_hash)) return { checked, brokenAt: Number(r.audit_id) };
      previous = r.entry_hash;
      after = Number(r.audit_id);
      checked += 1;
    }
  }
}
