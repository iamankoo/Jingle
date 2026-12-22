import { describe, expect, it } from 'vitest';
import { toPublicProfile } from './public-profile.js';
import {
  enhancementsFromStored,
  isVisibilityMode,
  keywordKey,
  validateEnhancements,
  validateKeywords,
  validateMatchmaking,
  ValidationError,
  KEYWORD_MAX_COUNT,
  KEYWORD_MAX_LENGTH,
} from './validation.js';

const problem = (fn: () => unknown): Record<string, string> => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ValidationError) return { ...e.fields };
    throw e;
  }
  throw new Error('expected a ValidationError');
};

describe('visibility values (task 4.1)', () => {
  it('knows only Online and Invisible', () => {
    expect(isVisibilityMode('online')).toBe(true);
    expect(isVisibilityMode('invisible')).toBe(true);
    for (const v of ['away', 'busy', 'Online', '', null, undefined, 1]) expect(isVisibilityMode(v)).toBe(false);
  });
});

describe('keywords (OD-32, approved 2026-12-22)', () => {
  it('trims, collapses whitespace, keeps case for display and returns a case-folded key', () => {
    expect(validateKeywords(['  Jazz   Music ', 'Ünï'])).toEqual([
      { display: 'Jazz Music', key: 'jazz music' },
      { display: 'Ünï', key: 'ünï' },
    ]);
  });

  it('refuses duplicates that differ only in case, spacing or Unicode composition (NFC)', () => {
    expect(problem(() => validateKeywords(['Chess', 'chess']))).toEqual({ keywords: 'duplicate' });
    expect(problem(() => validateKeywords(['Jazz  Music', ' jazz music']))).toEqual({ keywords: 'duplicate' });
    // "é" as one code point and as "e" plus a combining accent are the same keyword after NFC.
    expect(problem(() => validateKeywords(['caf\u00e9', 'CAFE\u0301']))).toEqual({ keywords: 'duplicate' });
  });

  it('compares by normalized equality only: no compatibility folding, translation or semantic matching', () => {
    const [ligature, plain] = validateKeywords(['ﬁsh', 'fish']);
    expect(ligature?.key).not.toBe(plain?.key);
    expect(validateKeywords(['Hund', 'dog']).map((k) => k.key)).toEqual(['hund', 'dog']);
    expect(validateKeywords(['run', 'running']).map((k) => k.key)).toEqual(['run', 'running']);
  });

  it('gives the same key whatever the composition or case of the same text', () => {
    expect(keywordKey('CAF\u00c9')).toBe(keywordKey('cafe\u0301'));
    expect(keywordKey('STRASSE')).toBe('strasse');
  });

  it('enforces the count and the length in characters, not UTF-16 units', () => {
    expect(validateKeywords(Array.from({ length: KEYWORD_MAX_COUNT }, (_, i) => `k${i}`))).toHaveLength(
      KEYWORD_MAX_COUNT,
    );
    expect(problem(() => validateKeywords(Array.from({ length: KEYWORD_MAX_COUNT + 1 }, (_, i) => `k${i}`)))).toEqual({
      keywords: 'too_many',
    });
    expect(validateKeywords(['😀'.repeat(KEYWORD_MAX_LENGTH)])).toHaveLength(1);
    expect(problem(() => validateKeywords(['😀'.repeat(KEYWORD_MAX_LENGTH + 1)]))).toEqual({ keywords: 'too_long' });
  });

  it('refuses empty entries, control and format characters, and non-strings', () => {
    expect(problem(() => validateKeywords(['']))).toEqual({ keywords: 'required' });
    expect(problem(() => validateKeywords(['a\u0000b']))).toEqual({ keywords: 'invalid' });
    expect(problem(() => validateKeywords(['a\u200Bb']))).toEqual({ keywords: 'invalid' });
    expect(problem(() => validateKeywords(['a\tb']))).toEqual({ keywords: 'invalid' });
    expect(problem(() => validateKeywords(['jazz\n']))).toEqual({ keywords: 'invalid' });
    expect(problem(() => validateKeywords(['a\u202Eb']))).toEqual({ keywords: 'invalid' });
    expect(problem(() => validateKeywords(['   ']))).toEqual({ keywords: 'required' });
    // The joiners that writing systems and emoji sequences need are not control characters here.
    expect(validateKeywords(['\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645'])).toHaveLength(1);
    expect(problem(() => validateKeywords([1]))).toEqual({ keywords: 'invalid' });
    expect(problem(() => validateKeywords('a'))).toEqual({ keywords: 'invalid' });
  });
});

