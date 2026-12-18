-- 0011 (Phase 6): the live matchmaking and call state (schema `matching`) and connection requests
-- (schema `social`). Designs: postgresql-schema.md sections 4.3, 4.4 and 5; database-design.md sections 7 and 8.
--
-- The `matching` tables hold ONLY live, transient state. A row exists while its search or match is
-- live and is deleted when it ends: there is no call history and nothing here describes content
-- (no chat, signaling or media). PostgreSQL decides every reservation (the unique index on
-- match_reservations.user_id); Valkey only supplies candidates.

-- ------------------------------------------------------------------------------------ matching

CREATE TABLE matching.match_searches (
  search_id            uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id              bigint      NOT NULL,
  row_version          integer     NOT NULL DEFAULT 1,
  relaxation_stage     text        NOT NULL DEFAULT 'preferred',
  preferences          jsonb       NOT NULL,
  enqueued_at          timestamptz NOT NULL DEFAULT now(),
  stage_changed_at     timestamptz NOT NULL DEFAULT now(),
  liveness_deadline_at timestamptz NOT NULL,
  CONSTRAINT pk_match_searches PRIMARY KEY (search_id),
  CONSTRAINT uq_match_searches_user UNIQUE (user_id),
  CONSTRAINT fk_match_searches_user FOREIGN KEY (user_id) REFERENCES identity.users (user_id),
  CONSTRAINT ck_match_searches_stage CHECK (relaxation_stage IN ('preferred', 'relaxed')),
  CONSTRAINT ck_match_searches_preferences_object CHECK (jsonb_typeof(preferences) = 'object')
);
CREATE INDEX ix_match_searches_enqueued ON matching.match_searches (enqueued_at);
CREATE INDEX ix_match_searches_liveness ON matching.match_searches (liveness_deadline_at);

CREATE TABLE matching.matches (
  match_id             uuid        NOT NULL DEFAULT gen_random_uuid(),
  origin               text        NOT NULL,
  low_user_id          bigint      NOT NULL,
  high_user_id         bigint      NOT NULL,
  state                text        NOT NULL DEFAULT 'connecting',
  created_at           timestamptz NOT NULL DEFAULT now(),
  connect_deadline_at  timestamptz NOT NULL,
  activated_at         timestamptz,
  liveness_deadline_at timestamptz NOT NULL,
  row_version          integer     NOT NULL DEFAULT 1,
  CONSTRAINT pk_matches PRIMARY KEY (match_id),
  CONSTRAINT ck_matches_origin CHECK (origin IN ('matchmaking', 'connection_request')),
  CONSTRAINT ck_matches_state CHECK (state IN ('connecting', 'active')),
  CONSTRAINT ck_matches_activation CHECK ((state = 'active') = (activated_at IS NOT NULL)),
  CONSTRAINT ck_matches_deadline CHECK (connect_deadline_at > created_at),
  CONSTRAINT ck_matches_pair CHECK (low_user_id < high_user_id),
  CONSTRAINT uq_matches_participants UNIQUE (match_id, low_user_id, high_user_id),
  CONSTRAINT fk_matches_low_user FOREIGN KEY (low_user_id) REFERENCES identity.users (user_id),
  CONSTRAINT fk_matches_high_user FOREIGN KEY (high_user_id) REFERENCES identity.users (user_id)
);
CREATE INDEX ix_matches_connecting_deadline ON matching.matches (connect_deadline_at) WHERE state = 'connecting';
CREATE INDEX ix_matches_liveness ON matching.matches (liveness_deadline_at);

