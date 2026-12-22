/**
 * Durable aggregate metrics (OD-29, OD-20): hourly counts copied from the live counters, kept 12 months, and the
 * daily, weekly and monthly series built from them. Only counts and totals are stored: nothing identifies a person,
 * a session or a call, and nothing per user is computed.
 */
import type { DurableStore } from '../../infra/durable/durable-store.js';
import { STAT_NAMES, type Stats } from './stats.js';

export type Period = 'day' | 'week' | 'month';
export const PERIODS: readonly Period[] = ['day', 'week', 'month'];

/** How far back each period looks. Never more than the 12 months that are kept. */
export const PERIOD_WINDOW_DAYS: Readonly<Record<Period, number>> = { day: 30, week: 182, month: 365 };

/** The metric that is a peak, not a sum: the most people online in an hour, sampled by the workers. */
export const ONLINE_PEAK = 'online_peak';

/**
 * A count from 1 to this number minus one is not shown where it describes people (registrations, reports, decisions, sanctions): in a small
 * group a figure can point at one person. Totals of events that are not about a person (calls, searches) are exact.
 */
export const MIN_GROUP = 5;
/** Zero is shown as zero (it describes nobody); one to four is withheld. */
export const guard = (n: number): number | null => (n === 0 || n >= MIN_GROUP ? n : null);

export function createMetrics(deps: {
  readonly durable: DurableStore;
  readonly stats: Stats;
  readonly now?: () => number;
}) {
  const { durable, stats } = deps;
  const now = deps.now ?? Date.now;
  return {
    /**
     * Copies the live counters of the last few hours to the durable table. Safe to repeat: a count only ever grows
     * within its hour, so the larger value wins. The workers call it every few minutes.
     */
    async rollup(hours = 4): Promise<number> {
      let written = 0;
      for (const { hour, values } of await stats.hourly(hours)) {
        for (const name of STAT_NAMES) {
          const value = values[name];
          if (value < 1) continue;
          await durable.query(
            `INSERT INTO administration.metrics_hourly (hour, metric, value) VALUES ($1, $2, $3)
             ON CONFLICT (hour, metric) DO UPDATE SET value = GREATEST(administration.metrics_hourly.value, EXCLUDED.value)`,
            [hour, name, value],
          );
          written += 1;
        }
      }
      return written;
    },

    /** Records how many people are online now, as the peak of the current hour. */
    async samplePeak(online: number): Promise<void> {
      if (!Number.isSafeInteger(online) || online < 0) return;
      const hour = new Date(Math.floor(now() / 3_600_000) * 3_600_000);
      await durable.query(
        `INSERT INTO administration.metrics_hourly (hour, metric, value) VALUES ($1, $2, $3)
         ON CONFLICT (hour, metric) DO UPDATE SET value = GREATEST(administration.metrics_hourly.value, EXCLUDED.value)`,
        [hour, ONLINE_PEAK, online],
      );
    },

    /** Deletes, in one bounded batch, hours older than 12 months. Call again until it returns 0. */
    async purgeExpired(batch: number): Promise<number> {
      const r = await durable.query(
        `DELETE FROM administration.metrics_hourly
          WHERE (hour, metric) IN (
            SELECT hour, metric FROM administration.metrics_hourly
             WHERE hour < now() - interval '12 months' ORDER BY hour LIMIT $1)`,
        [batch],
      );
      return r.rowCount ?? 0;
    },

    /** One row per UTC day, week or month with each metric: sums, and the peak for `online_peak`. */
    async series(
      period: Period,
      since: Date,
    ): Promise<readonly { readonly bucket: string; readonly values: Record<string, number> }[]> {
      const rows = (
        await durable.query<{ bucket: string; metric: string; value: string }>(
          `SELECT to_char(date_trunc($1, hour AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket, metric,
                  (CASE WHEN metric = '${ONLINE_PEAK}' THEN max(value) ELSE sum(value) END)::text AS value
             FROM administration.metrics_hourly WHERE hour >= $2 GROUP BY 1, 2 ORDER BY 1`,
          [period, since],
        )
      ).rows;
      const byBucket = new Map<string, Record<string, number>>();
      for (const r of rows) {
        const values = byBucket.get(r.bucket) ?? {};
        values[r.metric] = Number(r.value);
        byBucket.set(r.bucket, values);
      }
      return [...byBucket].map(([bucket, values]) => ({ bucket, values }));
    },
  };
}

export type Metrics = ReturnType<typeof createMetrics>;
