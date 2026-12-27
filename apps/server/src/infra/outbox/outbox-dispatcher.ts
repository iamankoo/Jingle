/**
 * Outbox dispatcher (task 1.5; postgresql-schema.md §8.1 "Dispatch, retries,
 * ordering and failure recovery", DBD-60). Runs in Background Workers.
 *
 * - At least once to each handler; each PostgreSQL effect exactly once: the
 *   handler's consumed_events row is inserted FIRST in the same transaction as
 *   its effect, so a concurrent or repeated run either sees the row or blocks on
 *   it and skips.
 * - Claims: pending, due, no live claim, and no earlier open (pending or dead)
 *   event of the same aggregate; FOR UPDATE SKIP LOCKED; lease in claimed_until.
 * - Retry: attempts + 1, error class only, exponential backoff with jitter;
 *   after max attempts the event is dead and keeps blocking its aggregate.
 * - Wake-up: bus:wake:outbox plus polling.
 */
import type { DurableEventType } from '@jingle/contracts';
import { CHANNELS, type EventBus } from '../bus/event-bus.js';
import type { DurableStore, Queryable } from '../durable/durable-store.js';
import { withCorrelation } from '../../observability/correlation.js';
import type { Logger } from '../../observability/logger.js';
import type { Metrics } from '../../observability/metrics.js';

export interface OutboxEvent {
  readonly eventId: string;
  readonly eventUuid: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly eventType: DurableEventType;
  readonly schemaVersion: number;
  readonly payload: Record<string, unknown>;
  readonly occurredAt: Date;
  readonly attempts: number;
}

export interface OutboxHandler {
  /** Unique, stable name, for example `matchmaking.purge_on_block`. */
  readonly name: string;
  readonly eventTypes: readonly DurableEventType[];
  /**
   * Called inside a transaction. PostgreSQL effects must use `tx`. Valkey or
   * Pub/Sub effects must be idempotent (DEL, set-to-value, SET NX keyed by event_uuid).
   */
  handle(event: OutboxEvent, tx: Queryable): Promise<void>;
}

export interface DispatcherSettings {
  readonly instanceId: string;
  readonly batchSize: number;
  readonly leaseMs: number;
  readonly pollIntervalMs: number;
  readonly backoffBaseMs: number;
  readonly backoffCapMs: number;
  readonly maxAttempts: number;
}

export interface DispatcherDeps {
  readonly store: DurableStore;
  readonly bus?: EventBus;
  readonly logger: Logger;
  readonly metrics?: Metrics;
  readonly random?: () => number;
}

/** min(base × 2^attempts, cap), shortened by up to 20 % at random (jitter). */
export function computeBackoffMs(
  attempts: number,
  baseMs: number,
  capMs: number,
  random: () => number = Math.random,
): number {
  const raw = Math.min(baseMs * 2 ** Math.min(attempts, 30), capMs);
  return Math.max(1, Math.round(raw * (1 - 0.2 * random())));
}

/** Error class only: never the message, which may carry data. */
export function errorClass(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error;
  return /^[A-Za-z0-9_.]{1,64}$/.test(name) ? name : 'Error';
}

interface EventRow {
  event_id: string;
  event_uuid: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: DurableEventType;
  schema_version: number;
  payload: Record<string, unknown>;
  occurred_at: Date;
  attempts: number;
}

const CLAIM_SQL = `
WITH candidates AS (
  SELECT e.event_id
    FROM platform.outbox_events e
   WHERE e.status = 'pending'
     AND e.next_attempt_at <= now()
     AND (e.claimed_until IS NULL OR e.claimed_until < now())
     AND NOT EXISTS (
           SELECT 1 FROM platform.outbox_events p
            WHERE p.aggregate_type = e.aggregate_type
              AND p.aggregate_id = e.aggregate_id
              AND p.event_id < e.event_id
              AND p.status <> 'dispatched')
   ORDER BY e.event_id
   LIMIT $1
   FOR UPDATE SKIP LOCKED
)
UPDATE platform.outbox_events o
   SET claimed_by = $2,
       claimed_until = now() + make_interval(secs => $3::double precision / 1000)
  FROM candidates c
 WHERE o.event_id = c.event_id
RETURNING o.event_id::text AS event_id, o.event_uuid::text AS event_uuid, o.aggregate_type, o.aggregate_id,
          o.event_type, o.schema_version, o.payload, o.occurred_at, o.attempts`;

