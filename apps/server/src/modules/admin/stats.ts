/**
 * Coarse activity counters for staff monitoring: a number per hour, kept 48 hours, with no identity in it. Longer
 * history, and anything per user or per region, is not collected (OD-29 is open).
 */
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';

export const STAT_NAMES = [
  'matching_joined',
  'matching_matched',
  'matching_relaxed',
  'calls_ended',
  'reports_filed',
] as const;
export type StatName = (typeof STAT_NAMES)[number];

const HOUR = 3_600_000;
const TTL = 48 * HOUR;

export function createStats(ephemeral: EphemeralStore, now: () => number = Date.now) {
  const key = (name: StatName, hour: number) => `match:stats:${name}:${hour}`;
  return {
    /** Fire and forget: monitoring never affects the action it counts. */
    count(name: StatName): void {
      void ephemeral.incr(key(name, Math.floor(now() / HOUR)), TTL).catch(() => undefined);
    },
    async hourly(hours = 24): Promise<readonly { readonly hour: string; readonly values: Record<StatName, number> }[]> {
      const current = Math.floor(now() / HOUR);
      return Promise.all(
        Array.from({ length: hours }, async (_, i) => {
          const hour = current - (hours - 1 - i);
          const values = await Promise.all(STAT_NAMES.map((n) => ephemeral.get(key(n, hour))));
          return {
            hour: new Date(hour * HOUR).toISOString(),
            values: Object.fromEntries(STAT_NAMES.map((n, j) => [n, Number(values[j] ?? 0)])) as Record<
              StatName,
              number
            >,
          };
        }),
      );
    },
  };
}

export type Stats = ReturnType<typeof createStats>;
