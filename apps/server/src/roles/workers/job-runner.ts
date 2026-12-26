/**
 * Instrumentation for the retention, purge and reconciliation loops (Phase 9.2). Every run records its count, duration,
 * result, the number of records it deleted or repaired, and the time of its last success. Counts only: no row, identifier or
 * message ever reaches a log line or a metric label.
 */
import type { Logger } from '../../observability/logger.js';
import { errorClass } from '../../infra/outbox/outbox-dispatcher.js';
import type { Metrics } from '../../observability/metrics.js';

export interface JobOutcome {
  /** Records deleted or repaired, by kind. */
  readonly items?: Readonly<Record<string, number>>;
  /** Candidates that remained for the next run (bounded batches). */
  readonly backlog?: number;
}

export async function runInstrumented(
  job: string,
  deps: { readonly logger: Logger; readonly metrics: Metrics },
  work: () => Promise<JobOutcome | undefined>,
): Promise<boolean> {
  const { logger, metrics } = deps;
  const started = process.hrtime.bigint();
  const seconds = () => Number(process.hrtime.bigint() - started) / 1e9;
  try {
    const outcome = (await work()) ?? {};
    for (const [kind, n] of Object.entries(outcome.items ?? {}))
      if (n > 0) metrics.lifecycleItems.inc({ job, kind }, n);
    if (outcome.backlog !== undefined) metrics.lifecycleBacklog.set({ job }, outcome.backlog);
    metrics.lifecycleRuns.inc({ job, result: 'ok' });
    metrics.lifecycleDuration.observe({ job }, seconds());
    metrics.lifecycleLastSuccess.set({ job }, Date.now() / 1000);
    const total = Object.values(outcome.items ?? {}).reduce((a, b) => a + b, 0);
    if (total > 0)
      logger.info({ job, items: outcome.items, backlog: outcome.backlog ?? 0 }, 'lifecycle job changed records');
    return true;
  } catch (error) {
    metrics.lifecycleRuns.inc({ job, result: 'error' });
    metrics.lifecycleDuration.observe({ job }, seconds());
    logger.error({ job, error: errorClass(error) }, 'lifecycle job failed');
    return false;
  }
}
