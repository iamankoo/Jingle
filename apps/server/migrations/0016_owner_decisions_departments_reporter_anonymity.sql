-- 0016: the owner decisions of 2026-12-22 (OD-19 reporter anonymity, OD-18 departments). Additive: no shipped
-- migration is edited and no data is removed.
--
-- OD-19: when an account is purged, the reports that account FILED are kept for the OD-20 schedule but no longer
-- say who filed them. reporter_user_id becomes nullable; NULL means "the reporter's account was purged". The
-- not-self check still holds (a comparison with NULL does not fail a CHECK).
ALTER TABLE moderation.user_reports ALTER COLUMN reporter_user_id DROP NOT NULL;
ALTER TABLE moderation.user_reports ADD COLUMN reporter_anonymized_at timestamptz NULL;
ALTER TABLE moderation.user_reports
  ADD CONSTRAINT ck_user_reports_reporter_anonymized
    CHECK ((reporter_user_id IS NULL) = (reporter_anonymized_at IS NOT NULL));

-- OD-18: departments are organisation labels. Membership sets a person's DEFAULT dashboard focus and their team;
-- it is never read by an authorization check.
CREATE TABLE administration.departments (
  department_id       integer     GENERATED ALWAYS AS IDENTITY,
  code                text        NOT NULL,
  name                text        NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by_admin_id bigint      NULL,
  CONSTRAINT pk_departments PRIMARY KEY (department_id),
  CONSTRAINT uq_departments_code UNIQUE (code),
  CONSTRAINT fk_departments_created_by FOREIGN KEY (created_by_admin_id) REFERENCES administration.admin_users (admin_id),
  CONSTRAINT ck_departments_code CHECK (code ~ '^[a-z][a-z0-9-]{1,39}$'),
  CONSTRAINT ck_departments_name CHECK (char_length(name) BETWEEN 2 AND 60)
);

CREATE TABLE administration.staff_departments (
  admin_id      bigint      NOT NULL,
  department_id integer     NOT NULL,
  assigned_by_admin_id bigint NULL,
  assigned_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_staff_departments PRIMARY KEY (admin_id, department_id),
  CONSTRAINT fk_staff_departments_admin FOREIGN KEY (admin_id) REFERENCES administration.admin_users (admin_id),
  CONSTRAINT fk_staff_departments_department FOREIGN KEY (department_id) REFERENCES administration.departments (department_id),
  CONSTRAINT fk_staff_departments_assigned_by FOREIGN KEY (assigned_by_admin_id) REFERENCES administration.admin_users (admin_id)
);
CREATE INDEX ix_staff_departments_department ON administration.staff_departments (department_id);

-- The ten departments named by the owner (reference data, not personal data).
INSERT INTO administration.departments (code, name) VALUES
  ('full-stack', 'Full-stack'),
  ('ai', 'AI'),
  ('web-design', 'Web Design'),
  ('backend', 'Backend Engineering'),
  ('system-design', 'System Design'),
  ('support', 'Support'),
  ('business-development', 'Business Development'),
  ('hr', 'HR'),
  ('social-media', 'Social Media'),
  ('planning', 'Planning');

GRANT SELECT, INSERT ON administration.departments TO jingle_application;
GRANT SELECT, INSERT, DELETE ON administration.staff_departments TO jingle_application;
GRANT SELECT ON administration.departments, administration.staff_departments TO jingle_readonly;
