/**
 * E-mail address rules (AD-25, DBD-35, DBD-70).
 *
 * Only basic syntax is validated; the address is stored UNVERIFIED and never proves
 * ownership. Uniqueness uses `lower(btrim(address))` (DBD-35): dots and "+" tags are kept.
 * The database check `ck_credentials_email_normalized` recomputes that rule with
 * PostgreSQL's lower(), whose result for non-ASCII text depends on the database
 * locale, so the initial release accepts ASCII addresses only: the application and
 * the database then always agree.
 */
export const EMAIL_MAX = 254;

const LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export type EmailProblem = 'required' | 'invalid' | 'too_long';

export function validateEmail(
  raw: string,
):
  | { readonly ok: true; readonly address: string; readonly normalized: string }
  | { readonly ok: false; readonly problem: EmailProblem } {
  const address = raw.trim();
  if (address === '') return { ok: false, problem: 'required' };
  if (address.length > EMAIL_MAX) return { ok: false, problem: 'too_long' };
  const at = address.lastIndexOf('@');
  if (at < 1 || at !== address.indexOf('@')) return { ok: false, problem: 'invalid' };
  const local = address.slice(0, at);
  const domain = address.slice(at + 1);
  if (local.length > 64 || !LOCAL.test(local)) return { ok: false, problem: 'invalid' };
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return { ok: false, problem: 'invalid' };
  return { ok: true, address, normalized: normalizeEmail(address) };
}

/** DBD-35: trim and lowercase. Dots and "+" tags are not removed. */
export const normalizeEmail = (address: string): string => address.trim().toLowerCase();
