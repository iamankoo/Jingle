/**
 * Transactional outbox against real PostgreSQL and Valkey (Phase 1 §D):
 * commit-and-publish, at-least-once delivery, per-aggregate order with several
 * dispatchers, dispatcher crash mid-batch, retries, dead events, exactly-once
 * PostgreSQL effects.
 */
import { pino } from 'pino';
import { z } from 'zod';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { EventPayloadSchemas } from '@jingle/contracts';
import { CHANNELS } from '../../src/infra/bus/event-bus.js';
import type { Queryable } from '../../src/infra/durable/durable-store.js';
import {
  OutboxDispatcher,
  type DispatcherSettings,
  type OutboxEvent,
  type OutboxHandler,
} from '../../src/infra/outbox/outbox-dispatcher.js';
import { wakeDispatchers, writeOutboxEvent } from '../../src/infra/outbox/outbox-writer.js';
import { appStore, bus, eventually, sleep, resetDatabase, valkey } from './helpers.js';

const schemas: EventPayloadSchemas = {
  'config.changed': z.strictObject({ seq: z.number().int() }),
};
const app = appStore(20);
const logger = pino({ level: 'silent' });

const settings = (instanceId: string, over: Partial<DispatcherSettings> = {}): DispatcherSettings => ({
  instanceId,
  batchSize: 20,
  leaseMs: 30_000,
  pollIntervalMs: 50,
  backoffBaseMs: 10,
  backoffCapMs: 50,
  maxAttempts: 3,
  ...over,
});

async function write(aggregateId: string, seq: number, tx: Queryable = app) {
  return writeOutboxEvent(
    tx,
    { aggregateType: 'config', aggregateId, eventType: 'config.changed', payload: { seq } },
    schemas,
  );
}

const statusOf = async (eventId: string) =>
  (
    await app.query<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM platform.outbox_events WHERE event_id = $1',
      [eventId],
    )
  ).rows[0];

function recorder(name = 'test.recorder') {
  const seen: { id: string; aggregate: string; seq: number }[] = [];
  const handler: OutboxHandler = {
    name,
    eventTypes: ['config.changed'],
    async handle(event: OutboxEvent) {
      seen.push({ id: event.eventId, aggregate: event.aggregateId, seq: event.payload.seq as number });
    },
  };
  return { seen, handler };
}

beforeEach(resetDatabase);
afterAll(() => app.close());

describe('outbox writer', () => {
  it('commits the event with the domain change, and rolls it back with it', async () => {
    await app.transaction(async (tx) => {
      await tx.query('UPDATE identity.aril_allocation_ceiling SET extended_at = now()');
      await write('committed', 1, tx);
    });
    await expect(
      app.transaction(async (tx) => {
        await write('rolled-back', 1, tx);
        throw new Error('domain change failed');
      }),
    ).rejects.toThrow();
    const rows = await app.query<{ aggregate_id: string; status: string }>(
      'SELECT aggregate_id, status FROM platform.outbox_events',
    );
    expect(rows.rows).toEqual([{ aggregate_id: 'committed', status: 'pending' }]);
  });
});

