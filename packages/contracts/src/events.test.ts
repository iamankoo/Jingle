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

function checkList(constraint: string): string[] {
  const start = migration.indexOf(`CONSTRAINT ${constraint} CHECK`);
  const body = migration.slice(start, migration.indexOf(')),', start) + 2);
  return [...body.matchAll(/'([a-z_.]+)'/g)].map((m) => m[1] as string);
}

describe('durable event catalogue', () => {
  it('has exactly the fifteen types of ck_outbox_events_type, in the same order', () => {
    expect(DURABLE_EVENT_TYPES).toHaveLength(15);
    expect(checkList('ck_outbox_events_type')).toEqual([...DURABLE_EVENT_TYPES]);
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

  it('defines payload schemas only for the events a finished phase publishes (Phase 3: identity.*, session.revoked)', () => {
    expect(Object.keys(EVENT_PAYLOAD_SCHEMAS).sort()).toEqual([
      'identity.created',
      'identity.promoted',
      'session.revoked',
    ]);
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