export class OutboxDispatcher {
  private readonly handlersByType = new Map<string, OutboxHandler[]>();
  private running = false;
  private loop: Promise<void> | undefined;
  private wake: (() => void) | undefined;
  /** A hint that arrived while a pass was running: its event may be newer than the claim, so another pass follows. */
  private hinted = false;
  private unsubscribe: (() => Promise<void>) | undefined;

  constructor(
    private readonly settings: DispatcherSettings,
    private readonly deps: DispatcherDeps,
    handlers: readonly OutboxHandler[] = [],
  ) {
    const names = new Set<string>();
    for (const handler of handlers) {
      if (names.has(handler.name)) throw new Error(`duplicate outbox handler name ${handler.name}`);
      names.add(handler.name);
      for (const type of handler.eventTypes) {
        const list = this.handlersByType.get(type) ?? [];
        list.push(handler);
        this.handlersByType.set(type, list);
      }
    }
  }

  /** Claims and processes one batch. Returns the number of events claimed. */
  async runOnce(): Promise<number> {
    const { store } = this.deps;
    const claimed = await store.transaction((tx) =>
      tx.query<EventRow>(CLAIM_SQL, [this.settings.batchSize, this.settings.instanceId, this.settings.leaseMs]),
    );
    const rows = [...claimed.rows].sort((a, b) => Number(BigInt(a.event_id) - BigInt(b.event_id)));
    for (const row of rows) {
      const event: OutboxEvent = {
        eventId: row.event_id,
        eventUuid: row.event_uuid,
        aggregateType: row.aggregate_type,
        aggregateId: row.aggregate_id,
        eventType: row.event_type,
        schemaVersion: row.schema_version,
        payload: row.payload,
        occurredAt: row.occurred_at,
        attempts: row.attempts,
      };
      await withCorrelation(event.eventUuid, () => this.processEvent(event));
    }
    return rows.length;
  }

  private async processEvent(event: OutboxEvent): Promise<void> {
    const { store, logger, metrics } = this.deps;
    const handlers = this.handlersByType.get(event.eventType) ?? [];
    for (const handler of handlers) {
      try {
        await store.transaction(async (tx) => {
          const inserted = await tx.query(
            `INSERT INTO platform.consumed_events (consumer_name, event_id) VALUES ($1, $2)
             ON CONFLICT (consumer_name, event_id) DO NOTHING RETURNING event_id`,
            [handler.name, event.eventId],
          );
          if (inserted.rowCount === 0) return; // already took effect: skip
          await handler.handle(event, tx);
        });
      } catch (error) {
        const cls = errorClass(error);
        metrics?.outboxFailures.inc({ error: cls });
        await this.recordFailure(event, cls);
        logger.warn(
          { eventId: event.eventId, eventType: event.eventType, handler: handler.name, error: cls },
          'outbox handler failed',
        );
        return;
      }
    }
    const done = await store.query(
      `UPDATE platform.outbox_events
          SET status = 'dispatched', dispatched_at = now(), claimed_by = NULL, claimed_until = NULL
        WHERE event_id = $1 AND status = 'pending' AND claimed_by = $2`,
      [event.eventId, this.settings.instanceId],
    );
    if (done.rowCount === 1) metrics?.outboxDispatched.inc();
  }

  private async recordFailure(event: OutboxEvent, cls: string): Promise<void> {
    const attempts = event.attempts + 1;
    const dead = attempts >= this.settings.maxAttempts;
    const delayMs = computeBackoffMs(
      attempts - 1,
      this.settings.backoffBaseMs,
      this.settings.backoffCapMs,
      this.deps.random,
    );
    const result = await this.deps.store.query(
      `UPDATE platform.outbox_events
          SET attempts = $3,
              last_error = $4,
              status = CASE WHEN $5::boolean THEN 'dead' ELSE 'pending' END,
              next_attempt_at = now() + make_interval(secs => $6::double precision / 1000),
              dead_at = CASE WHEN $5::boolean THEN now() END,
              claimed_by = NULL, claimed_until = NULL
        WHERE event_id = $1 AND status = 'pending' AND claimed_by = $2`,
      [event.eventId, this.settings.instanceId, attempts, cls, dead, delayMs],
    );
    if (dead && result.rowCount === 1) {
      this.deps.metrics?.outboxDead.inc();
      // Alertmanager rule: any dead event alerts (postgresql-schema.md §8.1).
      this.deps.logger.error({ eventId: event.eventId, eventType: event.eventType, attempts }, 'outbox event is dead');
    }
  }

