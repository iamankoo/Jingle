/**
 * Password policy (owner decision DBD-70, OD-21): 10 to 128 Unicode code points, no
 * composition rules, a locally bundled common-password list. Passwords are never
 * normalized or trimmed (the exact characters typed are hashed).
 */
import { COMMON_PASSWORDS_TEXT } from './common-passwords.js';

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

export type PasswordProblem = 'too_short' | 'too_long' | 'common';

let common: ReadonlySet<string> | undefined;
const commonPasswords = (): ReadonlySet<string> => (common ??= new Set(COMMON_PASSWORDS_TEXT.split('\n')));

export const passwordLength = (password: string): number => [...password].length;

/** Login and confirmation may skip the common-list test, but never the length cap (it bounds hashing work). */
export const withinPasswordLimit = (password: string): boolean =>
  password.length <= PASSWORD_MAX * 2 && passwordLength(password) <= PASSWORD_MAX;

export function checkPassword(
  password: string,
): { readonly ok: true } | { readonly ok: false; readonly problem: PasswordProblem } {
  // Quick bound before counting code points: a code point is at most two UTF-16 units.
  if (password.length > PASSWORD_MAX * 2) return { ok: false, problem: 'too_long' };
  const length = passwordLength(password);
  if (length < PASSWORD_MIN) return { ok: false, problem: 'too_short' };
  if (length > PASSWORD_MAX) return { ok: false, problem: 'too_long' };
  // The list holds lowercase entries; the comparison is case-insensitive and does not alter what is hashed.
  if (commonPasswords().has(password.toLowerCase())) return { ok: false, problem: 'common' };
  return { ok: true };
}
