/**
 * Aggregate activity counters (OD-29, approved 2026-12-22): a number per hour and per kind, with no identity in it and
 * nothing per user. They live in the ephemeral store for 48 hours; `metrics.ts` copies the closed hours to
 * `administration.metrics_hourly`, which keeps them 12 months (OD-20).
 */
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';

export const STAT_NAMES = [
  'matching_joined',
  'matching_matched',
  'matching_relaxed',
  /** A reservation was made: two people were put in a call. */
  'calls_started',
  /** A call that had connected has ended. */
  'calls_completed',
  /** The total length of the completed calls, in seconds (with `calls_completed` this gives the average). */
  'call_seconds',
  /** A call that never connected (the connection timeout, or a refused connection). */
  'calls_failed',
  'calls_ended',
  'reports_filed',
] as const;
export type StatName = (typeof STAT_NAMES)[number];

const HOUR = 3_600_000;
const TTL = 48 * HOUR;

export function createStats(ephemeral: EphemeralStore, now: () => number = Date.now) {
  const key = (name: StatName, hour: number) => `match:stats:${name}:${hour}`;
  async function read(hour: number): Promise<Record<StatName, number>> {
    const values = await Promise.all(STAT_NAMES.map((n) => ephemeral.get(key(n, hour))));
    return Object.fromEntries(STAT_NAMES.map((n, j) => [n, Number(values[j] ?? 0)])) as Record<StatName, number>;
  }
  return {
    /** Fire and forget: monitoring never affects the action it counts. */
    count(name: StatName): void {
      void ephemeral.incr(key(name, Math.floor(now() / HOUR)), TTL).catch(() => undefined);
    },
    /** Adds a whole amount (a total of seconds, for example). Fire and forget. */
    add(name: StatName, amount: number): void {
      if (!Number.isSafeInteger(amount) || amount < 1) return;
      void ephemeral.add(key(name, Math.floor(now() / HOUR)), amount, TTL).catch(() => undefined);
    },
    /** The hours up to and including the current one, oldest first. */
    async hourly(hours = 24): Promise<readonly { readonly hour: string; readonly values: Record<StatName, number> }[]> {
      const current = Math.floor(now() / HOUR);
      return Promise.all(
        Array.from({ length: hours }, async (_, i) => {
          const hour = current - (hours - 1 - i);
          return { hour: new Date(hour * HOUR).toISOString(), values: await read(hour) };
        }),
      );
    },
  };
}

export type Stats = ReturnType<typeof createStats>;
