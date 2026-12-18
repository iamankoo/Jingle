-- 0009: moderation.user_sanctions (postgresql-schema.md §6.3). Phase 4: the registry core.
-- The foreign keys to moderation.user_reports and administration.admin_users are NOT created
-- here: those tables arrive with Phase 8, which adds the two constraints (documented gap).
-- Until then `report_id` and the admin columns are plain columns that the application leaves
-- null (system sanctions) or fills in tests.

CREATE TABLE moderation.user_sanctions (
  sanction_id          bigint      GENERATED ALWAYS AS IDENTITY,
  user_id              bigint      NOT NULL,
  sanction_type        text        NOT NULL,
  reason_code          text        NOT NULL,
  report_id            bigint      NULL,
  issued_by_kind       text        NOT NULL,
  issued_by_admin_id   bigint      NULL,
  starts_at            timestamptz NOT NULL DEFAULT now(),
  ends_at              timestamptz NULL,
  acknowledged_at      timestamptz NULL,
  lifted_at            timestamptz NULL,
  lifted_by_admin_id   bigint      NULL,
  lift_reason          text        NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_user_sanctions PRIMARY KEY (sanction_id),
  CONSTRAINT fk_user_sanctions_user FOREIGN KEY (user_id) REFERENCES identity.users (user_id),
  CONSTRAINT uq_user_sanctions_id_user UNIQUE (sanction_id, user_id),
  CONSTRAINT ck_user_sanctions_type CHECK (
    sanction_type IN ('warning', 'matchmaking_restriction', 'temporary_suspension', 'permanent_ban')),
  CONSTRAINT ck_user_sanctions_issuer CHECK (
    issued_by_kind IN ('admin', 'system') AND (issued_by_kind = 'admin') = (issued_by_admin_id IS NOT NULL)),
  CONSTRAINT ck_user_sanctions_duration CHECK (
    (sanction_type IN ('matchmaking_restriction', 'temporary_suspension') AND ends_at IS NOT NULL AND ends_at > starts_at)
    OR (sanction_type IN ('warning', 'permanent_ban') AND ends_at IS NULL)),
  CONSTRAINT ck_user_sanctions_lift CHECK (
    (lifted_at IS NULL) = (lifted_by_admin_id IS NULL) AND (lifted_at IS NULL) = (lift_reason IS NULL)),
  CONSTRAINT ck_user_sanctions_reason CHECK (reason_code ~ '^[a-z][a-z0-9_]{1,63}$')
);

CREATE INDEX ix_user_sanctions_unlifted ON moderation.user_sanctions (user_id) WHERE lifted_at IS NULL;

-- Application role: write and read; no delete (history is kept, OD-20). The retention role is Phase 8/9.
GRANT SELECT, INSERT, UPDATE ON moderation.user_sanctions TO jingle_application;
GRANT SELECT ON moderation.user_sanctions TO jingle_readonly;
