-- 0013: dead outbox events are kept as long as delivered ones (owner decision 2026-12-20; OD-20), counted from the day
-- they died. Events already dead are counted from now, so none is deleted early.

ALTER TABLE platform.outbox_events ADD COLUMN dead_at timestamptz NULL;

UPDATE platform.outbox_events SET dead_at = now() WHERE status = 'dead';

CREATE INDEX ix_outbox_events_dead_at
  ON platform.outbox_events (dead_at) WHERE status = 'dead';
