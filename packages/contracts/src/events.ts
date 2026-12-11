/**
 * Durable domain event catalogue (postgresql-schema.md §8.1, DBD-59).
 *
 * Only these fifteen event types may be written to the transactional outbox.
 * The list must stay identical to the database constraint ck_outbox_events_type
 * (a unit test compares them).
 *
 * The payload field allow-list of each type is NOT defined in Phase 1: no G3 or
 * system-design document fixes the fields, and guessing them is not allowed.
 * Each type's schema is added by the phase that implements its owning module.
 * Until then the outbox writer refuses the type.
 */
import type { z } from 'zod';

export const DURABLE_EVENT_TYPES = [
  'identity.created',
  'identity.promoted',
  'session.revoked',
  'saved.created',
  'saved.removed',
  'block.created',
  'block.removed',
  'report.created',
  'moderation.decided',
  'sanction.applied',
  'sanction.lifted',
  'account.deletion_requested',
  'account.restored',
  'account.purged',
  'config.changed',
] as const;

export type DurableEventType = (typeof DURABLE_EVENT_TYPES)[number];

export const AGGREGATE_TYPES = ['user', 'report', 'sanction', 'config'] as const;
export type AggregateType = (typeof AGGREGATE_TYPES)[number];

/**
 * Field names that must never appear in any outbox payload, at any depth
 * (DBD-59 "Never allowed"). Compared case-insensitively after removing
 * underscores and hyphens, so `matchId`, `match_id` and `MATCH-ID` all match.
 */
export const FORBIDDEN_PAYLOAD_FIELDS = [
  'match_id',
  'search_id',
  'match_state',
  'matched_at',
  'call_id',
  'call_end_reason',
  'end_reason',
  'participant',
  'participants',
  'recent_entry',
  'chat',
  'message',
  'text',
  'sdp',
  'ice',
  'ice_candidate',
  'candidate',
  'turn_credential',
  'turn_username',
  'turn_password',
  'token',
  'token_hash',
  'session_token',
  'password',
  'password_hash',
  'email',
  'description',
  'staff_note',
  'notes',
] as const;

const normalize = (name: string): string => name.toLowerCase().replace(/[_-]/g, '');
const FORBIDDEN_NORMALIZED = new Set(FORBIDDEN_PAYLOAD_FIELDS.map(normalize));

export const isForbiddenPayloadField = (name: string): boolean => FORBIDDEN_NORMALIZED.has(normalize(name));

/** Returns the dotted paths of every forbidden field found in a value. */
export function findForbiddenFields(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => findForbiddenFields(item, `${path}[${i}]`));
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, inner]) => {
      const here = path ? `${path}.${key}` : key;
      return [...(isForbiddenPayloadField(key) ? [here] : []), ...findForbiddenFields(inner, here)];
    });
  }
  return [];
}

/** A strict object schema per event type; `undefined` means "not yet defined". */
export type EventPayloadSchemas = Partial<Record<DurableEventType, z.ZodType<Record<string, unknown>>>>;

/**
 * Production payload schemas. Empty in Phase 1 by design (see the header).
 * Phases 3, 4, 8 add the schemas for the events their modules publish.
 */
export const EVENT_PAYLOAD_SCHEMAS: EventPayloadSchemas = {};
