-- 0014: Phase 8 (postgresql-schema.md §6 and §7): staff accounts, permissions, the append-only audit log, reports,
-- reviews, the moderation timeline, runtime configuration, and the sanction foreign keys that 0009 left open.
-- One addition to G3: the two TOTP columns of admin_users (staff multi-factor sign-in, OD-18 interim).

CREATE TABLE administration.admin_users (
  admin_id              bigint      GENERATED ALWAYS AS IDENTITY,
  login_name            text        NOT NULL,
  login_name_normalized text        NOT NULL,
  display_name          text        NOT NULL,
  role                  text        NOT NULL,
  status                text        NOT NULL DEFAULT 'active',
  password_hash         text        NOT NULL,
  -- AES-256-GCM of the TOTP secret under ADMIN_SECRET_KEY; never the secret itself.
  totp_secret_sealed    bytea       NOT NULL,
  -- The last accepted TOTP time step: a code cannot be used twice.
  totp_last_step        bigint      NOT NULL DEFAULT 0,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_admin_id   bigint      NULL,
  disabled_at           timestamptz NULL,
  row_version           integer     NOT NULL DEFAULT 1,
  CONSTRAINT pk_admin_users PRIMARY KEY (admin_id),
  CONSTRAINT uq_admin_users_login_name UNIQUE (login_name_normalized),
  CONSTRAINT fk_admin_users_created_by FOREIGN KEY (created_by_admin_id) REFERENCES administration.admin_users (admin_id),
  CONSTRAINT ck_admin_users_role CHECK (role IN ('super_admin', 'admin')),
  CONSTRAINT ck_admin_users_status CHECK (status IN ('active', 'disabled') AND (status = 'disabled') = (disabled_at IS NOT NULL)),
  CONSTRAINT ck_admin_users_password_hash CHECK (password_hash LIKE '$argon2id$%')
);
CREATE UNIQUE INDEX uq_admin_users_one_super_admin ON administration.admin_users ((true))
  WHERE role = 'super_admin' AND status = 'active';

CREATE TABLE administration.admin_permissions (
  admin_id            bigint      NOT NULL,
  permission_code     text        NOT NULL,
  granted_by_admin_id bigint      NULL,
  granted_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_admin_permissions PRIMARY KEY (admin_id, permission_code),
  CONSTRAINT fk_admin_permissions_admin FOREIGN KEY (admin_id) REFERENCES administration.admin_users (admin_id),
  CONSTRAINT fk_admin_permissions_granted_by FOREIGN KEY (granted_by_admin_id) REFERENCES administration.admin_users (admin_id),
  CONSTRAINT ck_admin_permissions_code CHECK (permission_code ~ '^[a-z_]+\.[a-z_]+$')
);

CREATE TABLE administration.admin_audit_logs (
  audit_id       bigint      GENERATED ALWAYS AS IDENTITY,
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  actor_admin_id bigint      NULL,
  action         text        NOT NULL,
  outcome        text        NOT NULL,
  target_kind    text        NULL,
  target_id      text        NULL,
  reason         text        NULL,
  before_state   jsonb       NULL,
  after_state    jsonb       NULL,
  request_id     text        NULL,
  previous_hash  bytea       NULL,
  entry_hash     bytea       NOT NULL,
  CONSTRAINT pk_admin_audit_logs PRIMARY KEY (audit_id),
  CONSTRAINT fk_admin_audit_logs_actor FOREIGN KEY (actor_admin_id) REFERENCES administration.admin_users (admin_id),
  CONSTRAINT ck_admin_audit_logs_outcome CHECK (outcome IN ('allowed', 'denied', 'failed')),
  CONSTRAINT ck_admin_audit_logs_target CHECK ((target_kind IS NULL) = (target_id IS NULL))
);
CREATE INDEX ix_admin_audit_logs_occurred ON administration.admin_audit_logs (occurred_at);
CREATE INDEX ix_admin_audit_logs_actor ON administration.admin_audit_logs (actor_admin_id, occurred_at);
CREATE INDEX ix_admin_audit_logs_target ON administration.admin_audit_logs (target_kind, target_id, occurred_at);