  /**
   * Retention (postgresql-schema.md §3): dispatched events, with their `consumed_events` rows (cascade), are deleted once
   * older than the period. Pending events are never touched. One call deletes at most `batchSize × maxBatches` rows (the
   * next sweep takes the rest), and several workers may run it at once.
   */
  async purgeDispatched(retentionSeconds: number, batchSize = 1_000, maxBatches = 100): Promise<number> {
    return (await this.purge('dispatched', 'dispatched_at', retentionSeconds, batchSize, maxBatches)).length;
  }

  /**
   * The same for dead events, counted from the day they died (owner decision 2026-12-20). Their effect is given up for
   * good, and later events of the same aggregate are no longer held back. Returns how many of each type went: the type
   * names an action, never a person.
   */
  async purgeDead(retentionSeconds: number, batchSize = 1_000, maxBatches = 100): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const type of await this.purge('dead', 'dead_at', retentionSeconds, batchSize, maxBatches)) {
      counts[type] = (counts[type] ?? 0) + 1;
    }
    return counts;
  }

  /** `status` and `column` are the two fixed pairs above, never input. */
  private async purge(
    status: 'dispatched' | 'dead',
    column: 'dispatched_at' | 'dead_at',
    retentionSeconds: number,
    batchSize: number,
    maxBatches: number,
  ): Promise<string[]> {
    const types: string[] = [];
    for (let batch = 0; batch < maxBatches; batch += 1) {
      const { rows } = await this.deps.store.query<{ event_type: string }>(
        `DELETE FROM platform.outbox_events WHERE event_id IN (
           SELECT event_id FROM platform.outbox_events
            WHERE status = '${status}' AND ${column} < now() - make_interval(secs => $1::double precision)
            ORDER BY ${column} LIMIT $2 FOR UPDATE SKIP LOCKED)
         RETURNING event_type`,
        [retentionSeconds, batchSize],
      );
      types.push(...rows.map((r) => r.event_type));
      if (rows.length < batchSize) break;
    }
    return types;
  }

  /** Updates the backlog gauges. */
  async refreshGauges(): Promise<void> {
    const { metrics, store } = this.deps;
    if (!metrics) return;
    const r = await store.query<{ pending: string; oldest: number | null }>(
      `SELECT count(*)::text AS pending, EXTRACT(EPOCH FROM now() - min(occurred_at))::float8 AS oldest
         FROM platform.outbox_events WHERE status = 'pending'`,
    );
    metrics.outboxPending.set(Number(r.rows[0]?.pending ?? 0));
    metrics.outboxOldestPendingSeconds.set(r.rows[0]?.oldest ?? 0);
    const d = await store.query<{ dead: string; blocked_events: string; blocked_aggregates: string }>(
      `SELECT (SELECT count(*) FROM platform.outbox_events WHERE status = 'dead')::text AS dead,
              count(*)::text AS blocked_events,
              count(DISTINCT (e.aggregate_type, e.aggregate_id))::text AS blocked_aggregates
         FROM platform.outbox_events e
        WHERE e.status = 'pending'
          AND EXISTS (SELECT 1 FROM platform.outbox_events p
                       WHERE p.aggregate_type = e.aggregate_type AND p.aggregate_id = e.aggregate_id
                         AND p.event_id < e.event_id AND p.status = 'dead')`,
    );
    metrics.outboxDeadCurrent.set(Number(d.rows[0]?.dead ?? 0));
    metrics.outboxBlockedEvents.set(Number(d.rows[0]?.blocked_events ?? 0));
    metrics.outboxBlockedAggregates.set(Number(d.rows[0]?.blocked_aggregates ?? 0));
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    if (this.deps.bus) {
      this.unsubscribe = await this.deps.bus
        .subscribe(CHANNELS.wakeOutbox, () => {
          this.hinted = true;
          this.wake?.();
        })
        .catch(() => undefined); // Valkey down: polling still dispatches
    }
    this.loop = (async () => {
      while (this.running) {
        let claimed = 0;
        this.hinted = false;
        try {
          claimed = await this.runOnce();
          await this.refreshGauges();
        } catch (error) {
          this.deps.logger.warn({ error: errorClass(error) }, 'outbox dispatch pass failed');
        }
        if (!this.running) break;
        if (claimed >= this.settings.batchSize || this.hinted) continue; // backlog or a new hint: go again at once
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.settings.pollIntervalMs);
          this.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.wake = undefined;
      }
    })();
  }

  /** Stops after the current batch; claims of unprocessed events simply expire. */
  async stop(): Promise<void> {
    this.running = false;
    this.wake?.();
    await this.loop;
    await this.unsubscribe?.();
  }
}