describe('enhancement preferences (OD-23, provisional)', () => {
  const ok = {
    enabled: true,
    smoothSkin: false,
    autoLighting: true,
    exposureCorrection: true,
    beautyMode: false,
    intensity: 0,
  };
  it('accepts exactly the known fields', () => {
    expect(validateEnhancements(ok)).toEqual(ok);
    expect(() => validateEnhancements({ ...ok, extra: 1 })).toThrow(ValidationError);
    expect(() => validateEnhancements({ ...ok, intensity: 101 })).toThrow(ValidationError);
    expect(() => validateEnhancements({ ...ok, intensity: 1.5 })).toThrow(ValidationError);
    expect(() => validateEnhancements({ ...ok, enabled: 'yes' })).toThrow(ValidationError);
    expect(() => validateEnhancements(null)).toThrow(ValidationError);
    expect(() => validateEnhancements([])).toThrow(ValidationError);
  });
  it('reading stored data never throws: damaged or partial values fall back to the defaults', () => {
    expect(enhancementsFromStored({}).intensity).toBe(50);
    expect(enhancementsFromStored({ intensity: 999 }).intensity).toBe(50);
    expect(enhancementsFromStored('garbage').enabled).toBe(true);
    expect(enhancementsFromStored({ beautyMode: true }).beautyMode).toBe(true);
  });
});

describe('matchmaking preferences (what the user wants to find)', () => {
  const all = { genderPreference: 'any', languages: [], geography: { mode: 'all' } };
  it('accepts the documented shapes', () => {
    expect(validateMatchmaking(all)).toEqual(all);
    const sel = {
      genderPreference: 'female',
      languages: ['en', 'hin'],
      geography: { mode: 'continents', continents: ['asia'], deselectedCountries: ['PK'] },
    };
    expect(validateMatchmaking(sel)).toEqual(sel);
  });
  it('defaults the deselected countries to none', () => {
    const r = validateMatchmaking({ ...all, geography: { mode: 'continents', continents: ['europe'] } });
    expect(r.geography).toEqual({ mode: 'continents', continents: ['europe'], deselectedCountries: [] });
  });
  it('refuses unknown fields, unknown genders and malformed codes', () => {
    expect(() => validateMatchmaking({ ...all, own_gender: 'x' })).toThrow(ValidationError);
    expect(() => validateMatchmaking({ ...all, genderPreference: 'other' })).toThrow(ValidationError);
    expect(() => validateMatchmaking({ ...all, languages: ['EN'] })).toThrow(ValidationError);
    expect(() => validateMatchmaking({ ...all, languages: ['en', 'en'] })).toThrow(ValidationError);
    expect(() =>
      validateMatchmaking({
        ...all,
        languages: Array.from({ length: 11 }, (_, i) => `a${String.fromCharCode(97 + i)}`),
      }),
    ).toThrow(ValidationError);
  });
  it('allows at most three continents, at least one, and no countries with "all"', () => {
    const geo = (continents: string[]) => ({ ...all, geography: { mode: 'continents', continents } });
    expect(() => validateMatchmaking(geo(['asia', 'europe', 'africa']))).not.toThrow();
    expect(() => validateMatchmaking(geo(['asia', 'europe', 'africa', 'oceania']))).toThrow(ValidationError);
    expect(() => validateMatchmaking(geo([]))).toThrow(ValidationError);
    expect(() => validateMatchmaking({ ...all, geography: { mode: 'all', continents: ['asia'] } })).toThrow(
      ValidationError,
    );
    expect(() =>
      validateMatchmaking({
        ...all,
        geography: { mode: 'continents', continents: ['asia'], deselectedCountries: ['pk'] },
      }),
    ).toThrow(ValidationError);
  });
});

describe('the public profile projection (task 4.2, OD-22: username only)', () => {
  it('contains the username and nothing else, whatever the source holds', () => {
    const source = {
      username: 'Sam',
      email: 'sam@example.com',
      visibility_mode: 'online',
      keywords: ['x'],
      aril_id: 'ARIL00000042',
      user_id: 42,
      gender: 'f',
    };
    const projected = toPublicProfile(source);
    expect(projected).toEqual({ username: 'Sam' });
    expect(Object.keys(projected)).toEqual(['username']);
    expect(JSON.stringify(projected)).not.toMatch(/example|ARIL|online|42/);
  });
});
