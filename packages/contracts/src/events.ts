/**
 * Durable domain event catalogue (postgresql-schema.md §8.1, DBD-59).
 *
 * Only these seventeen event types may be written to the transactional outbox.
 * The list must stay identical to the database constraint ck_outbox_events_type
 * (migrations 0002 and 0010; a unit test compares them).
 *
 * The payload field allow-list of each type is defined by the phase that implements
 * its owning module (no G3 or system-design document fixes the fields, so a phase adds
 * them with its module). Until then the outbox writer refuses the type. Phase 3 defines
 * the identity events; Phase 4 the profile, social, sanction and account events.
 */
import { z } from 'zod';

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
  'profile.updated',
  'visibility.changed',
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

/** The counter value of the identity, as a decimal string. Never the ARIL ID text; never a client-visible value. */
const userIdSchema = z.string().regex(/^[1-9][0-9]{0,17}$/);

/**
 * Production payload schemas. Phase 3 (Identity & Access) defines the identity events;
 * Phases 4 and 8 add the schemas for the events their modules publish.
 * Internal Event Bus only: the bus is never exposed to clients (identity-and-aril-id.md §7).
 */
export const EVENT_PAYLOAD_SCHEMAS: EventPayloadSchemas = {
  // A new identity: a guest, or a registered account created without a guest.
  'identity.created': z.strictObject({ user_id: userIdSchema, identity_kind: z.enum(['guest', 'registered']) }),
  // A guest became registered and kept the same identity (DBD-55).
  'identity.promoted': z.strictObject({ user_id: userIdSchema }),
  // A guest or registered session ended. `session_id` is the internal row id (never the token).
  'session.revoked': z.strictObject({
    user_id: userIdSchema,
    session_kind: z.enum(['guest', 'registered']),
    session_id: z.uuid(),
    reason: z.enum(['logout', 'expired', 'replaced_by_login', 'rotated', 'sanction', 'deletion_requested', 'admin']),
  }),

  // ---- Phase 4. Every id is the internal counter value as a decimal string (never an ARIL ID, never sent to a client).
  'profile.updated': z.strictObject({
    user_id: userIdSchema,
    fields: z
      .array(z.enum(['enhancement', 'matchmaking', 'keywords', 'notifications']))
      .min(1)
      .max(4),
  }),
  'visibility.changed': z.strictObject({ user_id: userIdSchema, visibility_mode: z.enum(['online', 'invisible']) }),
  'saved.created': z.strictObject({ user_id: userIdSchema, saved_user_id: userIdSchema }),
  'saved.removed': z.strictObject({ user_id: userIdSchema, saved_user_id: userIdSchema }),
  'block.created': z.strictObject({ user_id: userIdSchema, blocked_user_id: userIdSchema }),
  'block.removed': z.strictObject({ user_id: userIdSchema, blocked_user_id: userIdSchema }),
  'sanction.applied': z.strictObject({
    sanction_id: userIdSchema,
    user_id: userIdSchema,
    sanction_type: z.enum(['warning', 'matchmaking_restriction', 'temporary_suspension', 'permanent_ban']),
  }),
  'sanction.lifted': z.strictObject({
    sanction_id: userIdSchema,
    user_id: userIdSchema,
    sanction_type: z.enum(['warning', 'matchmaking_restriction', 'temporary_suspension', 'permanent_ban']),
  }),
  'account.deletion_requested': z.strictObject({ user_id: userIdSchema, purge_after: z.iso.datetime() }),
  'account.restored': z.strictObject({ user_id: userIdSchema }),
  'account.purged': z.strictObject({ user_id: userIdSchema }),

  // ---- Phase 8. Never the report's description or a staff note (DBD-59).
  'report.created': z.strictObject({
    report_id: userIdSchema,
    reported_user_id: userIdSchema,
    priority: z.number().int().min(1).max(9),
  }),
  'moderation.decided': z.strictObject({
    report_id: userIdSchema,
    reported_user_id: userIdSchema,
    outcome: z.enum(['no_action', 'sanction_applied', 'escalated', 'dismissed']),
  }),
  'config.changed': z.strictObject({
    config_key: z.string().regex(/^[a-z_]{1,32}$/),
    row_version: z.number().int().min(1),
  }),
};
