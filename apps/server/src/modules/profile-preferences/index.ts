/**
 * Profile & Preferences: layer 2 module (public interface only; AD-02).
 *
 * Phase 3 implements only what registration needs: creating the profile row (the username)
 * inside the registration transaction, and reading a registered user's username. The rest of
 * the module (preferences, attributes, keywords) arrives in Phase 4.
 * Other modules may import this file and nothing else inside this directory.
 */
import type { Queryable } from '../../infra/durable/durable-store.js';
import type { ModuleDescriptor } from '../module.js';

export const profilePreferencesModule: ModuleDescriptor = {
  name: 'profile-preferences',
  layer: 2,
};

/**
 * [provisional, OD-14] The default presence mode of a new account is undecided. The most
 * private value is used until the owner decides: nobody sees the user online unless they
 * choose to be visible.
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
