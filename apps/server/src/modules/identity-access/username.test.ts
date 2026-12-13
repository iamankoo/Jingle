import { describe, expect, it } from 'vitest';
import { normalizeUsernameDisplay, USERNAME_MAX, USERNAME_MIN, usernameKey, validateUsername } from './username.js';

const ok = (raw: string) => {
  const r = validateUsername(raw);
  if (!r.ok) throw new Error(`expected valid: ${raw} (${r.problem})`);
  return r;
};
const problem = (raw: string) => {
  const r = validateUsername(raw);
  return r.ok ? null : r.problem;
};

describe('username display form (DBD-69)', () => {
  it('trims and collapses whitespace before validation', () => {
    expect(normalizeUsernameDisplay('  Sam \t  Lee\n ')).toBe('Sam Lee');
    expect(ok('  Sam   Lee  ').display).toBe('Sam Lee');
  });

  it('applies NFC, so composed and decomposed spellings are the same stored name', () => {
    const composed = 'Jos\u00e9';
    const decomposed = 'Jose\u0301';
    expect(ok(decomposed).display).toBe(composed);
    expect(ok(composed).display).toBe(composed);
  });

  it('enforces 3 to 20 characters, counted as code points', () => {
    expect(problem('ab')).toBe('too_short');
    expect(ok('abc').display).toBe('abc');
    expect(ok('a'.repeat(USERNAME_MAX)).display).toHaveLength(USERNAME_MAX);
    expect(problem('a'.repeat(USERNAME_MAX + 1))).toBe('too_long');
    // Astral letters are one code point each (U+1D504 MATHEMATICAL FRAKTUR CAPITAL A).
    expect(ok('\u{1D504}'.repeat(20)).display).toBe('\u{1D504}'.repeat(20));
    expect(problem('\u{1D504}'.repeat(21))).toBe('too_long');
    expect(USERNAME_MIN).toBe(3);
  });

  it('requires a value', () => {
    expect(problem('')).toBe('required');
    expect(problem('   \t ')).toBe('required');
  });

  it('allows Unicode letters, combining marks, numbers, space, underscore, hyphen and period', () => {
    for (const name of ['Zoë_Lee', 'ユーザー123', 'Алиса-К', 'a.b-c d', 'नमस्ते', 'user_42', '١٢٣abc']) {
      expect(problem(name), name).toBeNull();
    }
  });

  it('refuses other characters, controls and name-only punctuation', () => {
    for (const name of ['bad@name', 'a/b/c', 'hello!', 'emoji😀', 'tab\u0000x', 'zero\u200bwidth', '<b>bold</b>']) {
      expect(problem(name), name).toBe('invalid_characters');
    }
    expect(problem('___')).toBe('invalid_characters');
    expect(problem('...')).toBe('invalid_characters');
  });
});

describe('username comparison key (DBD-69: NFKC + locale-independent case folding)', () => {
  const same = (a: string, b: string) => expect(usernameKey(ok(a).display)).toBe(usernameKey(ok(b).display));
  const different = (a: string, b: string) => expect(usernameKey(ok(a).display)).not.toBe(usernameKey(ok(b).display));

  it('is case-insensitive', () => same('Sam', 'sAM'));
  it('folds German sharp s', () => same('Straße', 'STRASSE'));
  it('folds Greek final and medial sigma', () => {
    same('ΟΔΥΣΣΕΥΣ', 'οδυσσευς');
    same('Σίσυφος', 'σίσυφοσ');
  });
  it('folds the long s and fullwidth forms through NFKC', () => {
    same('ſam', 'sam');
    same('Ａlice', 'alice');
  });
  it('treats composed and decomposed accents as the same', () => same('Jos\u00e9', 'Jose\u0301'));
  it('does not depend on the process locale (Turkish dotted I keeps its own key)', () => {
    const turkish = usernameKey('İzmir');
    const plain = usernameKey('Izmir');
    expect(turkish).not.toBe(plain);
    expect(turkish).toBe(usernameKey('İZMIR')); // only the dotted capital differs
  });
  it('keeps genuinely different names different', () => {
    different('sam', 'sam1');
    different('Ada', 'Adá');
    different('a b c', 'abc');
  });
});
