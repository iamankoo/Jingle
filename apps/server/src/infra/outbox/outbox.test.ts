import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { EVENT_PAYLOAD_SCHEMAS, findForbiddenFields, type EventPayloadSchemas } from '@jingle/contracts';
import type { Queryable } from '../durable/durable-store.js';
import { computeBackoffMs, errorClass } from './outbox-dispatcher.js';
import { OutboxContractError, validateOutboxEvent, writeOutboxEvent, type NewOutboxEvent } from './outbox-writer.js';

/** Test-only allow-list; production schemas are added by later phases. */
const testSchemas: EventPayloadSchemas = {
  'config.changed': z.strictObject({ config_version: z.number().int(), row_version: z.number().int() }),
};

const valid: NewOutboxEvent = {
  aggregateType: 'config',
  aggregateId: 'matchmaking',
  eventType: 'config.changed',
  payload: { config_version: 3, row_version: 1 },
};

function fakeTx() {
  const calls: { text: string; values?: readonly unknown[] }[] = [];
  const tx: Queryable = {
    query: (async (text: string, values?: readonly unknown[]) => {
      calls.push({ text, ...(values ? { values } : {}) });
      return { rows: [{ event_id: '7', event_uuid: '00000000-0000-4000-8000-000000000007' }], rowCount: 1 };
    }) as Queryable['query'],
  };
  return { tx, calls };
}

describe('outbox writer', () => {
  it('inserts a valid event in the caller transaction', async () => {
    const { tx, calls } = fakeTx();
    const written = await writeOutboxEvent(tx, valid, testSchemas);
    expect(written).toEqual({ eventId: '7', eventUuid: '00000000-0000-4000-8000-000000000007' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.text).toMatch(/INSERT INTO platform\.outbox_events/);
    expect(calls[0]?.values).toEqual(['config', 'matchmaking', 'config.changed', 1, JSON.stringify(valid.payload)]);
  });

  it('refuses event types that are not durable domain events', () => {
    expect(() => validateOutboxEvent({ ...valid, eventType: 'match.found' as never }, testSchemas)).toThrow(
      /not a durable domain event/,
    );
  });

  it('refuses unknown aggregate types and malformed aggregate ids', () => {
    expect(() => validateOutboxEvent({ ...valid, aggregateType: 'match' as never }, testSchemas)).toThrow(
      OutboxContractError,
    );
    expect(() => validateOutboxEvent({ ...valid, aggregateId: 'a b' }, testSchemas)).toThrow(/aggregate id/);
  });

  it('refuses a type whose payload schema is not defined yet (no guessing)', () => {
    expect(() =>
      validateOutboxEvent(
        { ...valid, eventType: 'block.created', aggregateType: 'user', aggregateId: '1' },
        testSchemas,
      ),
    ).toThrow(/no payload schema is defined yet/);
  });

  it('refuses forbidden fields before the schema runs, naming paths only', () => {
    const run = () =>
      validateOutboxEvent(
        { ...valid, payload: { config_version: 1, row_version: 1, match_id: 'secret-match' } },
        testSchemas,
      );
    expect(run).toThrow(/forbidden fields: match_id/);
    expect(run).not.toThrow(/secret-match/);
  });

  it('refuses fields outside the allow-list', () => {
    expect(() => validateOutboxEvent({ ...valid, payload: { ...valid.payload, extra: 1 } }, testSchemas)).toThrow(
      /allow-list/,
    );
  });

  it('every production payload schema is strict and allows no forbidden field', () => {
    for (const [type, schema] of Object.entries(EVENT_PAYLOAD_SCHEMAS)) {
      const shape = (schema as unknown as { shape?: Record<string, unknown> }).shape ?? {};
      expect(findForbiddenFields(Object.fromEntries(Object.keys(shape).map((k) => [k, 1]))), type).toEqual([]);
      expect(
        schema.safeParse({ ...Object.fromEntries(Object.keys(shape).map((k) => [k, 1])), __unknown: 1 }).success,
        type,
      ).toBe(false);
    }
  });
});

describe('dispatcher helpers', () => {
  it('backs off exponentially from the base to the cap', () => {
    const noJitter = () => 0;
    expect(computeBackoffMs(0, 1000, 300_000, noJitter)).toBe(1000);
    expect(computeBackoffMs(3, 1000, 300_000, noJitter)).toBe(8000);
    expect(computeBackoffMs(20, 1000, 300_000, noJitter)).toBe(300_000);
  });

  it('applies at most 20 % jitter', () => {
    expect(computeBackoffMs(0, 1000, 300_000, () => 1)).toBe(800);
    expect(computeBackoffMs(0, 1000, 300_000, () => 0.5)).toBe(900);
  });

  it('records the error class only', () => {
    expect(errorClass(new TypeError('person@example.com'))).toBe('TypeError');
    expect(errorClass('x')).toBe('string');
    expect(errorClass(Object.assign(new Error(), { name: 'bad name with spaces' }))).toBe('Error');
  });
});
