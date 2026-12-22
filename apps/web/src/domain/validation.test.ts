import { describe, expect, it } from 'vitest';
import { LIMITS, MAX_CONTINENTS } from '../config';
import { CONTINENTS } from './geography';
import {
  addKeyword,
  isEmailFormat,
  normalizeKeyword,
  removeKeyword,
  toggleContinent,
  toggleCountry,
  validateGeography,
  validateLogin,
  validateRegistration,
  validateUsername,
} from './validation';

describe('email format (UX mirror)', () => {
  it.each(['a@b.co', 'first.last@example.com', ' a@b.co ', 'ü@example.org'])('accepts %s', (v) =>
    expect(isEmailFormat(v)).toBe(true),
  );
  it.each(['', 'plain', 'a@', '@b.co', 'a@b', 'a b@c.co', 'a@b..co', 'a@@b.co'])('rejects "%s"', (v) =>
    expect(isEmailFormat(v)).toBe(false),
  );
});

describe('registration and login validation', () => {
  const ok = {
    username: 'sam',
    email: 'sam@example.com',
    password: 'a long enough one',
    confirmPassword: 'a long enough one',
  };
  it('accepts a complete form', () => expect(validateRegistration(ok)).toEqual({}));
  it('requires the password confirmation to match', () => {
    expect(validateRegistration({ ...ok, confirmPassword: 'other' }).confirmPassword).toMatch(/do not match/);
    expect(validateRegistration({ ...ok, confirmPassword: '' }).confirmPassword).toMatch(/Confirm/);
  });
  it('reports every missing field at once', () => {
    expect(Object.keys(validateRegistration({ username: '', email: '', password: '', confirmPassword: '' }))).toEqual([
      'username',
      'email',
      'password',
      'confirmPassword',
    ]);
  });
  it('validates the login form', () => {
    expect(validateLogin({ email: 'bad', password: '' })).toEqual({
      email: expect.stringMatching(/name@example.com/),
      password: expect.any(String),
    });
    expect(validateLogin({ email: 'a@b.co', password: 'x' })).toEqual({});
  });
});

describe('username (limits provisional, OD-03)', () => {
  it('requires a non-blank name', () => expect(validateUsername('   ')).toMatch(/Enter a username/));
  it('refuses an extremely long name', () => {
    expect(validateUsername('x'.repeat(LIMITS.usernameMax))).toBeUndefined();
    expect(validateUsername('x'.repeat(LIMITS.usernameMax + 1))).toMatch(/up to/);
    expect(validateUsername('x'.repeat(100_000))).toMatch(/up to/);
  });
  it('counts code points, not UTF-16 units (astral letters)', () => {
    expect(validateUsername('\u{1D504}'.repeat(LIMITS.usernameMax))).toBeUndefined();
    expect(validateUsername('\u{1D504}'.repeat(LIMITS.usernameMax + 1))).toMatch(/up to/);
  });
  it('mirrors the server: 3 or more characters, letters/numbers/space/_-. only', () => {
    expect(validateUsername('ab')).toMatch(/at least 3/);
    expect(validateUsername('bad@name')).toMatch(/Use letters/);
    expect(validateUsername('emoji😀')).toMatch(/Use letters/);
    expect(validateUsername('...')).toMatch(/Use letters/);
    expect(validateUsername('Zoë_Lee-1.0')).toBeUndefined();
  });
  it('mirrors the password length rule (10 to 128 code points)', () => {
    const base = { username: 'sam', email: 'sam@example.com' };
    const check = (p: string) => validateRegistration({ ...base, password: p, confirmPassword: p }).password;
    expect(check('123456789')).toMatch(/at least 10/);
    expect(check('1234567890')).toBeUndefined();
    expect(check('😀'.repeat(128))).toBeUndefined();
    expect(check('😀'.repeat(129))).toMatch(/at most 128/);
  });
});

