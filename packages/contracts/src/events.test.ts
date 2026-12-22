import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_TYPES,
  DURABLE_EVENT_TYPES,
  EVENT_PAYLOAD_SCHEMAS,
  findForbiddenFields,
  isForbiddenPayloadField,
} from './events.js';

const migration = readFileSync(
  new URL('../../../apps/server/migrations/0002_platform_outbox.sql', import.meta.url),
  'utf8',
);
const phase4Migration = readFileSync(
  new URL('../../../apps/server/migrations/0010_outbox_phase4_events.sql', import.meta.url),
  'utf8',
);

function checkList(constraint: string): string[] {
  const start = migration.indexOf(`CONSTRAINT ${constraint} CHECK`);
  const body = migration.slice(start, migration.indexOf(')),', start) + 2);
  return [...body.matchAll(/'([a-z_.]+)'/g)].map((m) => m[1] as string);
}

describe('durable event catalogue', () => {
  it('has the seventeen types of ck_outbox_events_type (0002, replaced by 0010), in the same order', () => {
    expect(DURABLE_EVENT_TYPES).toHaveLength(17);
    // The original fifteen are a prefix of the list; migration 0010 restates the whole constraint.
    expect(checkList('ck_outbox_events_type')).toEqual(DURABLE_EVENT_TYPES.slice(0, 15));
    const start = phase4Migration.indexOf('ADD CONSTRAINT ck_outbox_events_type CHECK');
    const body = phase4Migration.slice(start, phase4Migration.indexOf('));', start));
    expect([...body.matchAll(/'([a-z_.]+)'/g)].map((m) => m[1])).toEqual([...DURABLE_EVENT_TYPES]);
  });

  it('matches ck_outbox_events_aggregate_type', () => {
    const start = migration.indexOf('CONSTRAINT ck_outbox_events_aggregate_type CHECK');
    const line = migration.slice(start, migration.indexOf('\n', start));
    expect([...line.matchAll(/'([a-z]+)'/g)].map((m) => m[1])).toEqual([...AGGREGATE_TYPES]);
  });

  it('contains no transient matching, call, chat or signalling event (DBD-59)', () => {
    for (const type of DURABLE_EVENT_TYPES) {
      expect(type).not.toMatch(/^(match|call|chat|signal|presence)\./);
    }
  });

  it('defines payload schemas only for the events a finished phase publishes (Phases 3, 4 and 8)', () => {
    expect(Object.keys(EVENT_PAYLOAD_SCHEMAS).sort()).toEqual([
      'account.deletion_requested',
      'account.purged',
      'account.restored',
      'block.created',
      'block.removed',
      'config.changed',
      'identity.created',
      'identity.promoted',
      'moderation.decided',
      'profile.updated',
      'report.created',
      'sanction.applied',
      'sanction.lifted',
      'saved.created',
      'saved.removed',
      'session.revoked',
      'visibility.changed',
    ]);
  });

  it('refuses any extra payload field and any ARIL-shaped id', () => {
    const block = EVENT_PAYLOAD_SCHEMAS['block.created'] as NonNullable<
      (typeof EVENT_PAYLOAD_SCHEMAS)['block.created']
    >;
    expect(block.safeParse({ user_id: '5', blocked_user_id: '9' }).success).toBe(true);
    expect(block.safeParse({ user_id: '5', blocked_user_id: '9', extra: 1 }).success).toBe(false);
    expect(block.safeParse({ user_id: 'ARIL00000005', blocked_user_id: '9' }).success).toBe(false);
  });
});

describe('forbidden payload fields', () => {
  it.each(['match_id', 'matchId', 'MATCH-ID', 'sdp', 'iceCandidate', 'password_hash', 'email', 'token', 'staffNote'])(
    'rejects %s',
    (name) => expect(isForbiddenPayloadField(name)).toBe(true),
  );

  it.each(['user_id', 'blocker_user_id', 'row_version', 'reason_code', 'status'])('allows %s', (name) =>
    expect(isForbiddenPayloadField(name)).toBe(false),
  );

  it('finds forbidden fields at any depth and in arrays', () => {
    expect(findForbiddenFields({ a: { b: [{ sdp: 'x' }] }, matchId: 1, ok: 2 })).toEqual(['a.b[0].sdp', 'matchId']);
  });
});