-- Append-only for everyone but the retention role (DBD-45). The hash chain makes a change by the schema owner,
-- who could drop this trigger, detectable; it does not prevent it.
CREATE FUNCTION administration.refuse_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_has_role(current_user, 'jingle_retention', 'USAGE') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'the audit log is append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER trg_admin_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON administration.admin_audit_logs
  FOR EACH ROW EXECUTE FUNCTION administration.refuse_audit_change();
CREATE TRIGGER trg_admin_audit_logs_no_truncate
  BEFORE TRUNCATE ON administration.admin_audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION administration.refuse_audit_change();

CREATE TABLE administration.configuration_versions (
  config_version_id   bigint      GENERATED ALWAYS AS IDENTITY,
  config_key          text        NOT NULL,
  version             integer     NOT NULL,
  value               jsonb       NOT NULL,
  is_active           boolean     NOT NULL DEFAULT false,
  created_by_admin_id bigint      NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_configuration_versions PRIMARY KEY (config_version_id),
  CONSTRAINT uq_configuration_versions_key_version UNIQUE (config_key, version),
  CONSTRAINT fk_configuration_versions_created_by FOREIGN KEY (created_by_admin_id) REFERENCES administration.admin_users (admin_id),
  CONSTRAINT ck_configuration_versions_value_object CHECK (jsonb_typeof(value) = 'object')
);
CREATE UNIQUE INDEX uq_configuration_versions_active ON administration.configuration_versions (config_key) WHERE is_active;

CREATE TABLE moderation.user_reports (
  report_id        bigint      GENERATED ALWAYS AS IDENTITY,
  reporter_user_id bigint      NOT NULL,
  reported_user_id bigint      NOT NULL,
  category         text        NOT NULL,
  description      text        NULL,
  status           text        NOT NULL DEFAULT 'open',
  priority         smallint    NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  closed_at        timestamptz NULL,
  row_version      integer     NOT NULL DEFAULT 1,
  CONSTRAINT pk_user_reports PRIMARY KEY (report_id),
  CONSTRAINT fk_user_reports_reporter FOREIGN KEY (reporter_user_id) REFERENCES identity.users (user_id),
  CONSTRAINT fk_user_reports_reported FOREIGN KEY (reported_user_id) REFERENCES identity.users (user_id),
  CONSTRAINT uq_user_reports_id_reported UNIQUE (report_id, reported_user_id),
  CONSTRAINT ck_user_reports_not_self CHECK (reporter_user_id <> reported_user_id),
  CONSTRAINT ck_user_reports_category CHECK (category IN (
    'nudity_sexual_content', 'harassment_bullying', 'threats_abuse', 'suspected_underage',
    'spam_advertising', 'impersonation', 'scam', 'other_inappropriate')),
  CONSTRAINT ck_user_reports_status CHECK (status IN ('open', 'in_review', 'actioned', 'dismissed')),
  CONSTRAINT ck_user_reports_closed CHECK ((status IN ('actioned', 'dismissed')) = (closed_at IS NOT NULL)),
  CONSTRAINT ck_user_reports_description CHECK (description IS NULL OR char_length(description) <= 500)
);
CREATE INDEX ix_user_reports_queue ON moderation.user_reports (priority DESC, created_at) WHERE status IN ('open', 'in_review');
CREATE INDEX ix_user_reports_reported ON moderation.user_reports (reported_user_id, created_at);
CREATE INDEX ix_user_reports_reporter ON moderation.user_reports (reporter_user_id, created_at);

ALTER TABLE moderation.user_sanctions
  ADD CONSTRAINT fk_user_sanctions_report FOREIGN KEY (report_id, user_id)
    REFERENCES moderation.user_reports (report_id, reported_user_id),
  ADD CONSTRAINT uq_user_sanctions_id_report UNIQUE (sanction_id, report_id),
  ADD CONSTRAINT fk_user_sanctions_issued_by FOREIGN KEY (issued_by_admin_id) REFERENCES administration.admin_users (admin_id),
  ADD CONSTRAINT fk_user_sanctions_lifted_by FOREIGN KEY (lifted_by_admin_id) REFERENCES administration.admin_users (admin_id);