describe('keyword input (OD-32, approved 2026-12-22)', () => {
  it('counts characters, not UTF-16 units, and refuses control characters like the server does', () => {
    expect(addKeyword([], '😀'.repeat(30)).keywords).toHaveLength(1);
    expect(addKeyword([], '😀'.repeat(31)).error).toMatch(/up to 30/);
    expect(addKeyword([], 'a\tb').error).toMatch(/control/);
    expect(addKeyword([], 'a\u202Eb').error).toMatch(/control/);
  });

  it('treats the same text in another case or composition as one keyword, and does nothing smarter', () => {
    expect(addKeyword(['Caf\u00e9'], 'CAFE\u0301').error).toMatch(/already added/);
    expect(addKeyword(['fish'], '\ufb01sh').error).toBeUndefined();
    expect(addKeyword(['dog'], 'Hund').error).toBeUndefined();
  });

  it('normalizes whitespace and Unicode', () => {
    expect(normalizeKeyword('  hello   wide \n world ')).toBe('hello wide world');
    expect(normalizeKeyword('e\u0301')).toBe('\u00e9');
  });
  it('adds, ignores blanks, and rejects case-insensitive duplicates', () => {
    let r = addKeyword([], ' Music ');
    expect(r.keywords).toEqual(['Music']);
    r = addKeyword(r.keywords, '   ');
    expect(r).toEqual({ keywords: ['Music'] });
    r = addKeyword(r.keywords, 'music');
    expect(r.error).toMatch(/already added/);
    expect(r.keywords).toEqual(['Music']);
  });
  it('refuses an extremely long keyword and too many keywords', () => {
    expect(addKeyword([], 'k'.repeat(LIMITS.keywordLength + 1)).error).toMatch(/up to/);
    expect(addKeyword([], 'k'.repeat(1_000_000)).error).toMatch(/up to/);
    const full = Array.from({ length: LIMITS.keywordMax }, (_, i) => `k${i}`);
    expect(addKeyword(full, 'one more').error).toMatch(/up to/);
  });
  it('removes a keyword', () => expect(removeKeyword(['a', 'b'], 'a')).toEqual(['b']));
});

describe('geography (requirement 3.4)', () => {
  const [a, b, c, d] = CONTINENTS;
  if (!a || !b || !c || !d) throw new Error('dataset too small');

  it('starts as All; selecting a continent selects every country in it', () => {
    const r = toggleContinent({ mode: 'all' }, a.id);
    expect(r.geography).toEqual({ mode: 'selected', continents: { [a.id]: a.countries.map((x) => x.code) } });
  });

  it('enforces the limit of three continents and keeps the selection when refused', () => {
    let geo = toggleContinent({ mode: 'all' }, a.id).geography;
    geo = toggleContinent(geo, b.id).geography;
    geo = toggleContinent(geo, c.id).geography;
    const fourth = toggleContinent(geo, d.id);
    expect(MAX_CONTINENTS).toBe(3);
    expect(fourth.error).toMatch(/up to 3 continents/);
    expect(fourth.geography).toBe(geo);
  });

  it('removing the last continent returns to All', () => {
    const one = toggleContinent({ mode: 'all' }, a.id).geography;
    expect(toggleContinent(one, a.id).geography).toEqual({ mode: 'all' });
  });

  it('lets countries be deselected individually', () => {
    const geo = toggleContinent({ mode: 'all' }, a.id).geography;
    const first = a.countries[0]?.code as string;
    const next = toggleCountry(geo, a.id, first);
    expect(next.mode === 'selected' && next.continents[a.id]).not.toContain(first);
    expect(validateGeography(next)).toBeUndefined();
    const back = toggleCountry(next, a.id, first);
    expect(back.mode === 'selected' && back.continents[a.id]).toContain(first);
  });

  it('rejects a continent whose countries were all deselected, naming the continent', () => {
    let geo = toggleContinent({ mode: 'all' }, a.id).geography;
    for (const country of a.countries) geo = toggleCountry(geo, a.id, country.code);
    expect(validateGeography(geo)).toBe(
      `${a.name} has no countries selected. Select a country, or remove the continent.`,
    );
  });

  it('ignores an unknown continent or a country of an unselected continent', () => {
    expect(toggleContinent({ mode: 'all' }, 'atlantis').geography).toEqual({ mode: 'all' });
    expect(toggleCountry({ mode: 'all' }, a.id, 'XX')).toEqual({ mode: 'all' });
  });
});
