/**
 * Profile & Preferences service (Phase 4, task 4.1): GetProfile, UpdateProfile, SetVisibility,
 * UpdateNotificationPreferences. Registered users only: a guest's equivalents live in the guest's
 * browser session and are never stored on the server (AD-15; user-profile.md §3.1).
 *
 * Every change is one transaction: the row, the `row_version`, and the outbox event
 * (`profile.updated` or `visibility.changed`). Nothing else ever writes these tables.
 */
import type { DurableStore, Queryable } from '../../infra/durable/durable-store.js';
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import { writeOutboxEvent } from '../../infra/outbox/outbox-writer.js';
import {
  DEFAULT_MATCHMAKING_PREFERENCES,
  enhancementsFromStored,
  validateEnhancements,
  validateKeywords,
  validateMatchmaking,
  ValidationError,
  type EnhancementPreferences,
  type MatchmakingPreferences,
  type VisibilityMode,
} from './validation.js';

export interface OwnProfile {
  readonly username: string;
  readonly visibility: VisibilityMode;
  readonly notifications: { readonly savedUserOnline: boolean };
  readonly enhancements: EnhancementPreferences;
  readonly matchmaking: MatchmakingPreferences;
  readonly keywords: readonly string[];
}

export interface ProfilePatch {
  readonly enhancements?: unknown;
  readonly matchmaking?: unknown;
  readonly keywords?: unknown;
}

export type ProfileField = 'enhancement' | 'matchmaking' | 'keywords' | 'notifications';

interface ProfileRow {
  username: string;
  visibility_mode: VisibilityMode;
  saved_user_notifications_enabled: boolean;
  enhancement_preferences: unknown;
}
interface MatchRow {
  gender_preference: 'female' | 'male' | 'any';
  languages: string[];
  geography_mode: 'all' | 'continents';
  continents: string[];
  deselected_countries: string[];
}

export async function readOwnProfile(
  db: Queryable,
  userId: number,
  defaultIntensity?: number,
): Promise<OwnProfile | null> {
  const profile = (
    await db.query<ProfileRow>(
      `SELECT username, visibility_mode, saved_user_notifications_enabled, enhancement_preferences
         FROM profiles.user_profiles WHERE user_id = $1`,
      [userId],
    )
  ).rows[0];
  if (!profile) return null;
  const match = (
    await db.query<MatchRow>(
      `SELECT gender_preference, languages, geography_mode, continents, deselected_countries
         FROM profiles.matchmaking_preferences WHERE user_id = $1`,
      [userId],
    )
  ).rows[0];
  const keywords = (
    await db.query<{ keyword_display: string }>(
      'SELECT keyword_display FROM profiles.user_keywords WHERE user_id = $1 ORDER BY created_at, keyword_normalized',
      [userId],
    )
  ).rows;
  const matchmaking: MatchmakingPreferences = match
    ? {
        genderPreference: match.gender_preference,
        languages: match.languages,
        geography:
          match.geography_mode === 'all'
            ? { mode: 'all' }
            : { mode: 'continents', continents: match.continents, deselectedCountries: match.deselected_countries },
      }
    : DEFAULT_MATCHMAKING_PREFERENCES;
  return {
    username: profile.username,
    visibility: profile.visibility_mode,
    notifications: { savedUserOnline: profile.saved_user_notifications_enabled },
    enhancements: enhancementsFromStored(profile.enhancement_preferences, defaultIntensity),
    matchmaking,
    keywords: keywords.map((k) => k.keyword_display),
  };
}

/** Too many keyword updates in a short time (OD-32). The caller answers 429. */
export class KeywordRateLimitedError extends Error {
  override readonly name = 'KeywordRateLimitedError';
  constructor() {
    super('too many keyword updates');
  }
}

/** [provisional] The owner approved a rate limit on keyword updates (OD-32) without a number. */
export const KEYWORD_UPDATES_PER_10_MIN = 20;

