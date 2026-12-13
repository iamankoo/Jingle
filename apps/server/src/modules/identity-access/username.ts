/**
 * Usernames (owner decision DBD-69, OD-03).
 *
 *  - Stored and displayed form: NFC, leading/trailing whitespace trimmed and internal
 *    whitespace runs collapsed to one space, BEFORE validation.
 *  - 3 to 20 characters (Unicode code points).
 *  - Allowed: Unicode letters, combining marks and numbers, space, `_`, `-` and `.`.
 *    Derived rule (not in the decision, flagged to the owner): at least one letter or
 *    number, so a name cannot be only punctuation or marks.
 *  - Uniqueness key among registered accounts: NFKC-normalized and locale-independently
 *    case-folded in the application (PostgreSQL lower() alone is NOT used).
 *    JavaScript has no case-fold primitive, so the fold is `toUpperCase().toLowerCase()`,
 *    which is locale-independent (no `toLocale…`) and approximates full Unicode case
 *    folding (ß and ss, final and medial sigma, long s via NFKC all converge).
 *    Visually confusable names (homoglyphs across scripts) are NOT detected: accepted gap.
 *  - Guest usernames are validated the same way but are neither unique nor reserved.
 */
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;

export type UsernameProblem = 'required' | 'too_short' | 'too_long' | 'invalid_characters';

/** Trims, collapses whitespace, applies NFC. Never throws. */
export function normalizeUsernameDisplay(raw: string): string {
  return raw.replace(/\s+/gu, ' ').normalize('NFC').replace(/\s+/gu, ' ').trim();
}

const ALLOWED = /^[\p{L}\p{M}\p{N} _.-]+$/u;
const HAS_LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;

export const codePointLength = (value: string): number => [...value].length;

export function validateUsername(
  raw: string,
):
  | { readonly ok: true; readonly display: string; readonly key: string }
  | { readonly ok: false; readonly problem: UsernameProblem } {
  const display = normalizeUsernameDisplay(raw);
  if (display === '') return { ok: false, problem: 'required' };
  const length = codePointLength(display);
  if (length < USERNAME_MIN) return { ok: false, problem: 'too_short' };
  if (length > USERNAME_MAX) return { ok: false, problem: 'too_long' };
  if (!ALLOWED.test(display) || !HAS_LETTER_OR_NUMBER.test(display))
    return { ok: false, problem: 'invalid_characters' };
  return { ok: true, display, key: usernameKey(display) };
}

/** The comparison key behind the unique index on `profiles.user_profiles.username_normalized`. */
export function usernameKey(display: string): string {
  return display.normalize('NFKC').toUpperCase().toLowerCase().normalize('NFKC');
}
