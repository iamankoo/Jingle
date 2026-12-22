/**
 * Identity & Access (incl. ARIL Allocator): layer 1 module shell (Phase 1, task 1.2.1).
 *
 * Public interface only. Business logic arrives in the phase that owns this
 * module (Phases.md). Other modules may import this file and nothing else
 * inside this directory (tools/check-boundaries.mjs).
 */
import type { ModuleDescriptor } from '../module.js';

export const identityAccessModule: ModuleDescriptor = {
  name: 'identity-access',
  layer: 1,
};

export {
  ARIL_COUNTER_MAX,
  ARIL_FIRST_ORDINARY,
  ARIL_RESERVED_IDS,
  ARIL_RESERVED_MAX,
  checkReservedIds,
  extendCeilingIfNeeded,
  formatArilNumeric,
  isReservedArilNumber,
  needsExtension,
  nextCeiling,
  readCeilingState,
  restoredHighWaterMark,
  ReservedArilIntegrityError,
  type ArilReservation,
  type CeilingState,
  type RestoreSources,
  type ExtensionOutcome,
} from './aril-ceiling.js';

// ---- Phase 3: identity, sessions, references (authentication.md, identity-and-aril-id.md)
export { encodeAril, remainingNumericCapacity } from './aril.js';
export { ArilRangeExhaustedError, IdentityError, type IdentityErrorCode } from './errors.js';
export { normalizeEmail, validateEmail } from './email.js';
export { checkPassword, PASSWORD_MAX, PASSWORD_MIN, withinPasswordLimit } from './password-policy.js';
export { createArgon2Hasher, type Argon2Settings, type PasswordHasher } from './passwords.js';
export { policyFromConfig, type IdentityPolicy } from './policy.js';
export {
  createReferenceService,
  newDurableReference,
  REFERENCE_SCOPES,
  type ReferenceScope,
  type ReferenceService,
} from './references.js';
export { sessionKey as sessionCacheKey, type ResolvedSession } from './session-store.js';
export {
  createIdentityService,
  type ConfirmAgeResult,
  type IdentityDeps,
  type AccountTransitionHooks,
  type IdentityService,
  type Issued,
  type RegisterInput,
  type RegistrationHook,
  type RegistrationHookContext,
} from './identity-service.js';
export { retireGuest, sweepEndedSessions, sweepExpiredGuests, type GuestRetiredHook } from './guests.js';

// ---- Phase 4: account state transitions, identity facts for other modules
export {
  beginDeletion,
  completePurge,
  endDeletion,
  findPurgeDue,
  guestUsernames,
  identityFacts,
  RECOVERY_PERIOD_DAYS,
  revokeAllSessions,
  findStaffSubject,
  restoreByStaff,
  deleteByStaff,
  countIdentities,
  registrationsByBucket,
  type TrendBucket,
  staffIdentities,
  type StaffIdentity,
  type StaffTransitionHooks,
  type IdentityFacts,
  type RevokedSession,
} from './account-state.js';
export { backoffDelayS, type SourceId } from './throttle.js';
export { csrfMatches, createKeyedHash, parseSessionToken, type KeyedHash, type SessionKind } from './tokens.js';
export { normalizeUsernameDisplay, USERNAME_MAX, USERNAME_MIN, usernameKey, validateUsername } from './username.js';