export function createProfileService(deps: {
  readonly durable: DurableStore;
  /** For the keyword-update rate limit. Without it no limit is applied (unit tests only). */
  readonly ephemeral?: Pick<EphemeralStore, 'incr'>;
  readonly keywordUpdatesPer10Min?: number;
  readonly wakeOutbox?: () => Promise<void>;
  /** Configured provisional default (OD-23) for a profile with no stored preference. */
  readonly defaultIntensity?: number;
}) {
  const { durable } = deps;
  const wake = async (): Promise<void> => {
    try {
      await deps.wakeOutbox?.();
    } catch {
      /* a hint only: dispatchers poll */
    }
  };

  async function emitUpdated(tx: Queryable, userId: number, fields: ProfileField[]): Promise<void> {
    await writeOutboxEvent(tx, {
      aggregateType: 'user',
      aggregateId: String(userId),
      eventType: 'profile.updated',
      payload: { user_id: String(userId), fields },
    });
  }

  return {
    getProfile: (userId: number): Promise<OwnProfile | null> => readOwnProfile(durable, userId, deps.defaultIntensity),

    /**
     * UpdateProfile: any subset of enhancement preferences, matchmaking preferences and keywords.
     * Everything is validated BEFORE anything is written; the write is atomic, so a rejected
     * patch changes nothing. Keywords are replaced as a whole list.
     */
    async updateProfile(userId: number, patch: ProfilePatch): Promise<OwnProfile> {
      const fields: ProfileField[] = [];
      if (patch.keywords !== undefined && deps.ephemeral) {
        // Counted per attempt, before validation, so a flood of invalid lists is limited too.
        const used = await deps.ephemeral.incr(`rate_limit:keywords:10m:${userId}`, 10 * 60_000);
        if (used > (deps.keywordUpdatesPer10Min ?? KEYWORD_UPDATES_PER_10_MIN)) throw new KeywordRateLimitedError();
      }
      const enhancements = patch.enhancements === undefined ? undefined : validateEnhancements(patch.enhancements);
      const matchmaking = patch.matchmaking === undefined ? undefined : validateMatchmaking(patch.matchmaking);
      const keywords = patch.keywords === undefined ? undefined : validateKeywords(patch.keywords);
      if (enhancements) fields.push('enhancement');
      if (matchmaking) fields.push('matchmaking');
      if (keywords) fields.push('keywords');
      if (fields.length === 0) throw new ValidationError({ patch: 'required' });

      await durable.transaction(async (tx) => {
        // Lock the profile row: concurrent updates serialize, so the keyword list and the version stay consistent.
        const locked = await tx.query('SELECT 1 FROM profiles.user_profiles WHERE user_id = $1 FOR UPDATE', [userId]);
        if (locked.rowCount === 0) throw new ValidationError({ profile: 'invalid' });
        if (enhancements) {
          await tx.query(
            `UPDATE profiles.user_profiles
                SET enhancement_preferences = $2::jsonb, updated_at = now(), row_version = row_version + 1
              WHERE user_id = $1`,
            [userId, JSON.stringify(enhancements)],
          );
        }
        if (matchmaking) {
          const geo = matchmaking.geography;
          await tx.query(
            `INSERT INTO profiles.matchmaking_preferences
               (user_id, gender_preference, languages, geography_mode, continents, deselected_countries)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (user_id) DO UPDATE
               SET gender_preference = EXCLUDED.gender_preference, languages = EXCLUDED.languages,
                   geography_mode = EXCLUDED.geography_mode, continents = EXCLUDED.continents,
                   deselected_countries = EXCLUDED.deselected_countries,
                   updated_at = now(), row_version = profiles.matchmaking_preferences.row_version + 1`,
            [
              userId,
              matchmaking.genderPreference,
              [...matchmaking.languages],
              geo.mode,
              geo.mode === 'all' ? [] : [...geo.continents],
              geo.mode === 'all' ? [] : [...geo.deselectedCountries],
            ],
          );
        }
        if (keywords) {
          await tx.query('DELETE FROM profiles.user_keywords WHERE user_id = $1', [userId]);
          for (const k of keywords) {
            await tx.query(
              'INSERT INTO profiles.user_keywords (user_id, keyword_normalized, keyword_display) VALUES ($1, $2, $3)',
              [userId, k.key, k.display],
            );
          }
        }
        await emitUpdated(tx, userId, fields);
      });
      await wake();
      const fresh = await readOwnProfile(durable, userId, deps.defaultIntensity);
      if (!fresh) throw new ValidationError({ profile: 'invalid' });
      return fresh;
    },

    /**
     * SetVisibility (Online or Invisible only). Idempotent: setting the current value writes
     * nothing and publishes nothing. The default for new accounts is `invisible` (OD-14, decided).
     */
    async setVisibility(userId: number, mode: VisibilityMode): Promise<{ readonly changed: boolean }> {
      const changed = await durable.transaction(async (tx) => {
        const result = await tx.query(
          `UPDATE profiles.user_profiles
              SET visibility_mode = $2, updated_at = now(), row_version = row_version + 1
            WHERE user_id = $1 AND visibility_mode <> $2`,
          [userId, mode],
        );
        if ((result.rowCount ?? 0) === 0) return false;
        await writeOutboxEvent(tx, {
          aggregateType: 'user',
          aggregateId: String(userId),
          eventType: 'visibility.changed',
          payload: { user_id: String(userId), visibility_mode: mode },
        });
        return true;
      });
      if (changed) await wake();
      return { changed };
    },

    /**
     * UpdateNotificationPreferences: the GLOBAL in-app opt-in for "a saved user comes online"
     * (OD-15 decided: in-app only; the per-entry opt-in lives on the saved entry). Off by default.
     */
    async updateNotificationPreferences(userId: number, prefs: { readonly savedUserOnline: boolean }): Promise<void> {
      await durable.transaction(async (tx) => {
        const result = await tx.query(
          `UPDATE profiles.user_profiles
              SET saved_user_notifications_enabled = $2, updated_at = now(), row_version = row_version + 1
            WHERE user_id = $1 AND saved_user_notifications_enabled <> $2`,
          [userId, prefs.savedUserOnline],
        );
        if ((result.rowCount ?? 0) > 0) await emitUpdated(tx, userId, ['notifications']);
      });
      await wake();
    },
  };
}

export type ProfileService = ReturnType<typeof createProfileService>;

/** Registered users with exactly this username (compared as registration compares it). Staff search only. */
export async function findUserIdsByUsername(db: Queryable, usernameKey: string): Promise<readonly number[]> {
  const rows = (
    await db.query<{ user_id: string }>('SELECT user_id FROM profiles.user_profiles WHERE username_normalized = $1', [
      usernameKey,
    ])
  ).rows;
  return rows.map((r) => Number(r.user_id));
}
