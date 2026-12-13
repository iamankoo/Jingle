import { describe, expect, it } from 'vitest';
import { COMMON_PASSWORDS_TEXT } from './common-passwords.js';
import { checkPassword, PASSWORD_MAX, PASSWORD_MIN, withinPasswordLimit } from './password-policy.js';

const problem = (p: string) => {
  const r = checkPassword(p);
  return r.ok ? null : r.problem;
};

describe('password policy (DBD-70)', () => {
  it('requires 10 to 128 Unicode code points', () => {
    expect(PASSWORD_MIN).toBe(10);
    expect(PASSWORD_MAX).toBe(128);
    expect(problem('aB3$eF7!k')).toBe('too_short'); // 9
    expect(problem('aB3$eF7!kL')).toBeNull(); // 10
    expect(problem(`xQ7!${'z'.repeat(124)}`)).toBeNull(); // 128
    expect(problem(`xQ7!${'z'.repeat(125)}`)).toBe('too_long'); // 129
  });

  it('counts code points, not UTF-16 units or bytes', () => {
    expect(problem('😀'.repeat(10))).toBeNull(); // 10 code points, 20 units, 40 bytes
    expect(problem('😀'.repeat(9))).toBe('too_short');
    expect(problem('😀'.repeat(128))).toBeNull();
    expect(problem('😀'.repeat(129))).toBe('too_long');
  });

  it('has no composition rules', () => {
    expect(problem('quietlowercasephrase')).toBeNull(); // letters only
    expect(problem('xkxkxkxkxk')).toBeNull(); // one repeated character
    expect(problem('7402918365')).toBeNull(); // digits only
  });

  it('is not trimmed or normalized: spaces count and decide the length', () => {
    expect(problem('         a')).toBeNull(); // 10 characters including leading spaces
    expect(problem('a        ')).toBe('too_short'); // 9
  });

  it('refuses common passwords from the bundled list, case-insensitively', () => {
    const listed = COMMON_PASSWORDS_TEXT.split('\n').find((p) => p.length >= 10) as string;
    expect(problem(listed)).toBe('common');
    expect(problem(listed.toUpperCase())).toBe('common');
    expect(problem('1234567890')).toBe('common');
    expect(problem('qwertyuiop')).toBe('common');
  });

  it('the bundled list holds only entries the length rule would accept, lowercase and unique', () => {
    const entries = COMMON_PASSWORDS_TEXT.split('\n');
    expect(entries.length).toBeGreaterThan(5_000);
    expect(new Set(entries).size).toBe(entries.length);
    for (const e of entries) {
      expect([...e].length).toBeGreaterThanOrEqual(PASSWORD_MIN);
      expect(e).toBe(e.toLowerCase());
    }
  });

  it('bounds the work for hostile input without scanning it', () => {
    expect(withinPasswordLimit('a'.repeat(128))).toBe(true);
    expect(withinPasswordLimit('a'.repeat(129))).toBe(false);
    expect(withinPasswordLimit('a'.repeat(1_000_000))).toBe(false);
    expect(problem('a'.repeat(1_000_000))).toBe('too_long');
  });
});
