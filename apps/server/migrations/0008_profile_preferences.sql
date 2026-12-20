-- 0008: profiles.matchmaking_preferences and profiles.user_keywords
-- (postgresql-schema.md §3.3, §3.4). Phase 4.
-- profiles.user_attributes is NOT created: OD-04 and OD-05 are decided as "own gender, languages
-- and country are not collected" until Phase 6 defines a purpose (Phases.md Phase 4 decisions).
-- These tables hold what a user WANTS to find (search preferences), never what they ARE.

CREATE TABLE profiles.matchmaking_preferences (
  user_id             bigint      NOT NULL,
  identity_kind       text        NOT NULL DEFAULT 'registered',
  gender_preference   text        NOT NULL,
  languages           text[]      NOT NULL DEFAULT '{}',
  geography_mode      text        NOT NULL,
  continents          text[]      NOT NULL DEFAULT '{}',
  deselected_countries text[]     NOT NULL DEFAULT '{}',
  updated_at          timestamptz NOT NULL DEFAULT now(),
  row_version         integer     NOT NULL DEFAULT 1,
  CONSTRAINT pk_matchmaking_preferences PRIMARY KEY (user_id),
  CONSTRAINT fk_matchmaking_preferences_user FOREIGN KEY (user_id, identity_kind)
    REFERENCES identity.users (user_id, identity_kind),
  CONSTRAINT ck_matchmaking_preferences_kind CHECK (identity_kind = 'registered'),
  CONSTRAINT ck_matchmaking_preferences_gender CHECK (gender_preference IN ('female', 'male', 'any')),
  CONSTRAINT ck_matchmaking_preferences_geography CHECK (
    (geography_mode = 'all' AND cardinality(continents) = 0 AND cardinality(deselected_countries) = 0)
    OR (geography_mode = 'continents' AND cardinality(continents) BETWEEN 1 AND 3)),
  CONSTRAINT ck_matchmaking_preferences_no_nulls CHECK (
    array_position(languages, NULL) IS NULL AND array_position(continents, NULL) IS NULL
    AND array_position(deselected_countries, NULL) IS NULL)
);

CREATE TABLE profiles.user_keywords (
  user_id            bigint      NOT NULL,
  identity_kind      text        NOT NULL DEFAULT 'registered',
  keyword_normalized text        NOT NULL,
  keyword_display    text        NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_user_keywords PRIMARY KEY (user_id, keyword_normalized),
  CONSTRAINT fk_user_keywords_user FOREIGN KEY (user_id, identity_kind)
    REFERENCES identity.users (user_id, identity_kind),
  CONSTRAINT ck_user_keywords_kind CHECK (identity_kind = 'registered'),
  CONSTRAINT ck_user_keywords_value CHECK (char_length(keyword_normalized) > 0 AND char_length(keyword_display) > 0)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON profiles.matchmaking_preferences, profiles.user_keywords
  TO jingle_application;
GRANT SELECT ON profiles.matchmaking_preferences, profiles.user_keywords TO jingle_readonly;
