-- 0002: transactional outbox (AD-16; postgresql-schema.md §8, DBD-40, DBD-59, DBD-60).

CREATE TABLE platform.outbox_events (
  event_id        bigint      GENERATED ALWAYS AS IDENTITY,
  event_uuid      uuid        NOT NULL DEFAULT gen_random_uuid(),
  aggregate_type  text        NOT NULL,
  aggregate_id    text        NOT NULL,
  event_type      text        NOT NULL,
  schema_version  smallint    NOT NULL DEFAULT 1,
  payload         jsonb       NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  status          text        NOT NULL DEFAULT 'pending',
  attempts        integer     NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claimed_by      text        NULL,
  claimed_until   timestamptz NULL,
  last_error      text        NULL,
  dispatched_at   timestamptz NULL,
  CONSTRAINT pk_outbox_events PRIMARY KEY (event_id),
  CONSTRAINT uq_outbox_events_uuid UNIQUE (event_uuid),
  CONSTRAINT ck_outbox_events_aggregate_type CHECK (aggregate_type IN ('user', 'report', 'sanction', 'config')),
  CONSTRAINT ck_outbox_events_type CHECK (event_type IN (
    'identity.created', 'identity.promoted', 'session.revoked',
    'saved.created', 'saved.removed', 'block.created', 'block.removed',
    'report.created', 'moderation.decided', 'sanction.applied', 'sanction.lifted',
    'account.deletion_requested', 'account.restored', 'account.purged',
    'config.changed')),
  CONSTRAINT ck_outbox_events_status CHECK (status IN ('pending', 'dispatched', 'dead')),
  CONSTRAINT ck_outbox_events_dispatched CHECK ((status = 'dispatched') = (dispatched_at IS NOT NULL)),
  CONSTRAINT ck_outbox_events_claim CHECK ((claimed_by IS NULL) = (claimed_until IS NULL)),
  CONSTRAINT ck_outbox_events_payload_object CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT ck_outbox_events_attempts CHECK (attempts >= 0)
);

CREATE INDEX ix_outbox_events_claimable
  ON platform.outbox_events (next_attempt_at, event_id) WHERE status = 'pending';
CREATE INDEX ix_outbox_events_aggregate_open
  ON platform.outbox_events (aggregate_type, aggregate_id, event_id) WHERE status <> 'dispatched';
CREATE INDEX ix_outbox_events_dispatched_at
  ON platform.outbox_events (dispatched_at) WHERE status = 'dispatched';

CREATE TABLE platform.consumed_events (
  consumer_name text        NOT NULL,
  event_id      bigint      NOT NULL,
  processed_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_consumed_events PRIMARY KEY (consumer_name, event_id),
  CONSTRAINT fk_consumed_events_event FOREIGN KEY (event_id)
    REFERENCES platform.outbox_events (event_id) ON DELETE CASCADE
);

-- The application role writes events, dispatches them and deletes dispatched ones (retention).
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.outbox_events, platform.consumed_events TO jingle_application;
GRANT SELECT ON platform.outbox_events, platform.consumed_events TO jingle_readonly;
