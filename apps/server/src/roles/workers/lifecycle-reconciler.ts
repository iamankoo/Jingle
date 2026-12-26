/**
 * Deletion and lifecycle reconciliation (Phase 9.2; data-lifecycle.md §3.2, §6.3 to §6.5, §10; observability-and-recovery.md §10.2).
 *
 * PostgreSQL is authoritative for account state. The deletion events, the presence sweep and the TTLs normally clean up every
 * cache and live structure; this job repairs the drift they can leave: an event that was never consumed (or whose consumer
 * crashed before acknowledging), a stale presence lease, search, call hint, pending request or block-set cache of an account
 * that is no longer usable. It reads the durable state and only ever REMOVES live or cached state of accounts that are not
 * `active`; it never creates, restores or purges anything, and never touches an active account.
 *
 *  - Idempotent and safe under concurrency: every step is itself idempotent, so two runs, or two instances, repeat work and
 *    never conflict. A run is bounded (batches of `batch`, at most `maxBatches`); what it could not reach is reported as backlog.
 *  - Fail closed: if PostgreSQL cannot answer, the run throws before any repair. The status of each account is read again
 *    immediately before its repair, so an account restored in the meantime is skipped.
 *  - One failing account does not stop the others; failures are counted and reported at the end.
 *  - Logs and metrics carry counts only, never an identifier.
 */
import type { DurableStore } from '../../infra/durable/durable-store.js';
import type { ComposedServices } from '../compose.js';
import type { JobOutcome } from './job-runner.js';

export interface ReconcileOptions {
  /** Accounts per database page. */
  readonly batch?: number;
  /** Pages per run. */
  readonly maxBatches?: number;
  /** Purged or expired identities younger than this many days are re-checked (older leftovers have long since passed every TTL). */
  readonly lookbackDays?: number;
  /** Where the previous bounded run stopped (its `nextCursor`); 0 starts from the beginning. */
  readonly after?: number;
}

export interface ReconcileResult extends JobOutcome {
  readonly examined: number;
  readonly skippedActive: number;
  readonly failures: number;
  /** Pass this as `after` to the next run; 0 when every candidate was reached (the next run starts over). */
  readonly nextCursor: number;
}

type Services = Pick<ComposedServices, 'presence' | 'matchmaking' | 'orchestrator' | 'requests' | 'social'>;

interface Candidate {
  readonly user_id: string;
}

export async function reconcileLifecycle(
  services: Services,
  durable: DurableStore,
  options: ReconcileOptions = {},
): Promise<ReconcileResult> {
  const batch = options.batch ?? 100;
  const maxBatches = options.maxBatches ?? 10;
  const lookbackDays = options.lookbackDays ?? 3;
  const items: Record<string, number> = {
    presence: 0,
    searches: 0,
    calls: 0,
    requests: 0,
    call_hints: 0,
  };
  let examined = 0;
  let skippedActive = 0;
  let failures = 0;
  let cursor = options.after ?? 0;
  let more = false;

  for (let page = 0; page < maxBatches; page += 1) {
    const rows = (
      await durable.query<Candidate>(
        `SELECT user_id::text FROM identity.users
          WHERE user_id > $1
            AND (account_status = 'deletion_pending'
                 OR (account_status IN ('purged', 'expired') AND retired_at >= now() - make_interval(days => $2)))
          ORDER BY user_id LIMIT $3`,
        [cursor, lookbackDays, batch],
      )
    ).rows;
    if (rows.length === 0) break;
    more = rows.length === batch;
    for (const row of rows) {
      const userId = Number(row.user_id);
      cursor = userId;
      examined += 1;
      try {
        // Authoritative state again, right before acting: an account restored since the page was read is left alone.
        const status = (
          await durable.query<{ account_status: string }>(
            'SELECT account_status FROM identity.users WHERE user_id = $1',
            [userId],
          )
        ).rows[0]?.account_status;
        if (status === undefined || status === 'active') {
          skippedActive += 1;
          continue;
        }
        if ((await services.presence.readLease(userId)) !== null) items['presence'] = (items['presence'] ?? 0) + 1;
        await services.presence.withdraw(userId);
        if (await services.matchmaking.purgeUser(userId)) items['searches'] = (items['searches'] ?? 0) + 1;
        if (await services.orchestrator.endCallOf(userId, 'ended')) items['calls'] = (items['calls'] ?? 0) + 1;
        items['requests'] = (items['requests'] ?? 0) + (await services.requests.cancelAllOf(userId));
        items['call_hints'] = (items['call_hints'] ?? 0) + (await services.orchestrator.reconcileHints([userId]));
        await services.social.evictBlockCache(userId);
      } catch {
        failures += 1; // counted; the next run repeats this account
      }
    }
    if (!more) break;
  }
  let backlog = 0;
  if (more)
    backlog = Number(
      (
        await durable.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM identity.users
            WHERE user_id > $1
              AND (account_status = 'deletion_pending'
                   OR (account_status IN ('purged', 'expired') AND retired_at >= now() - make_interval(days => $2)))`,
          [cursor, lookbackDays],
        )
      ).rows[0]?.n ?? 0,
    );
  return { examined, skippedActive, failures, items, backlog, nextCursor: more ? cursor : 0 };
}