CREATE TABLE matching.match_reservations (
  match_id         uuid        NOT NULL,
  user_id          bigint      NOT NULL,
  peer_user_id     bigint      NOT NULL,
  pair_low_user_id  bigint GENERATED ALWAYS AS (least(user_id, peer_user_id)) STORED,
  pair_high_user_id bigint GENERATED ALWAYS AS (greatest(user_id, peer_user_id)) STORED,
  participant_ref  uuid        NOT NULL DEFAULT gen_random_uuid(),
  reserved_at      timestamptz NOT NULL DEFAULT now(),
  connected_at     timestamptz,
  CONSTRAINT pk_match_reservations PRIMARY KEY (match_id, user_id),
  CONSTRAINT uq_match_reservations_user UNIQUE (user_id),
  CONSTRAINT uq_match_reservations_peer UNIQUE (match_id, peer_user_id),
  CONSTRAINT uq_match_reservations_participant_ref UNIQUE (participant_ref),
  CONSTRAINT uq_match_reservations_pair_row UNIQUE (match_id, user_id, peer_user_id),
  CONSTRAINT fk_match_reservations_match FOREIGN KEY (match_id, pair_low_user_id, pair_high_user_id)
    REFERENCES matching.matches (match_id, low_user_id, high_user_id) ON DELETE CASCADE,
  CONSTRAINT fk_match_reservations_user FOREIGN KEY (user_id) REFERENCES identity.users (user_id),
  CONSTRAINT fk_match_reservations_peer_user FOREIGN KEY (peer_user_id) REFERENCES identity.users (user_id),
  CONSTRAINT fk_match_reservations_mutual FOREIGN KEY (match_id, peer_user_id, user_id)
    REFERENCES matching.match_reservations (match_id, user_id, peer_user_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT ck_match_reservations_no_self CHECK (user_id <> peer_user_id)
);

-- A match never commits without its lower participant's reservation (with the mutual key above and the
-- pair key: exactly two participants, DBD-56).
ALTER TABLE matching.matches ADD CONSTRAINT fk_matches_reservation
  FOREIGN KEY (match_id, low_user_id, high_user_id)
  REFERENCES matching.match_reservations (match_id, user_id, peer_user_id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE matching.match_events (
  event_id        bigint      GENERATED ALWAYS AS IDENTITY,
  match_id        uuid        NOT NULL,
  user_id         bigint,
  event_type      text        NOT NULL,
  idempotency_key text,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_match_events PRIMARY KEY (event_id),
  CONSTRAINT fk_match_events_match FOREIGN KEY (match_id) REFERENCES matching.matches (match_id) ON DELETE CASCADE,
  CONSTRAINT fk_match_events_participant FOREIGN KEY (match_id, user_id)
    REFERENCES matching.match_reservations (match_id, user_id) ON DELETE CASCADE,
  CONSTRAINT ck_match_events_type CHECK (event_type IN ('reserved', 'participant_connected', 'activated'))
);
CREATE UNIQUE INDEX uq_match_events_idempotency ON matching.match_events (match_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX ix_match_events_match ON matching.match_events (match_id, event_id);

-- ------------------------------------------------------------------------------ connection requests

CREATE TABLE social.connection_requests (
  request_id        bigint      GENERATED ALWAYS AS IDENTITY,
  public_ref        uuid        NOT NULL DEFAULT gen_random_uuid(),
  requester_user_id bigint      NOT NULL,
  requester_kind    text        NOT NULL DEFAULT 'registered',
  recipient_user_id bigint      NOT NULL,
  recipient_kind    text        NOT NULL DEFAULT 'registered',
  pair_low_user_id  bigint GENERATED ALWAYS AS (least(requester_user_id, recipient_user_id)) STORED,
  pair_high_user_id bigint GENERATED ALWAYS AS (greatest(requester_user_id, recipient_user_id)) STORED,
  status            text        NOT NULL DEFAULT 'pending',
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  resolved_at       timestamptz,
  row_version       integer     NOT NULL DEFAULT 1,
  CONSTRAINT pk_connection_requests PRIMARY KEY (request_id),
  CONSTRAINT uq_connection_requests_public_ref UNIQUE (public_ref),
  CONSTRAINT fk_connection_requests_requester FOREIGN KEY (requester_user_id, requester_kind)
    REFERENCES identity.users (user_id, identity_kind),
  CONSTRAINT fk_connection_requests_recipient FOREIGN KEY (recipient_user_id, recipient_kind)
    REFERENCES identity.users (user_id, identity_kind),
  CONSTRAINT ck_connection_requests_kinds CHECK (requester_kind = 'registered' AND recipient_kind = 'registered'),
  CONSTRAINT ck_connection_requests_not_self CHECK (requester_user_id <> recipient_user_id),
  CONSTRAINT ck_connection_requests_status CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'expired', 'failed')),
  CONSTRAINT ck_connection_requests_resolution CHECK ((status = 'pending') = (resolved_at IS NULL)),
  CONSTRAINT ck_connection_requests_expiry CHECK (expires_at > created_at)
);
-- At most one pending request per unordered pair (AD-18).
CREATE UNIQUE INDEX uq_connection_requests_pending_pair ON social.connection_requests (pair_low_user_id, pair_high_user_id)
  WHERE status = 'pending';
CREATE INDEX ix_connection_requests_recipient_pending ON social.connection_requests (recipient_user_id, created_at)
  WHERE status = 'pending';
CREATE INDEX ix_connection_requests_requester ON social.connection_requests (requester_user_id, created_at);
CREATE INDEX ix_connection_requests_pending_expiry ON social.connection_requests (expires_at) WHERE status = 'pending';

CREATE TABLE social.connection_request_events (
  event_id      bigint      GENERATED ALWAYS AS IDENTITY,
  request_id    bigint      NOT NULL,
  event_type    text        NOT NULL,
  actor_user_id bigint,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_connection_request_events PRIMARY KEY (event_id),
  CONSTRAINT fk_connection_request_events_request FOREIGN KEY (request_id)
    REFERENCES social.connection_requests (request_id) ON DELETE CASCADE,
  CONSTRAINT fk_connection_request_events_actor FOREIGN KEY (actor_user_id) REFERENCES identity.users (user_id),
  CONSTRAINT ck_connection_request_events_type CHECK (event_type IN ('created', 'accepted', 'declined', 'cancelled', 'expired', 'failed'))
);
CREATE INDEX ix_connection_request_events_request ON social.connection_request_events (request_id, occurred_at);

-- ------------------------------------------------------------------------------------------ grants

GRANT SELECT, INSERT, UPDATE, DELETE ON
  matching.match_searches, matching.matches, matching.match_reservations, matching.match_events,
  social.connection_requests, social.connection_request_events
  TO jingle_application;
GRANT SELECT ON
  matching.match_searches, matching.matches, matching.match_reservations, matching.match_events,
  social.connection_requests, social.connection_request_events
  TO jingle_readonly;
