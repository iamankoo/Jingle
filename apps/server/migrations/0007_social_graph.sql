-- 0007: Social Graph (postgresql-schema.md §4.1, §4.2): saved users and blocks. Phase 4.
-- Saved users are REGISTERED on both sides (guests cannot be saved permanently). A block
-- needs a REGISTERED blocker; the blocked identity may be a guest (blocks target the ARIL ID).
-- Block suspension of saved relationships is computed by queries, never stored (§4.1).
-- OD-14 (provisional): unblocking makes the saved relationships visible again.

CREATE TABLE social.saved_users (
  saved_user_entry_id bigint      GENERATED ALWAYS AS IDENTITY,
  public_ref          uuid        NOT NULL DEFAULT gen_random_uuid(),
  owner_user_id       bigint      NOT NULL,
  owner_kind          text        NOT NULL DEFAULT 'registered',
  saved_user_id       bigint      NOT NULL,
  saved_kind          text        NOT NULL DEFAULT 'registered',
  -- Per-entry online-notification opt-in. Default off: notifications need consent (OD-15, requirement 3.10).
  notify_online       boolean     NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_saved_users PRIMARY KEY (saved_user_entry_id),
  CONSTRAINT uq_saved_users_public_ref UNIQUE (public_ref),
  CONSTRAINT uq_saved_users_pair UNIQUE (owner_user_id, saved_user_id),
  CONSTRAINT fk_saved_users_owner FOREIGN KEY (owner_user_id, owner_kind)
    REFERENCES identity.users (user_id, identity_kind),
  CONSTRAINT fk_saved_users_saved FOREIGN KEY (saved_user_id, saved_kind)
    REFERENCES identity.users (user_id, identity_kind),
  CONSTRAINT ck_saved_users_kinds CHECK (owner_kind = 'registered' AND saved_kind = 'registered'),
  CONSTRAINT ck_saved_users_not_self CHECK (owner_user_id <> saved_user_id)
);

CREATE INDEX ix_saved_users_saved_user ON social.saved_users (saved_user_id);

CREATE TABLE social.blocked_users (
  block_id        bigint      GENERATED ALWAYS AS IDENTITY,
  public_ref      uuid        NOT NULL DEFAULT gen_random_uuid(),
  blocker_user_id bigint      NOT NULL,
  blocker_kind    text        NOT NULL DEFAULT 'registered',
  blocked_user_id bigint      NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_blocked_users PRIMARY KEY (block_id),
  CONSTRAINT uq_blocked_users_public_ref UNIQUE (public_ref),
  CONSTRAINT uq_blocked_users_pair UNIQUE (blocker_user_id, blocked_user_id),
  CONSTRAINT fk_blocked_users_blocker FOREIGN KEY (blocker_user_id, blocker_kind)
    REFERENCES identity.users (user_id, identity_kind),
  CONSTRAINT fk_blocked_users_blocked FOREIGN KEY (blocked_user_id) REFERENCES identity.users (user_id),
  CONSTRAINT ck_blocked_users_kind CHECK (blocker_kind = 'registered'),
  CONSTRAINT ck_blocked_users_not_self CHECK (blocker_user_id <> blocked_user_id)
);

CREATE INDEX ix_blocked_users_blocked ON social.blocked_users (blocked_user_id, blocker_user_id);

-- A monotonic version per user's block set (phase-4 addition, DBD-72 proposal). Every block or
-- unblock bumps the version of BOTH users in the same transaction. The cached block set in
-- Valkey carries the version, so a reader that loaded old data can never overwrite a newer cache.
CREATE TABLE social.block_set_versions (
  user_id bigint      NOT NULL,
  version bigint      NOT NULL DEFAULT 1,
  CONSTRAINT pk_block_set_versions PRIMARY KEY (user_id),
  CONSTRAINT fk_block_set_versions_user FOREIGN KEY (user_id) REFERENCES identity.users (user_id),
  CONSTRAINT ck_block_set_versions_positive CHECK (version >= 1)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON social.saved_users, social.blocked_users, social.block_set_versions
  TO jingle_application;
GRANT SELECT ON social.saved_users, social.blocked_users, social.block_set_versions TO jingle_readonly;
