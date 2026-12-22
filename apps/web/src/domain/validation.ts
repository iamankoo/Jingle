/**
 * Client-side validation. It mirrors the server and never replaces it (frontend-architecture.md §2).
 * Pure functions: no React, no storage.
 */
import { LIMITS, MAX_CONTINENTS } from '../config';
import { continentById } from './geography';
import type { GeographyPreference, Preferences } from './types';

export type FieldErrors<K extends string> = Partial<Record<K, string>>;

// ---------------------------------------------------------------- keywords (OD-32, approved 2026-12-22)

/** Trims, collapses whitespace and applies Unicode NFC. Case is kept for display. */
export function normalizeKeyword(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

/** The comparison key. The same rule as the server: NFC, lower-cased, nothing else (no translation or synonyms). */
const keywordKey = (keyword: string): string => keyword.normalize('NFC').toLowerCase().normalize('NFC');

/** The server's list of refused characters: controls, and invisible characters that hide or reorder text. */
const KEYWORD_FORBIDDEN = /[\p{Cc}\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\u061C\uFEFF]/u;

export interface KeywordResult {
  readonly keywords: readonly string[];
  readonly error?: string;
}

export function addKeyword(current: readonly string[], raw: string): KeywordResult {
  if (KEYWORD_FORBIDDEN.test(raw)) return { keywords: current, error: 'Keywords cannot contain control characters.' };
  const keyword = normalizeKeyword(raw);
  if (keyword === '') return { keywords: current };
  if ([...keyword].length > LIMITS.keywordLength) {
    return { keywords: current, error: `Keywords can be up to ${LIMITS.keywordLength} characters.` };
  }
  if (current.some((k) => keywordKey(k) === keywordKey(keyword))) {
    return { keywords: current, error: `"${keyword}" is already added.` };
  }
  if (current.length >= LIMITS.keywordMax) {
    return { keywords: current, error: `You can add up to ${LIMITS.keywordMax} keywords.` };
  }
  return { keywords: [...current, keyword] };
}

export const removeKeyword = (current: readonly string[], keyword: string): readonly string[] =>
  current.filter((k) => k !== keyword);

// ---------------------------------------------------------------- username (OD-03 provisional)

export function validateUsername(raw: string): string | undefined {
  const name = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (name === '') return 'Enter a username.';
  if ([...name].length < LIMITS.usernameMin) return `Usernames need at least ${LIMITS.usernameMin} characters.`;
  if (!/^[\p{L}\p{M}\p{N} _.-]+$/u.test(name) || !/[\p{L}\p{N}]/u.test(name))
    return 'Use letters, numbers, spaces, underscores, hyphens or periods.';
  if ([...name].length > LIMITS.usernameMax) return `Usernames can be up to ${LIMITS.usernameMax} characters.`;
  return undefined;
}

export const normalizeUsername = (raw: string): string => raw.normalize('NFC').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- account forms (UX mirror of server rules)

/** A deliberately simple mirror: one @, something on each side, a dot in the domain. The server decides (OD-21). */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/u;

export const isEmailFormat = (value: string): boolean => EMAIL_PATTERN.test(value.trim());

export interface RegistrationInput {
  readonly username: string;
  readonly email: string;
  readonly password: string;
  readonly confirmPassword: string;
}

export function validateRegistration(input: RegistrationInput): FieldErrors<keyof RegistrationInput> {
  const errors: FieldErrors<keyof RegistrationInput> = {};
  const usernameError = validateUsername(input.username);
  if (usernameError) errors.username = usernameError;
  if (input.email.trim() === '') errors.email = 'Enter your email address.';
  else if (!isEmailFormat(input.email)) errors.email = 'Enter an email address in the form name@example.com.';
  // Mirrors the server (DBD-70): 10 to 128 characters counted as code points, never trimmed. The server also rejects common passwords.
  const length = [...input.password].length;
  if (input.password === '') errors.password = 'Enter a password.';
  else if (length < LIMITS.passwordMin) errors.password = `Use at least ${LIMITS.passwordMin} characters.`;
  else if (length > LIMITS.passwordMax) errors.password = `Use at most ${LIMITS.passwordMax} characters.`;
  if (input.confirmPassword === '') errors.confirmPassword = 'Confirm your password.';
  else if (input.password !== input.confirmPassword) errors.confirmPassword = 'The passwords do not match.';
  return errors;
}

export interface LoginInput {
  readonly email: string;
  readonly password: string;
}

export function validateLogin(input: LoginInput): FieldErrors<keyof LoginInput> {
  const errors: FieldErrors<keyof LoginInput> = {};
  if (input.email.trim() === '') errors.email = 'Enter your email address.';
  else if (!isEmailFormat(input.email)) errors.email = 'Enter an email address in the form name@example.com.';
  if (input.password === '') errors.password = 'Enter your password.';
  return errors;
}

// ---------------------------------------------------------------- geography (requirement 3.4)

export interface GeographyChange {
  readonly geography: GeographyPreference;
  readonly error?: string;
}

const selectedOf = (geo: GeographyPreference): Readonly<Record<string, readonly string[]>> =>
  geo.mode === 'selected' ? geo.continents : {};

/** Selecting a continent selects all of its countries; selecting a fourth is refused. */
export function toggleContinent(geo: GeographyPreference, continentId: string): GeographyChange {
  const continent = continentById(continentId);
  if (!continent) return { geography: geo };
  const current = selectedOf(geo);
  if (continentId in current) {
    const { [continentId]: _removed, ...rest } = current;
    return { geography: Object.keys(rest).length === 0 ? { mode: 'all' } : { mode: 'selected', continents: rest } };
  }
  if (Object.keys(current).length >= MAX_CONTINENTS) {
    return { geography: geo, error: `You can choose up to ${MAX_CONTINENTS} continents.` };
  }
  return {
    geography: {
      mode: 'selected',
      continents: { ...current, [continentId]: continent.countries.map((x) => x.code) },
    },
  };
}

/** Individually selects or deselects a country of a selected continent. */
export function toggleCountry(geo: GeographyPreference, continentId: string, code: string): GeographyPreference {
  const current = selectedOf(geo);
  const countries = current[continentId];
  if (!countries) return geo;
  const next = countries.includes(code) ? countries.filter((x) => x !== code) : [...countries, code];
  return { mode: 'selected', continents: { ...current, [continentId]: next } };
}

export function validateGeography(geo: GeographyPreference): string | undefined {
  if (geo.mode === 'all') return undefined;
  const ids = Object.keys(geo.continents);
  if (ids.length === 0) return 'Choose at least one continent, or select All.';
  if (ids.length > MAX_CONTINENTS) return `You can choose up to ${MAX_CONTINENTS} continents.`;
  for (const id of ids) {
    if ((geo.continents[id] ?? []).length === 0) {
      const name = continentById(id)?.name ?? id;
      return `${name} has no countries selected. Select a country, or remove the continent.`;
    }
  }
  return undefined;
}

export interface PreferenceErrors {
  readonly geography?: string;
}

export function validatePreferences(prefs: Preferences): PreferenceErrors {
  const geography = validateGeography(prefs.geography);
  return geography ? { geography } : {};
}
