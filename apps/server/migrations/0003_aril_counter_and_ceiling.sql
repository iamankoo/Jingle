-- 0003: ARIL counter, permanently reserved ARIL IDs and allocation ceiling
-- (postgresql-schema.md §2.1, §2.6, §2.7; DBD-62, DBD-68).
-- The triggers trg_users_within_ceiling and trg_users_reserved_ids are created
-- with identity.users in Phase 3.
-- [provisional, OD-01] maximum 99,999,999.

-- Counter values 1-10 (ARIL00000001 ... ARIL00000010) are permanently reserved
-- (owner decision 2026-12-11, DBD-68). The sequence can never return them:
-- ordinary allocation starts at 11, and setval below 11 is an error.
CREATE SEQUENCE identity.aril_counter
  AS bigint
  START WITH 11
  INCREMENT BY 1
  MINVALUE 11
  MAXVALUE 99999999
  NO CYCLE
  CACHE 1;

-- The reservation register. Reserving an ID creates no account and grants no
-- role: account creation and privileged-role assignment for these IDs are a
-- separate, owner-authorized procedure (OD-43).
CREATE TABLE identity.aril_reserved_ids (
  user_id     bigint      NOT NULL,
  aril_id     text        NOT NULL,
  reservation text        NOT NULL,
  designation text        NOT NULL,
  reserved_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_aril_reserved_ids PRIMARY KEY (user_id),
  CONSTRAINT uq_aril_reserved_ids_aril_id UNIQUE (aril_id),
  CONSTRAINT ck_aril_reserved_ids_range CHECK (user_id BETWEEN 1 AND 10),
  CONSTRAINT ck_aril_reserved_ids_format CHECK (aril_id = 'ARIL' || lpad(user_id::text, 8, '0')),
  CONSTRAINT ck_aril_reserved_ids_reservation CHECK (reservation IN ('founder', 'co_founder', 'platform', 'future'))
);

INSERT INTO identity.aril_reserved_ids (user_id, aril_id, reservation, designation) VALUES
  (1,  'ARIL00000001', 'founder',    'Founder: Aniket Raj'),
  (2,  'ARIL00000002', 'co_founder', 'Co-Founder: Lakshya Singh'),
  (3,  'ARIL00000003', 'co_founder', 'Co-Founder: Rishi Raj'),
  (4,  'ARIL00000004', 'platform',   'Platform identity: Jingle Mingle'),
  (5,  'ARIL00000005', 'future',     'Reserved for future owner-authorized use'),
  (6,  'ARIL00000006', 'future',     'Reserved for future owner-authorized use'),
  (7,  'ARIL00000007', 'future',     'Reserved for future owner-authorized use'),
  (8,  'ARIL00000008', 'future',     'Reserved for future owner-authorized use'),
  (9,  'ARIL00000009', 'future',     'Reserved for future owner-authorized use'),
  (10, 'ARIL00000010', 'future',     'Reserved for future owner-authorized use');

-- A reservation is never removed and its number never changes. A designation
-- may change only through a reviewed, owner-authorized migration. Violations
-- raise P0001 (mapped to ConstraintViolationError kind "trigger").
CREATE FUNCTION identity.aril_reserved_ids_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reserved ARIL IDs are permanent';
  END IF;
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'reserved ARIL IDs are permanent';
  END IF;
  IF NEW.user_id <> OLD.user_id OR NEW.aril_id <> OLD.aril_id THEN
    RAISE EXCEPTION 'a reserved ARIL number cannot change';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_aril_reserved_ids_permanent
  BEFORE UPDATE OR DELETE ON identity.aril_reserved_ids
  FOR EACH ROW EXECUTE FUNCTION identity.aril_reserved_ids_guard();

CREATE TRIGGER trg_aril_reserved_ids_no_truncate
  BEFORE TRUNCATE ON identity.aril_reserved_ids
  FOR EACH STATEMENT EXECUTE FUNCTION identity.aril_reserved_ids_guard();

CREATE TABLE identity.aril_allocation_ceiling (
  ceiling_id        smallint    NOT NULL DEFAULT 1,
  committed_ceiling bigint      NOT NULL,
  ledger_entry_no   bigint      NOT NULL,
  block_size        integer     NOT NULL,
  extended_at       timestamptz NOT NULL DEFAULT now(),
  row_version       integer     NOT NULL DEFAULT 1,
  CONSTRAINT pk_aril_allocation_ceiling PRIMARY KEY (ceiling_id),
  CONSTRAINT ck_aril_allocation_ceiling_singleton CHECK (ceiling_id = 1),
  CONSTRAINT ck_aril_allocation_ceiling_range CHECK (committed_ceiling BETWEEN 10 AND 99999999),
  CONSTRAINT ck_aril_allocation_ceiling_block CHECK (block_size > 0)
);

-- Created at the reserved floor (10): no ordinary ID can be allocated before the
-- first ledger entry exists. ledger_entry_no 0 means "no ledger entry yet".
-- [provisional] block size 1,000.
INSERT INTO identity.aril_allocation_ceiling (ceiling_id, committed_ceiling, ledger_entry_no, block_size)
VALUES (1, 10, 0, 1000);

GRANT USAGE, SELECT ON SEQUENCE identity.aril_counter TO jingle_application;
GRANT SELECT ON identity.aril_reserved_ids TO jingle_application;
GRANT SELECT, UPDATE ON identity.aril_allocation_ceiling TO jingle_application;
GRANT SELECT ON identity.aril_allocation_ceiling TO jingle_readonly;
GRANT SELECT ON identity.aril_reserved_ids TO jingle_readonly;
GRANT SELECT ON SEQUENCE identity.aril_counter TO jingle_readonly;
