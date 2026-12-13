import { describe, expect, it } from 'vitest';
import {
  createKeyedHash,
  csrfMatches,
  csrfTokenFor,
  generateSessionToken,
  hashSessionToken,
  parseSessionToken,
} from './tokens.js';

describe('session tokens', () => {
  it('carry 32 random bytes and a kind prefix', () => {
    for (const [kind, prefix] of [
      ['anonymous', 'a.'],
      ['guest', 'g.'],
      ['registered', 'r.'],
    ] as const) {
      const token = generateSessionToken(kind);
      expect(token.startsWith(prefix)).toBe(true);
      expect(Buffer.from(token.slice(2), 'base64url')).toHaveLength(32);
      expect(parseSessionToken(token)).toEqual({ kind, token });
    }
  });

  it('never repeat', () => {
    const seen = new Set(Array.from({ length: 2_000 }, () => generateSessionToken('registered')));
    expect(seen.size).toBe(2_000);
  });

  it('are parsed strictly', () => {
    for (const bad of [
      undefined,
      '',
      'a.',
      'x.' + 'A'.repeat(43),
      'a.' + 'A'.repeat(42),
      'a.' + 'A'.repeat(44),
      'a.' + '!'.repeat(43),
      'A'.repeat(45),
    ]) {
      expect(parseSessionToken(bad), String(bad)).toBeNull();
    }
  });

  it('are stored only as a SHA-256 hash (32 bytes) that does not contain the token', () => {
    const token = generateSessionToken('guest');
    const hash = hashSessionToken(token);
    expect(hash).toHaveLength(32);
    expect(hash.equals(hashSessionToken(token))).toBe(true);
    expect(hash.toString('base64url')).not.toContain(token.slice(2, 12));
  });
});

describe('CSRF token', () => {
  it('is derived from the session token, differs per session, and cannot be computed from the stored hash', () => {
    const a = generateSessionToken('registered');
    const b = generateSessionToken('registered');
    expect(csrfTokenFor(a)).toBe(csrfTokenFor(a));
    expect(csrfTokenFor(a)).not.toBe(csrfTokenFor(b));
    expect(csrfTokenFor(a)).not.toBe(hashSessionToken(a).toString('base64url'));
  });

  it('matches only the exact value', () => {
    const token = generateSessionToken('anonymous');
    expect(csrfMatches(token, csrfTokenFor(token))).toBe(true);
    expect(csrfMatches(token, undefined)).toBe(false);
    expect(csrfMatches(token, '')).toBe(false);
    expect(csrfMatches(token, `${csrfTokenFor(token)}x`)).toBe(false);
    expect(csrfMatches(token, csrfTokenFor(generateSessionToken('anonymous')))).toBe(false);
  });
});

describe('keyed hash (DBD-54)', () => {
  const keyed = createKeyedHash('0123456789abcdef-secret');
  it('is stable, label-separated and key-dependent', () => {
    expect(keyed('src', '203.0.113.9')).toBe(keyed('src', '203.0.113.9'));
    expect(keyed('src', 'x')).not.toBe(keyed('acct', 'x'));
    expect(keyed('src', 'x')).not.toBe(createKeyedHash('another-secret-value-123')('src', 'x'));
  });
  it('does not reveal its input', () => {
    expect(keyed('src', '203.0.113.9')).not.toContain('203');
    expect(keyed('acct', 'someone@example.com')).not.toContain('someone');
  });
  it('refuses a weak secret', () => {
    expect(() => createKeyedHash('short')).toThrow();
  });
});
