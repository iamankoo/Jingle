-- 0001: logical schemas and database group roles.
-- Design: database-design.md §3 (seven schemas) and §14 (roles, DBD-45).
-- Runs as the schema owner (the migration login), which owns every object.
-- Structure only: product tables are created by the phase that owns them.

-- Group roles (NOLOGIN). Login users are created by environment provisioning and
-- granted membership; their passwords never appear in a migration.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jingle_application') THEN
    CREATE ROLE jingle_application NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jingle_retention') THEN
    CREATE ROLE jingle_retention NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jingle_readonly') THEN
    CREATE ROLE jingle_readonly NOLOGIN;
  END IF;
END
$$;

-- Nobody but the owner may create objects in public.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA identity;
CREATE SCHEMA profiles;
CREATE SCHEMA social;
CREATE SCHEMA matching;
CREATE SCHEMA moderation;
CREATE SCHEMA administration;
CREATE SCHEMA platform;

GRANT USAGE ON SCHEMA identity, profiles, social, matching, moderation, administration, platform
  TO jingle_application, jingle_readonly;
GRANT USAGE ON SCHEMA moderation, administration TO jingle_retention;
