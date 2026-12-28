/**
 * Scanner for internal identifiers in anything a client can see (HTTP bodies and headers, WebSocket frames, rendered text,
 * log lines). What is INTERNAL and must never leave the server:
 *   - an ARIL ID (`ARIL` and eight digits) of any identity, and any seeded ARIL ID given to the scanner;
 *   - a numeric user id: a JSON key named user_id, userId, owner_id, aril_id or arilId, and, when the seeded numbers are
 *     given, a seeded user id appearing as the value of any key whose name contains "user", "aril" or "owner";
 *   - token hashes, password hashes and database column names that carry them.
 * What is PERMITTED to be visible: the public username, opaque per-viewer references (`ref`), call ids and match ids (random
 * UUIDs that identify one call, not a person), page-session ids chosen by the browser, and the viewer's own CSRF token.
 */
export interface Seeded {
  readonly arilIds: readonly string[];
  readonly userIds: readonly number[];
}

export interface Leak {
  readonly kind: string;
  readonly sample: string;
}

const STATIC_PATTERNS: readonly [string, RegExp][] = [
  ['aril-id', /ARIL\d{8}/],
  ['internal-id-key', /"(?:user_?id|owner_?id|aril_?id)"\s*:/i],
  ['hash', /token_?hash|password_?hash|\$argon2/i],
];

export function findLeaks(text: string, seeded: Seeded = { arilIds: [], userIds: [] }): Leak[] {
  const leaks: Leak[] = [];
  for (const [kind, pattern] of STATIC_PATTERNS) {
    const match = pattern.exec(text);
    if (match) leaks.push({ kind, sample: match[0] });
  }
  for (const id of seeded.arilIds) if (text.includes(id)) leaks.push({ kind: 'seeded-aril-id', sample: id });
  // A seeded numeric id as the value of a key that names a person: `"...user...": 17`, `"...aril...": 17`, `"owner": 17`.
  for (const id of seeded.userIds) {
    const pattern = new RegExp(`"[A-Za-z_]*(?:user|aril|owner)[A-Za-z_]*"\\s*:\\s*"?${id}"?(?![0-9])`, 'i');
    const match = pattern.exec(text);
    if (match) leaks.push({ kind: 'seeded-user-id', sample: match[0] });
  }
  return leaks;
}
