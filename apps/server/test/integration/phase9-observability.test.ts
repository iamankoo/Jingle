/**
 * Phase 9.9 against real PostgreSQL: a dead outbox event and the events it holds back become VISIBLE as gauges
 * (finding F-5 of Phase 9.6: a dead event blocks its aggregate and nothing unblocks it automatically). Nothing is skipped or
 * deleted by this test or by the instrumentation: it only reads.
 */
import { pino } from 'pino';
import { z } from 'zod';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { EventPayloadSchemas } from '@jingle/contracts';
import { OutboxDispatcher } from '../../src/infra/outbox/outbox-dispatcher.js';
import { writeOutboxEvent } from '../../src/infra/outbox/outbox-writer.js';
import { createMetrics } from '../../src/observability/metrics.js';
import { appStore, resetDatabase } from './helpers.js';

const schemas: EventPayloadSchemas = { 'config.changed': z.strictObject({ seq: z.number().int() }) };
const app = appStore(10);
beforeEach(resetDatabase);
afterAll(() => app.close());

const write = (aggregateId: string, seq: number) =>
  writeOutboxEvent(
    app,
    { aggregateType: 'config', aggregateId, eventType: 'config.changed', payload: { seq } },
    schemas,
  );

describe('outbox visibility', () => {
  it('shows pending, oldest age, dead events, and the events and aggregates a dead event blocks', async () => {
    const metrics = createMetrics('workers');
    const d = new OutboxDispatcher(
      {
        instanceId: 'obs',
        batchSize: 10,
        leaseMs: 30_000,
        pollIntervalMs: 60_000,
        backoffBaseMs: 10,
        backoffCapMs: 50,
        maxAttempts: 3,
      },
      { store: app, logger: pino({ level: 'silent' }), metrics },
      [],
    );
    const dead = await write('agg-a', 1);
    await write('agg-a', 2); // held back by the dead event
    await write('agg-a', 3); // held back
    await write('agg-b', 1); // a different aggregate: not blocked
    await app.query("UPDATE platform.outbox_events SET status = 'dead' WHERE event_id = $1", [dead.eventId]);
    await d.refreshGauges();
    const text = await metrics.registry.metrics();
    const value = (name: string) => Number(new RegExp(`^${name}(?:\\{[^}]*\\})? (\\S+)$`, 'm').exec(text)?.[1]);
    expect(value('jingle_outbox_dead')).toBe(1);
    expect(value('jingle_outbox_blocked_events')).toBe(2);
    expect(value('jingle_outbox_blocked_aggregates')).toBe(1);
    expect(value('jingle_outbox_pending')).toBe(3);
    expect(value('jingle_outbox_oldest_pending_seconds')).toBeGreaterThanOrEqual(0);
    // reading changed nothing
    const rows = await app.query<{ status: string }>('SELECT status FROM platform.outbox_events ORDER BY event_id');
    expect(rows.rows.map((r) => r.status)).toEqual(['dead', 'pending', 'pending', 'pending']);
    // and no label carries an aggregate id
    expect(text).not.toMatch(/agg-a|agg-b/);
  });
});
