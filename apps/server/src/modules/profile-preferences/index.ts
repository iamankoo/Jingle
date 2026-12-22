/**
 * Profile & Preferences: layer 2 module (public interface only; AD-02).
 *
 * Phase 3: creating the profile row (the username) inside the registration transaction.
 * Phase 4: GetProfile, UpdateProfile, SetVisibility, UpdateNotificationPreferences, the public
 * projection and the purge of the module's personal data.
 * Other modules may import this file and nothing else inside this directory.
 */
import type { Queryable } from '../../infra/durable/durable-store.js';
import type { ModuleDescriptor } from '../module.js';

export const profilePreferencesModule: ModuleDescriptor = {
  name: 'profile-preferences',
  layer: 2,
};

/**
 * OD-14 (decided for Phase 4, recommended default): a new account is `invisible`. Nobody sees
 * the user online unless they choose to be visible. Revisited with Phase 5 (presence).
 */
export const DEFAULT_VISIBILITY_MODE = 'invisible' as const;

export interface NewProfile {
  readonly userId: number;
  /** NFC display name, validated by Identity & Access (DBD-69). */
  readonly username: string;
  /** NFKC + case-folded comparison key; the unique index `uq_user_profiles_username_normalized` decides conflicts. */
  readonly usernameKey: string;
}

/**
 * Creates the profile of a registered identity in the caller's transaction. A username that is
 * already taken raises the unique violation `uq_user_profiles_username_normalized`, which the
 * registration maps to "choose another username" and rolls everything back.
 */
export async function createProfile(tx: Queryable, profile: NewProfile): Promise<void> {
  await tx.query(
    `INSERT INTO profiles.user_profiles (user_id, username, username_normalized, visibility_mode)
     VALUES ($1, $2, $3, $4)`,
    [profile.userId, profile.username, profile.usernameKey, DEFAULT_VISIBILITY_MODE],
  );
}

/** The username of a registered user, or null (no profile, or not registered). */
export async function getUsername(db: Queryable, userId: number): Promise<string | null> {
  const result = await db.query<{ username: string }>(
    'SELECT username FROM profiles.user_profiles WHERE user_id = $1',
    [userId],
  );
  return result.rows[0]?.username ?? null;
}

/** Usernames of registered users, for composing lists (saved users, blocked users). Missing ids are absent. */
export async function getUsernames(db: Queryable, userIds: readonly number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (userIds.length === 0) return out;
  const rows = (
    await db.query<{ user_id: string; username: string }>(
      'SELECT user_id, username FROM profiles.user_profiles WHERE user_id = ANY($1::bigint[])',
      [userIds],
    )
  ).rows;
  for (const r of rows) out.set(Number(r.user_id), r.username);
  return out;
}

/** The stored visibility mode of a registered user; null when there is no profile (guests, purged users). */
export async function readVisibility(db: Queryable, userId: number): Promise<'online' | 'invisible' | null> {
  const r = await db.query<{ visibility_mode: 'online' | 'invisible' }>(
    'SELECT visibility_mode FROM profiles.user_profiles WHERE user_id = $1',
    [userId],
  );
  return r.rows[0]?.visibility_mode ?? null;
}

/** The users, among `userIds`, who switched on the global saved-user online notification (OD-15). */
export async function usersWithSavedNotifications(db: Queryable, userIds: readonly number[]): Promise<Set<number>> {
  if (userIds.length === 0) return new Set();
  const rows = (
    await db.query<{ user_id: string }>(
      'SELECT user_id FROM profiles.user_profiles WHERE user_id = ANY($1::bigint[]) AND saved_user_notifications_enabled',
      [userIds],
    )
  ).rows;
  return new Set(rows.map((r) => Number(r.user_id)));
}

/**
 * Deletes everything this module holds about a user (the purge, OD-19; data-lifecycle.md §6.3).
 * Runs in the purge transaction. Idempotent.
 */
export async function purgeUserData(tx: Queryable, userId: number): Promise<void> {
  await tx.query('DELETE FROM profiles.user_keywords WHERE user_id = $1', [userId]);
  await tx.query('DELETE FROM profiles.matchmaking_preferences WHERE user_id = $1', [userId]);
  await tx.query('DELETE FROM profiles.user_profiles WHERE user_id = $1', [userId]);
}

export {
  createProfileService,
  KeywordRateLimitedError,
  KEYWORD_UPDATES_PER_10_MIN,
  readOwnProfile,
  type OwnProfile,
  type ProfilePatch,
  type ProfileService,
} from './service.js';
export { toPublicProfile, type PublicProfile } from './public-profile.js';
export {
  DEFAULT_ENHANCEMENT_PREFERENCES,
  DEFAULT_MATCHMAKING_PREFERENCES,
  isVisibilityMode,
  keywordKey,
  KEYWORD_MAX_COUNT,
  KEYWORD_MAX_LENGTH,
  validateEnhancements,
  validateKeywords,
  validateMatchmaking,
  ValidationError,
  type EnhancementPreferences,
  type GenderPreference,
  type MatchmakingPreferences,
  type VisibilityMode,
} from './validation.js';
export { findUserIdsByUsername } from './service.js';
