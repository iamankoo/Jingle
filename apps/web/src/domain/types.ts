import { TUNABLES } from '../config';

export type GenderPreference = 'any' | 'female' | 'male';

/** `all` = no geography preference; otherwise 1-3 continents, each with its selected countries. */
export type GeographyPreference =
  | { readonly mode: 'all' }
  | { readonly mode: 'selected'; readonly continents: Readonly<Record<string, readonly string[]>> };

export interface Preferences {
  readonly keywords: readonly string[];
  readonly gender: GenderPreference;
  readonly languages: readonly string[];
  readonly geography: GeographyPreference;
}

export const DEFAULT_PREFERENCES: Preferences = {
  keywords: [],
  gender: 'any',
  languages: [],
  geography: { mode: 'all' },
};

/** Opaque reference to another user: never an ARIL ID (AD-04). */
export interface UserRef {
  readonly ref: string;
  readonly username: string;
}

/** A Recent Users entry. Only a registered partner can be saved; absent means no. */
export interface RecentUser extends UserRef {
  readonly saveable?: boolean;
}

export interface DeletionState {
  /** ISO date until which the account can be restored with the current password. */
  readonly recoverUntil: string;
}

export type Identity =
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'guest'; readonly username: string }
  | { readonly kind: 'registered'; readonly username: string; readonly deletion: DeletionState | null };

export interface SessionInfo {
  readonly ageConfirmed: boolean;
  /** True while the browser's under-18 retry deterrent is active (DBD-71). */
  readonly ageBlocked?: boolean;
  readonly identity: Identity;
}

export type MessageStatus = 'sending' | 'sent' | 'failed';

export interface ChatMessage {
  readonly id: string;
  readonly from: 'me' | 'peer';
  readonly text: string;
  readonly at: number;
  readonly status: MessageStatus;
}

export type NetworkQuality = 'good' | 'fair' | 'poor' | 'reconnecting';

export type Visibility = 'online' | 'invisible';

export interface EnhancementSettings {
  /** Master switch: "disable entirely" (requirement 3.7). */
  readonly enabled: boolean;
  readonly smoothSkin: boolean;
  readonly autoLighting: boolean;
  readonly exposureCorrection: boolean;
  /** Optional beauty mode, off by default. */
  readonly beautyMode: boolean;
  /** 0-100. */
  readonly intensity: number;
}

/** Requirement 3.7: Smooth Skin, lighting and exposure corrections on by default; beauty mode optional. Defaults provisional (OD-23). */
export const DEFAULT_ENHANCEMENTS: EnhancementSettings = {
  enabled: true,
  smoothSkin: true,
  autoLighting: true,
  exposureCorrection: true,
  beautyMode: false,
  intensity: TUNABLES.enhanceIntensity,
};
