/**
 * Outbox writer (task 1.5; AD-16; postgresql-schema.md §8.1, DBD-59).
 *
 * Writes a durable domain event in the SAME transaction as the change it
 * describes: the caller passes its open transaction. After the caller's commit,
 * it may call `wakeDispatchers` (a hint only; dispatchers also poll).
 */
import {
  AGGREGATE_TYPES,
  DURABLE_EVENT_TYPES,
  EVENT_PAYLOAD_SCHEMAS,
  findForbiddenFields,
  type AggregateType,
  type DurableEventType,
  type EventPayloadSchemas,
} from '@jingle/contracts';
import { CHANNELS, type EventBus } from '../bus/event-bus.js';
import type { Queryable } from '../durable/durable-store.js';

export class OutboxContractError extends Error {
  override readonly name = 'OutboxContractError';
}

export interface NewOutboxEvent {
  readonly aggregateType: AggregateType;
  readonly aggregateId: string;
  readonly eventType: DurableEventType;
  readonly payload: Record<string, unknown>;
  readonly schemaVersion?: number;
}

export interface WrittenOutboxEvent {
  readonly eventId: string;
  readonly eventUuid: string;
}

const AGGREGATE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Validates an event against the catalogue and its payload allow-list. Throws OutboxContractError. */
export function validateOutboxEvent(event: NewOutboxEvent, schemas: EventPayloadSchemas): Record<string, unknown> {
  if (!(DURABLE_EVENT_TYPES as readonly string[]).includes(event.eventType)) {
    throw new OutboxContractError(`event type "${event.eventType}" is not a durable domain event (DBD-59)`);
  }
  if (!(AGGREGATE_TYPES as readonly string[]).includes(event.aggregateType)) {
    throw new OutboxContractError(`aggregate type "${event.aggregateType}" is not allowed`);
  }
  if (!AGGREGATE_ID_RE.test(event.aggregateId)) {
    throw new OutboxContractError('aggregate id must be 1-64 characters of [A-Za-z0-9_-]');
  }
  const forbidden = findForbiddenFields(event.payload);
  if (forbidden.length > 0) {
    // Field paths only; never the values.
    throw new OutboxContractError(`payload contains forbidden fields: ${forbidden.join(', ')}`);
  }
  const schema = schemas[event.eventType];
  if (!schema) {
    throw new OutboxContractError(
      `no payload schema is defined yet for "${event.eventType}"; it is added by the phase that implements its module`,
    );
  }
  const parsed = schema.safeParse(event.payload);
  if (!parsed.success) {
    throw new OutboxContractError(
      `payload does not match the "${event.eventType}" allow-list: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'} ${i.code}`).join('; ')}`,
    );
  }
  return parsed.data;
}

export async function writeOutboxEvent(
  tx: Queryable,
  event: NewOutboxEvent,
  schemas: EventPayloadSchemas = EVENT_PAYLOAD_SCHEMAS,
): Promise<WrittenOutboxEvent> {
  const payload = validateOutboxEvent(event, schemas);
  const result = await tx.query<{ event_id: string; event_uuid: string }>(
    `INSERT INTO platform.outbox_events (aggregate_type, aggregate_id, event_type, schema_version, payload)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING event_id::text AS event_id, event_uuid::text AS event_uuid`,
    [event.aggregateType, event.aggregateId, event.eventType, event.schemaVersion ?? 1, JSON.stringify(payload)],
  );
  const row = result.rows[0];
  if (!row) throw new OutboxContractError('outbox insert returned no row');
  return { eventId: row.event_id, eventUuid: row.event_uuid };
}

/** Post-commit wake-up hint. A failure is ignored: dispatchers poll anyway. */
export async function wakeDispatchers(bus: EventBus): Promise<void> {
  await bus.publish(CHANNELS.wakeOutbox, '1').catch(() => undefined);
}