CREATE TABLE moderation.report_reviews (
  review_id         bigint      GENERATED ALWAYS AS IDENTITY,
  report_id         bigint      NOT NULL,
  reviewer_admin_id bigint      NOT NULL,
  outcome           text        NOT NULL,
  sanction_id       bigint      NULL,
  notes             text        NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_report_reviews PRIMARY KEY (review_id),
  CONSTRAINT fk_report_reviews_report FOREIGN KEY (report_id) REFERENCES moderation.user_reports (report_id) ON DELETE CASCADE,
  CONSTRAINT fk_report_reviews_reviewer FOREIGN KEY (reviewer_admin_id) REFERENCES administration.admin_users (admin_id),
  CONSTRAINT fk_report_reviews_sanction FOREIGN KEY (sanction_id, report_id)
    REFERENCES moderation.user_sanctions (sanction_id, report_id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT ck_report_reviews_outcome CHECK (outcome IN ('no_action', 'sanction_applied', 'escalated', 'dismissed')),
  CONSTRAINT ck_report_reviews_sanction CHECK ((outcome = 'sanction_applied') = (sanction_id IS NOT NULL))
);
CREATE INDEX ix_report_reviews_report ON moderation.report_reviews (report_id, created_at);

CREATE TABLE moderation.moderation_events (
  event_id        bigint      GENERATED ALWAYS AS IDENTITY,
  report_id       bigint      NULL,
  sanction_id     bigint      NULL,
  subject_user_id bigint      NOT NULL,
  event_type      text        NOT NULL,
  actor_kind      text        NOT NULL,
  actor_admin_id  bigint      NULL,
  details         jsonb       NOT NULL DEFAULT '{}',
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_moderation_events PRIMARY KEY (event_id),
  CONSTRAINT fk_moderation_events_report FOREIGN KEY (report_id, subject_user_id)
    REFERENCES moderation.user_reports (report_id, reported_user_id),
  CONSTRAINT fk_moderation_events_sanction FOREIGN KEY (sanction_id, subject_user_id)
    REFERENCES moderation.user_sanctions (sanction_id, user_id),
  CONSTRAINT fk_moderation_events_subject FOREIGN KEY (subject_user_id) REFERENCES identity.users (user_id),
  CONSTRAINT fk_moderation_events_actor FOREIGN KEY (actor_admin_id) REFERENCES administration.admin_users (admin_id),
  CONSTRAINT ck_moderation_events_target CHECK (report_id IS NOT NULL OR sanction_id IS NOT NULL),
  CONSTRAINT ck_moderation_events_parent_by_type CHECK (
    (event_type IN ('report_created', 'report_status_changed', 'review_recorded') AND report_id IS NOT NULL)
    OR (event_type IN ('sanction_applied', 'sanction_lifted', 'sanction_expired') AND sanction_id IS NOT NULL)),
  CONSTRAINT ck_moderation_events_type CHECK (event_type IN (
    'report_created', 'report_status_changed', 'review_recorded', 'sanction_applied', 'sanction_lifted', 'sanction_expired')),
  CONSTRAINT ck_moderation_events_actor CHECK (actor_kind IN ('user', 'admin', 'system') AND (actor_kind = 'admin') = (actor_admin_id IS NOT NULL)),
  CONSTRAINT ck_moderation_events_details_object CHECK (jsonb_typeof(details) = 'object')
);
CREATE INDEX ix_moderation_events_report ON moderation.moderation_events (report_id, occurred_at) WHERE report_id IS NOT NULL;
CREATE INDEX ix_moderation_events_subject ON moderation.moderation_events (subject_user_id, occurred_at);
CREATE INDEX ix_moderation_events_sanction ON moderation.moderation_events (sanction_id, occurred_at) WHERE sanction_id IS NOT NULL;

-- Application role: reports are updated (status), everything else in moderation and the audit log is insert-only.
GRANT SELECT, INSERT, UPDATE ON administration.admin_users, administration.configuration_versions, moderation.user_reports TO jingle_application;
GRANT SELECT, INSERT, DELETE ON administration.admin_permissions TO jingle_application;
GRANT SELECT, INSERT ON administration.admin_audit_logs, moderation.report_reviews, moderation.moderation_events TO jingle_application;
GRANT SELECT ON administration.admin_permissions, administration.admin_audit_logs, administration.configuration_versions,
  moderation.user_reports, moderation.report_reviews, moderation.moderation_events TO jingle_readonly;
GRANT SELECT, DELETE ON administration.admin_audit_logs, moderation.user_reports, moderation.report_reviews,
  moderation.moderation_events TO jingle_retention;
