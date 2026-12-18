-- 0010: two profile events join the durable catalogue (Phases.md task 4.1: `profile.updated`,
-- `visibility.changed`). The constraint of 0002 is replaced, not edited, so history is kept.
-- The list must stay identical to DURABLE_EVENT_TYPES in packages/contracts (a unit test compares them).

ALTER TABLE platform.outbox_events DROP CONSTRAINT ck_outbox_events_type;
ALTER TABLE platform.outbox_events ADD CONSTRAINT ck_outbox_events_type CHECK (event_type IN (
    'identity.created', 'identity.promoted', 'session.revoked',
    'saved.created', 'saved.removed', 'block.created', 'block.removed',
    'report.created', 'moderation.decided', 'sanction.applied', 'sanction.lifted',
    'account.deletion_requested', 'account.restored', 'account.purged',
    'config.changed',
    'profile.updated', 'visibility.changed'));
