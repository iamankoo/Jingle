/**
 * Session tokens, CSRF tokens and keyed hashing (techstack.md §7.2; AD-19).
 *
 * A session token is 32 cryptographically random bytes, base64url, with a one-letter
 * kind prefix (`a.` anonymous, `g.` guest, `r.` registered) so a lookup touches exactly
 * one store. The prefix is not secret and adds no entropy. Only SHA-256(token) is ever
 * stored. The CSRF token of a session is derived from the raw token, so it needs no
 * extra storage, cannot be derived from the stored hash, and changes whenever the
 * session token rotates.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export type SessionKind = 'anonymous' | 'guest' | 'registered';

const PREFIX: Readonly<Record<SessionKind, string>> = { anonymous: 'a', guest: 'g', registered: 'r' };
const TOKEN_RE = /^([agr])\.([A-Za-z0-9_-]{43})$/;

export function generateSessionToken(kind: SessionKind): string {
  return `${PREFIX[kind]}.${randomBytes(32).toString('base64url')}`;
}

export function parseSessionToken(
  value: string | undefined,
): { readonly kind: SessionKind; readonly token: string } | null {
  if (value === undefined) return null;
  const match = TOKEN_RE.exec(value);
  if (!match) return null;
  const kind = match[1] === 'a' ? 'anonymous' : match[1] === 'g' ? 'guest' : 'registered';
  return { kind, token: value };
}

export const hashSessionToken = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest();

export const csrfTokenFor = (token: string): string =>
  createHash('sha256').update('jingle-csrf-v1:', 'utf8').update(token, 'utf8').digest('base64url');

export function csrfMatches(token: string, presented: string | undefined): boolean {
  if (presented === undefined) return false;
  const expected = Buffer.from(csrfTokenFor(token));
  const actual = Buffer.from(presented);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** HMAC-SHA256 key-hashing for Valkey key names (DBD-54): no raw IP address or e-mail address is ever a key. */
export type KeyedHash = (label: string, value: string) => string;

export function createKeyedHash(secret: string): KeyedHash {
  if (secret.length < 16) throw new Error('the keyed-hash secret is too short');
  return (label, value) =>
    createHmac('sha256', secret).update(label, 'utf8').update('\u0000').update(value, 'utf8').digest('base64url');
}
