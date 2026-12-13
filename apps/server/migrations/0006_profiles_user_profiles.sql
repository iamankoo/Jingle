-- 0006: profiles.user_profiles (postgresql-schema.md §3.1; DBD-69).
-- One row per REGISTERED identity. The username is unique among registered
-- accounts, compared through `username_normalized`, an application-computed key
-- (NFKC-normalized, locale-independently case-folded; PostgreSQL lower() alone is
-- not used). The stored `username` is NFC. Guests are not in this table.

CREATE TABLE profiles.user_profiles (
  user_id                          bigint      NOT NULL,
  identity_kind                    text        NOT NULL DEFAULT 'registered',
  username                         text        NOT NULL,
  username_normalized              text        NOT NULL,
  -- No database default: the default for new accounts is OD-14, supplied by the application.
  visibility_mode                  text        NOT NULL,
  saved_user_notifications_enabled boolean     NOT NULL DEFAULT false,
  enhancement_preferences          jsonb       NOT NULL DEFAULT '{}',
  created_at                       timestamptz NOT NULL DEFAULT now(),
  updated_at                       timestamptz NOT NULL DEFAULT now(),
  row_version                      integer     NOT NULL DEFAULT 1,
  CONSTRAINT pk_user_profiles PRIMARY KEY (user_id),
  CONSTRAINT fk_user_profiles_user FOREIGN KEY (user_id, identity_kind)
    REFERENCES identity.users (user_id, identity_kind),
  CONSTRAINT uq_user_profiles_username_normalized UNIQUE (username_normalized),
  CONSTRAINT ck_user_profiles_kind CHECK (identity_kind = 'registered'),
  CONSTRAINT ck_user_profiles_username CHECK (
    char_length(username) BETWEEN 3 AND 20 AND char_length(username_normalized) > 0),
  CONSTRAINT ck_user_profiles_visibility CHECK (visibility_mode IN ('online', 'invisible')),
  CONSTRAINT ck_user_profiles_enhancement_object CHECK (jsonb_typeof(enhancement_preferences) = 'object')
);

GRANT SELECT, INSERT, UPDATE, DELETE ON profiles.user_profiles TO jingle_application;
GRANT SELECT ON profiles.user_profiles TO jingle_readonly;