describe('dispatcher', () => {
  it('delivers a committed event and marks it dispatched; a wake-up hint triggers dispatch', async () => {
    const { seen, handler } = recorder();
    const store = valkey('outbox-wake');
    const eventBus = bus(store);
    const d = new OutboxDispatcher(settings('d1', { pollIntervalMs: 60_000 }), { store: app, bus: eventBus, logger }, [
      handler,
    ]);
    await d.start();
    const written = await write('agg-1', 1);
    await wakeDispatchers(eventBus);
    await eventually(
      async () => (await statusOf(written.eventId))?.status,
      (s) => s === 'dispatched',
    );
    expect(seen).toHaveLength(1);
    const consumed = await app.query('SELECT 1 FROM platform.consumed_events WHERE event_id = $1', [written.eventId]);
    expect(consumed.rowCount).toBe(1);
    await d.stop();
    await eventBus.close();
    await store.close();
  });

  it('a hint that arrives during a pass starts another pass instead of being dropped', async () => {
    const store = valkey('outbox-rewake');
    const eventBus = bus(store);
    let hints = 0;
    await eventBus.subscribe(CHANNELS.wakeOutbox, () => (hints += 1));
    const seen: string[] = [];
    let second: string | undefined;
    const handler: OutboxHandler = {
      name: 'test.rewake',
      eventTypes: ['config.changed'],
      async handle(event) {
        seen.push(event.aggregateId);
        if (second !== undefined) return;
        second = (await write('agg-late', 2)).eventId; // committed after this pass claimed its batch
        await wakeDispatchers(eventBus);
        await eventually(
          async () => hints,
          (n) => n === 1,
        );
      },
    };
    const d = new OutboxDispatcher(settings('d1', { pollIntervalMs: 60_000 }), { store: app, bus: eventBus, logger }, [
      handler,
    ]);
    await write('agg-first', 1);
    await d.start();
    await eventually(
      async () => seen.length,
      (n) => n === 2,
    ); // far sooner than the 60 s poll
    expect(seen).toEqual(['agg-first', 'agg-late']);
    await d.stop();
    await eventBus.close();
    await store.close();
  });

  it('duplicate, late and lost wake-up hints change nothing about what takes effect', async () => {
    const { seen, handler } = recorder();
    const store = valkey('outbox-hints');
    const eventBus = bus(store);
    const d = new OutboxDispatcher(settings('d1', { pollIntervalMs: 200 }), { store: app, bus: eventBus, logger }, [
      handler,
    ]);
    await d.start();
    const hinted = await write('agg-dup', 1);
    for (let i = 0; i < 20; i += 1) await wakeDispatchers(eventBus); // duplicates
    const lost = await write('agg-lost', 2); // no hint at all: polling finds it
    await eventually(
      async () => [(await statusOf(hinted.eventId))?.status, (await statusOf(lost.eventId))?.status],
      (s) => s.every((x) => x === 'dispatched'),
    );
    for (let i = 0; i < 5; i += 1) await wakeDispatchers(eventBus); // late: nothing left to do
    await sleep(500);
    expect(seen.map((s) => s.aggregate).sort()).toEqual(['agg-dup', 'agg-lost']);
    await d.stop();
    await eventBus.close();
    await store.close();
  });

  it('delivers every event at least once in per-aggregate order with three concurrent dispatchers', async () => {
    const seen: { aggregate: string; seq: number }[] = [];
    const handler: OutboxHandler = {
      name: 'test.order',
      eventTypes: ['config.changed'],
      async handle(event) {
        seen.push({ aggregate: event.aggregateId, seq: event.payload.seq as number });
      },
    };
    const aggregates = ['a', 'b', 'c', 'd', 'e'];
    for (let seq = 1; seq <= 20; seq += 1) for (const a of aggregates) await write(a, seq);
    const dispatchers = ['d1', 'd2', 'd3'].map(
      (id) => new OutboxDispatcher(settings(id, { batchSize: 7 }), { store: app, logger }, [handler]),
    );
    await Promise.all(dispatchers.map((d) => d.start()));
    await eventually(
      async () => (await app.query("SELECT 1 FROM platform.outbox_events WHERE status <> 'dispatched'")).rowCount,
      (n) => n === 0,
      30_000,
    );
    await Promise.all(dispatchers.map((d) => d.stop()));
    for (const a of aggregates) {
      const order = seen.filter((s) => s.aggregate === a).map((s) => s.seq);
      expect(order).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    }
  });

  it('redelivers without loss after a dispatcher crashes mid-batch (lease expiry)', async () => {
    for (let seq = 1; seq <= 5; seq += 1) await write('crash', seq);
    // Dispatcher A claims a batch and "crashes": it never processes the claims.
    const crashed = await app.query<{ event_id: string }>(
      `UPDATE platform.outbox_events SET claimed_by = 'crashed', claimed_until = now() + interval '300 milliseconds'
        WHERE status = 'pending' RETURNING event_id`,
    );
    expect(crashed.rowCount).toBe(5);
    const { seen, handler } = recorder();
    const b = new OutboxDispatcher(settings('b'), { store: app, logger }, [handler]);
    expect(await b.runOnce()).toBe(0); // live claims are respected
    await b.start();
    await eventually(
      async () => seen.length,
      (n) => n === 5,
    );
    await b.stop();
    expect(seen.map((s) => s.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it('retries a failing handler with backoff, then marks the event dead and blocks only its own aggregate', async () => {
    const attempts: string[] = [];
    const failing: OutboxHandler = {
      name: 'test.failing',
      eventTypes: ['config.changed'],
      async handle(event) {
        attempts.push(event.aggregateId);
        if (event.aggregateId === 'poison') throw new TypeError('handler bug');
      },
    };
    const poison = await write('poison', 1);
    const blocked = await write('poison', 2);
    const other = await write('healthy', 1);
    const d = new OutboxDispatcher(settings('d1'), { store: app, logger }, [failing]);
    await d.start();
    await eventually(
      async () => (await statusOf(poison.eventId))?.status,
      (s) => s === 'dead',
    );
    await eventually(
      async () => (await statusOf(other.eventId))?.status,
      (s) => s === 'dispatched',
    );
    await d.stop();
    expect(await statusOf(poison.eventId)).toEqual({ status: 'dead', attempts: 3 });
    expect(await statusOf(blocked.eventId)).toEqual({ status: 'pending', attempts: 0 });
    const lastError = await app.query<{ last_error: string }>(
      'SELECT last_error FROM platform.outbox_events WHERE event_id = $1',
      [poison.eventId],
    );
    expect(lastError.rows[0]?.last_error).toBe('TypeError'); // error class only
    expect(attempts.filter((a) => a === 'poison')).toHaveLength(3);
  });

  it('makes a PostgreSQL effect exactly-once even when two dispatchers race on the same event', async () => {
    const effect: OutboxHandler = {
      name: 'test.effect',
      eventTypes: ['config.changed'],
      async handle(_event, tx) {
        await tx.query('UPDATE identity.aril_allocation_ceiling SET row_version = row_version + 1');
      },
    };
    const before =
      (await app.query<{ v: number }>('SELECT row_version AS v FROM identity.aril_allocation_ceiling')).rows[0]?.v ?? 0;
    const written = await write('race', 1);
    // Both dispatchers process the same claimed event (simulating an expired lease).
    const claim = async (id: string) =>
      app.query(
        `UPDATE platform.outbox_events SET claimed_by = $1, claimed_until = now() + interval '1 minute' WHERE event_id = $2`,
        [id, written.eventId],
      );
    const a = new OutboxDispatcher(settings('a'), { store: app, logger }, [effect]);
    const b = new OutboxDispatcher(settings('b'), { store: app, logger }, [effect]);
    const event = {
      eventId: written.eventId,
      eventUuid: written.eventUuid,
      aggregateType: 'config',
      aggregateId: 'race',
      eventType: 'config.changed' as const,
      schemaVersion: 1,
      payload: { seq: 1 },
      occurredAt: new Date(),
      attempts: 0,
    };
    await claim('a');
    const processA = (a as unknown as { processEvent(e: OutboxEvent): Promise<void> }).processEvent.bind(a);
    const processB = (b as unknown as { processEvent(e: OutboxEvent): Promise<void> }).processEvent.bind(b);
    await Promise.all([processA(event), processB(event)]);
    const after =
      (await app.query<{ v: number }>('SELECT row_version AS v FROM identity.aril_allocation_ceiling')).rows[0]?.v ?? 0;
    expect(after - before).toBe(1);
  });

  it('publishes nothing durable on the bus: wake-up is a hint only', async () => {
    const store = valkey('outbox-hint');
    const eventBus = bus(store);
    const received: string[] = [];
    const unsubscribe = await eventBus.subscribe(CHANNELS.wakeOutbox, (m) => received.push(m));
    await wakeDispatchers(eventBus);
    await eventually(
      async () => received.length,
      (n) => n === 1,
    );
    expect(received).toEqual(['1']);
    await unsubscribe();
    await eventBus.close();
    await store.close();
  });
});

describe('retention', () => {
  it('deletes only delivered events older than the period, with their consumer records', async () => {
    const { handler } = recorder();
    const d = new OutboxDispatcher(settings('d1'), { store: app, logger }, [handler]);
    const old = [await write('a', 1), await write('b', 2), await write('c', 3)];
    const recent = await write('d', 4);
    await d.runOnce();
    await app.query(
      "UPDATE platform.outbox_events SET dispatched_at = now() - interval '2 hours' WHERE event_id = ANY($1::bigint[])",
      [old.map((e) => e.eventId)],
    );
    const pending = await write('e', 5);
    const dead = await write('f', 6);
    await app.query("UPDATE platform.outbox_events SET status = 'dead' WHERE event_id = $1", [dead.eventId]);
    await app.query("UPDATE platform.outbox_events SET occurred_at = now() - interval '30 days'");

    // A batch smaller than the backlog: everything due still goes.
    expect(await d.purgeDispatched(3_600, 2)).toBe(3);
    for (const e of old) expect(await statusOf(e.eventId)).toBeUndefined();
    expect((await statusOf(recent.eventId))?.status).toBe('dispatched');
    expect((await statusOf(pending.eventId))?.status).toBe('pending');
    expect((await statusOf(dead.eventId))?.status).toBe('dead');
    const consumed = await app.query<{ n: number }>('SELECT count(*)::int AS n FROM platform.consumed_events');
    expect(consumed.rows[0]?.n).toBe(1);
    expect(await d.purgeDispatched(3_600)).toBe(0);
  });

  it('keeps an event until the period has passed, and two workers delete each due event once', async () => {
    const { handler } = recorder();
    const d = new OutboxDispatcher(settings('d1'), { store: app, logger }, [handler]);
    const other = new OutboxDispatcher(settings('d2'), { store: app, logger }, [handler]);
    const inside = await write('a', 1);
    const due = [];
    for (let i = 0; i < 20; i++) due.push(await write(`b${i}`, i));
    await d.runOnce();
    await d.runOnce();
    const age = 'UPDATE platform.outbox_events SET dispatched_at = now() - make_interval(secs => $2)';
    await app.query(`${age} WHERE event_id = $1`, [inside.eventId, 3_540]);
    for (const e of due) await app.query(`${age} WHERE event_id = $1`, [e.eventId, 3_660]);

    const [first, second] = await Promise.all([d.purgeDispatched(3_600, 3), other.purgeDispatched(3_600, 3)]);
    // A worker may stop early on rows the other holds; the next sweep takes the rest.
    expect(first + second + (await d.purgeDispatched(3_600))).toBe(20);
    expect((await statusOf(inside.eventId))?.status).toBe('dispatched');
  });

  it('deletes dead events a period after they died, in bounded runs, and lets their aggregate move on', async () => {
    const { handler, seen } = recorder();
    const d = new OutboxDispatcher(settings('d1'), { store: app, logger }, [handler]);
    const bury = (ids: string[], secondsAgo: number) =>
      app.query(
        `UPDATE platform.outbox_events SET status = 'dead', dead_at = now() - make_interval(secs => $2)
          WHERE event_id = ANY($1::bigint[])`,
        [ids, secondsAgo],
      );
    const expired = [await write('a', 1), await write('b', 2), await write('c', 3)];
    const fresh = await write('d', 4);
    await bury(
      expired.map((e) => e.eventId),
      3_660,
    );
    await bury([fresh.eventId], 3_540);
    const blocked = await write('a', 5); // behind the dead event of the same aggregate
    await app.query("UPDATE platform.outbox_events SET occurred_at = now() - interval '30 days'");
    expect(await d.runOnce()).toBe(0);

    // One run takes at most batch size × batches.
    const first = await d.purgeDead(3_600, 2, 1);
    expect(Object.values(first).reduce((x, y) => x + y, 0)).toBe(2);
    expect(Object.values(await d.purgeDead(3_600))).toEqual([1]);
    for (const e of expired) expect(await statusOf(e.eventId)).toBeUndefined();
    expect((await statusOf(fresh.eventId))?.status).toBe('dead');
    expect((await statusOf(blocked.eventId))?.status).toBe('pending'); // never deleted, however old
    expect(await d.purgeDead(3_600)).toEqual({});

    await d.runOnce();
    expect((await statusOf(blocked.eventId))?.status).toBe('dispatched');
    expect(seen).toHaveLength(1);
  });

  it('records when an event died, and reports only event types when it is deleted', async () => {
    const failing: OutboxHandler = {
      name: 'test.always_fails',
      eventTypes: ['config.changed'],
      handle: () => Promise.reject(new Error('person@example.com could not be processed')),
    };
    const d = new OutboxDispatcher({ ...settings('d1'), maxAttempts: 1 }, { store: app, logger }, [failing]);
    const event = await write('a', 1);
    await d.runOnce();
    const row = await app.query<{ recent: boolean }>(
      `SELECT dead_at > now() - interval '1 minute' AS recent FROM platform.outbox_events WHERE event_id = $1`,
      [event.eventId],
    );
    expect(row.rows[0]?.recent).toBe(true);
    await app.query("UPDATE platform.outbox_events SET dead_at = now() - interval '8 days'");
    expect(await d.purgeDead(604_800)).toEqual({ 'config.changed': 1 });
  });
});
