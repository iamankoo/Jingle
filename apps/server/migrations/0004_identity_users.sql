-- 0004: identity.users and its triggers (postgresql-schema.md §2.2; DBD-55, DBD-62,
-- DBD-63, DBD-68). One row per identity, guest or registered. No personal data.
-- It is also the permanent tombstone that retires an ARIL ID: rows are never deleted
-- and the application role has no DELETE privilege on this table (DBD-45).
-- [provisional, OD-01] the numeric range only; the continuation is not defined.

CREATE TABLE identity.users (
  user_id               bigint      NOT NULL DEFAULT nextval('identity.aril_counter'),
  aril_id               text        NOT NULL,
  identity_kind         text        NOT NULL,
  account_status        text        NOT NULL DEFAULT 'active',
  created_at            timestamptz NOT NULL DEFAULT now(),
  registered_at         timestamptz NULL,
  deletion_requested_at timestamptz NULL,
  purge_after           timestamptz NULL,
  retired_at            timestamptz NULL,
  status_changed_at     timestamptz NOT NULL DEFAULT now(),
  row_version           integer     NOT NULL DEFAULT 1,
  CONSTRAINT pk_users PRIMARY KEY (user_id),
  CONSTRAINT uq_users_aril_id UNIQUE (aril_id),
  CONSTRAINT uq_users_id_kind UNIQUE (user_id, identity_kind),
  CONSTRAINT uq_users_id_kind_status UNIQUE (user_id, identity_kind, account_status),
  CONSTRAINT ck_users_kind CHECK (identity_kind IN ('guest', 'registered')),
  CONSTRAINT ck_users_status_by_kind CHECK (
    (identity_kind = 'guest' AND account_status IN ('active', 'expired'))
    OR (identity_kind = 'registered' AND account_status IN ('active', 'deletion_pending', 'purged'))),
  CONSTRAINT ck_users_aril_numeric CHECK (
    aril_id = 'ARIL' || lpad(user_id::text, 8, '0') AND user_id BETWEEN 1 AND 99999999),
  CONSTRAINT ck_users_registered_at CHECK ((identity_kind = 'registered') = (registered_at IS NOT NULL)),
  CONSTRAINT ck_users_deletion_pending CHECK ((account_status = 'deletion_pending') = (deletion_requested_at IS NOT NULL)),
  CONSTRAINT ck_users_purge_after CHECK (
    (deletion_requested_at IS NULL AND purge_after IS NULL)
    OR (purge_after >= deletion_requested_at + interval '30 days')),
  CONSTRAINT ck_users_retired CHECK ((account_status IN ('purged', 'expired')) = (retired_at IS NOT NULL))
);

CREATE INDEX ix_users_purge_due ON identity.users (purge_after) WHERE account_status = 'deletion_pending';

-- DBD-62: the database itself refuses an ARIL ID that the external ledger does not
-- cover. The failed insert rolls back; the consumed counter value becomes a gap and
-- is never reissued. The caller treats this as a retryable "allocation unavailable".
CREATE FUNCTION identity.users_within_ceiling() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  ceiling bigint;
BEGIN
  SELECT committed_ceiling INTO ceiling FROM identity.aril_allocation_ceiling WHERE ceiling_id = 1;
  IF ceiling IS NULL OR NEW.user_id > ceiling THEN
    RAISE EXCEPTION 'ARIL allocation ceiling reached'
      USING ERRCODE = 'P0001', CONSTRAINT = 'trg_users_within_ceiling';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_users_within_ceiling
  BEFORE INSERT ON identity.users
  FOR EACH ROW EXECUTE FUNCTION identity.users_within_ceiling();

-- DBD-68: a reserved number (1-10) can never be an identity, whoever inserts it.
-- Relaxed only by the reviewed, owner-authorized procedure of OD-43 (not designed).
CREATE FUNCTION identity.users_reserved_ids() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM identity.aril_reserved_ids r WHERE r.user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'ARIL number is permanently reserved'
      USING ERRCODE = 'P0001', CONSTRAINT = 'trg_users_reserved_ids';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_users_reserved_ids
  BEFORE INSERT OR UPDATE OF user_id ON identity.users
  FOR EACH ROW EXECUTE FUNCTION identity.users_reserved_ids();

-- Enforces the documented one-way transitions (postgresql-schema.md §2.2, §2.5):
-- the number and ARIL ID never change; a registered identity never becomes a guest;
-- an expired guest or a purged account never becomes active again.
CREATE FUNCTION identity.users_transitions() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id <> OLD.user_id OR NEW.aril_id <> OLD.aril_id THEN
    RAISE EXCEPTION 'an ARIL ID never changes'
      USING ERRCODE = 'P0001', CONSTRAINT = 'trg_users_transitions';
  END IF;
  IF OLD.identity_kind = 'registered' AND NEW.identity_kind = 'guest' THEN
    RAISE EXCEPTION 'a registered identity never becomes a guest'
      USING ERRCODE = 'P0001', CONSTRAINT = 'trg_users_transitions';
  END IF;
  IF OLD.account_status IN ('expired', 'purged') AND NEW.account_status <> OLD.account_status THEN
    RAISE EXCEPTION 'a retired identity never becomes active again'
      USING ERRCODE = 'P0001', CONSTRAINT = 'trg_users_transitions';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_users_transitions
  BEFORE UPDATE ON identity.users
  FOR EACH ROW EXECUTE FUNCTION identity.users_transitions();

-- No DELETE: rows are the permanent tombstones (AD-21).
GRANT SELECT, INSERT, UPDATE ON identity.users TO jingle_application;
GRANT SELECT ON identity.users TO jingle_readonly;
