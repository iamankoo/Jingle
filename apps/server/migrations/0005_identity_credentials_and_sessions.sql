-- 0005: credentials, registered sessions and guest sessions
-- (postgresql-schema.md §2.3 to §2.5; DBD-35, DBD-37, DBD-63, DBD-65, DBD-69, DBD-70).
-- Anonymous sessions have no PostgreSQL row (Valkey only).
-- Hashes and email addresses are not readable by the read-only role.

CREATE TABLE identity.credentials (
  user_id             bigint      NOT NULL,
  identity_kind       text        NOT NULL DEFAULT 'registered',
  email_address       text        NOT NULL,
  email_normalized    text        NOT NULL,
  email_status        text        NOT NULL DEFAULT 'unverified',
  password_hash       text        NOT NULL,
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  row_version         integer     NOT NULL DEFAULT 1,
  CONSTRAINT pk_credentials PRIMARY KEY (user_id),
  CONSTRAINT fk_credentials_user FOREIGN KEY (user_id, identity_kind)
    REFERENCES identity.users (user_id, identity_kind),
  CONSTRAINT uq_credentials_email_normalized UNIQUE (email_normalized),
  CONSTRAINT ck_credentials_kind CHECK (identity_kind = 'registered'),
  -- AD-25: the only allowed value. A future verification state needs an owner decision.
  CONSTRAINT ck_credentials_email_status CHECK (email_status = 'unverified'),
  CONSTRAINT ck_credentials_email_length CHECK (char_length(email_address) BETWEEN 3 AND 254),
  CONSTRAINT ck_credentials_email_shape CHECK (email_address LIKE '%_@_%'),
  -- DBD-35 (approved): trim and lowercase; dots and "+" tags are kept.
  CONSTRAINT ck_credentials_email_normalized CHECK (email_normalized = lower(btrim(email_address))),
  CONSTRAINT ck_credentials_password_hash CHECK (password_hash LIKE '$argon2id$%')
);

CREATE TABLE identity.sessions (
  session_id             uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id                bigint      NOT NULL,
  identity_kind          text        NOT NULL DEFAULT 'registered',
  token_hash             bytea       NOT NULL,
  age_confirmed_at       timestamptz NOT NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  last_used_at           timestamptz NOT NULL DEFAULT now(),
  idle_expires_at        timestamptz NOT NULL,
  absolute_expires_at    timestamptz NOT NULL,
  revoked_at             timestamptz NULL,
  revoke_reason          text        NULL,
  replaced_by_session_id uuid        NULL,
  CONSTRAINT pk_sessions PRIMARY KEY (session_id),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id, identity_kind)
    REFERENCES identity.users (user_id, identity_kind),
  CONSTRAINT uq_sessions_id_user UNIQUE (session_id, user_id),
  CONSTRAINT fk_sessions_replaced_by FOREIGN KEY (replaced_by_session_id, user_id)
    REFERENCES identity.sessions (session_id, user_id),
  CONSTRAINT uq_sessions_replaced_by UNIQUE (replaced_by_session_id),
  CONSTRAINT uq_sessions_token_hash UNIQUE (token_hash),
  CONSTRAINT ck_sessions_kind CHECK (identity_kind = 'registered'),
  CONSTRAINT ck_sessions_token_hash_length CHECK (octet_length(token_hash) = 32),
  CONSTRAINT ck_sessions_revocation CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL)),
  CONSTRAINT ck_sessions_revoke_reason CHECK (revoke_reason IS NULL OR revoke_reason IN
    ('logout', 'rotated', 'deletion_requested', 'sanction', 'password_changed', 'admin', 'expired')),
  CONSTRAINT ck_sessions_expiry CHECK (absolute_expires_at > created_at AND idle_expires_at <= absolute_expires_at),
  CONSTRAINT ck_sessions_replacement CHECK (
    (revoke_reason IS NOT DISTINCT FROM 'rotated') = (replaced_by_session_id IS NOT NULL)
    AND replaced_by_session_id IS DISTINCT FROM session_id)
);

CREATE INDEX ix_sessions_user_active ON identity.sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX ix_sessions_absolute_expiry ON identity.sessions (absolute_expires_at);

CREATE TABLE identity.guest_sessions (
  guest_session_id uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id          bigint      NOT NULL,
  identity_kind    text        NOT NULL DEFAULT 'guest',
  user_status      text        NOT NULL DEFAULT 'active',
  token_hash       bytea       NOT NULL,
  username         text        NOT NULL,
  age_confirmed_at timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_used_at     timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  CONSTRAINT pk_guest_sessions PRIMARY KEY (guest_session_id),
  -- A guest session exists only for an ACTIVE GUEST (DBD-63): the identity cannot
  -- expire or be promoted while this row exists, so the row is deleted first.
  CONSTRAINT fk_guest_sessions_user FOREIGN KEY (user_id, identity_kind, user_status)
    REFERENCES identity.users (user_id, identity_kind, account_status),
  CONSTRAINT uq_guest_sessions_user UNIQUE (user_id),
  CONSTRAINT uq_guest_sessions_token_hash UNIQUE (token_hash),
  CONSTRAINT ck_guest_sessions_kind CHECK (identity_kind = 'guest'),
  CONSTRAINT ck_guest_sessions_user_status CHECK (user_status = 'active'),
  CONSTRAINT ck_guest_sessions_token_hash_length CHECK (octet_length(token_hash) = 32),
  -- DBD-69: guest usernames are neither unique nor reserved. Character rules are
  -- validated in the application.
  CONSTRAINT ck_guest_sessions_username CHECK (char_length(username) BETWEEN 3 AND 20),
  CONSTRAINT ck_guest_sessions_expiry CHECK (expires_at > created_at)
);

CREATE INDEX ix_guest_sessions_expiry ON identity.guest_sessions (expires_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON identity.credentials, identity.sessions, identity.guest_sessions
  TO jingle_application;
