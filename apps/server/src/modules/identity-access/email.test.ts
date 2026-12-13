import { describe, expect, it } from 'vitest';
import { normalizeEmail, validateEmail } from './email.js';

describe('e-mail rules (AD-25, DBD-35)', () => {
  it('accepts ordinary addresses and trims surrounding whitespace', () => {
    const r = validateEmail('  Name.Last+tag@Example.COM ');
    expect(r).toEqual({ ok: true, address: 'Name.Last+tag@Example.COM', normalized: 'name.last+tag@example.com' });
  });

  it('normalizes with trim and lowercase only: dots and plus tags are kept (DBD-35)', () => {
    expect(normalizeEmail(' A.B+c@Gmail.com ')).toBe('a.b+c@gmail.com');
    expect(normalizeEmail('ab@gmail.com')).not.toBe(normalizeEmail('a.b@gmail.com'));
  });

  it.each(['', '   '])('requires a value (%j)', (raw) =>
    expect(validateEmail(raw)).toEqual({ ok: false, problem: 'required' }),
  );

  it.each([
    'plain',
    '@example.com',
    'a@',
    'a@b',
    'a@@b.com',
    'a b@example.com',
    'a@exa mple.com',
    '.a@example.com',
    'a..b@example.com',
    'a.@example.com',
    'a@-example.com',
    'a@example..com',
    'a@example.c_m',
    'ünï@example.com',
    'a@exämple.com',
  ])('refuses %s', (raw) => expect(validateEmail(raw)).toEqual({ ok: false, problem: 'invalid' }));

  it('refuses over-long addresses', () => {
    const long = `${'a'.repeat(64)}@${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.${'e'.repeat(60)}.com`;
    expect(validateEmail(long)).toEqual({ ok: false, problem: 'too_long' });
    expect(validateEmail(`${'a'.repeat(65)}@example.com`)).toEqual({ ok: false, problem: 'invalid' });
  });
});
