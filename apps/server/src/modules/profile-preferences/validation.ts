/**
 * Validation of the preferences a user stores (Phase 4; user-profile.md §3.1).
 *
 * The server is the authority: the client mirrors these rules for fast feedback only.
 * Every limit marked [provisional] belongs to an open decision and is changed here only.
 * Nothing here collects what a user IS (gender, languages spoken, country): OD-04 and OD-05 are
 * decided as "not collected in Phase 4". Everything below describes what a user WANTS to find.
 */

// Keyword limits (OD-32, approved by the owner 2026-12-22); the client uses the same numbers.
export const KEYWORD_MAX_COUNT = 10;
export const KEYWORD_MAX_LENGTH = 30;
// [provisional, OD-05/OD-25] language and geography catalogues are placeholders until those decisions; only the SHAPE is checked.
export const LANGUAGES_MAX = 10;
export const CONTINENTS_MAX = 3; // requirement 3.4
export const DESELECTED_COUNTRIES_MAX = 300;

export type Problem = 'required' | 'invalid' | 'too_long' | 'too_many' | 'duplicate';
export type FieldProblems = Readonly<Record<string, Problem>>;

export class ValidationError extends Error {
  override readonly name = 'ValidationError';
  constructor(readonly fields: FieldProblems) {
    super('validation failed');
  }
}

export type VisibilityMode = 'online' | 'invisible';
export const isVisibilityMode = (v: unknown): v is VisibilityMode => v === 'online' || v === 'invisible';

// ---------------------------------------------------------------- keywords

/** NFC, trimmed, inner whitespace collapsed. Case is kept for display. */
export const normalizeKeywordDisplay = (raw: string): string => raw.normalize('NFC').trim().replace(/\s+/gu, ' ');
/**
 * The comparison key: the NFC form, lower-cased (locale independent). Two keywords match when their keys are equal;
 * there is no translation, stemming, synonym or semantic matching (OD-32).
 */
export const keywordKey = (display: string): string => display.normalize('NFC').toLowerCase().normalize('NFC');
/**
 * Control characters: the C0 and C1 controls, and the invisible format characters that can hide or reorder text
 * (bidirectional controls, zero-width space, word joiner, byte-order mark). The zero-width joiner and non-joiner are
 * allowed because writing systems and emoji sequences need them.
 */
export const KEYWORD_FORBIDDEN = /[\p{Cc}\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\u061C\uFEFF]/u;

export interface KeywordEntry {
  readonly display: string;
  readonly key: string;
}

/** Validates a complete keyword list (the stored list is replaced as a whole). */
export function validateKeywords(raw: unknown): readonly KeywordEntry[] {
  if (!Array.isArray(raw)) throw new ValidationError({ keywords: 'invalid' });
  if (raw.length > KEYWORD_MAX_COUNT) throw new ValidationError({ keywords: 'too_many' });
  const seen = new Set<string>();
  const out: KeywordEntry[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw new ValidationError({ keywords: 'invalid' });
    // Control characters are refused as typed, before whitespace is collapsed: a tab or a line break is not a space.
    if (KEYWORD_FORBIDDEN.test(item)) throw new ValidationError({ keywords: 'invalid' });
    const display = normalizeKeywordDisplay(item);
    if (display === '') throw new ValidationError({ keywords: 'required' });
    if ([...display].length > KEYWORD_MAX_LENGTH) throw new ValidationError({ keywords: 'too_long' });
    const key = keywordKey(display);
    if (seen.has(key)) throw new ValidationError({ keywords: 'duplicate' });
    seen.add(key);
    out.push({ display, key });
  }
  return out;
}

// ---------------------------------------------------------------- enhancement preferences (OD-23, provisional)

export interface EnhancementPreferences {
  readonly enabled: boolean;
  readonly smoothSkin: boolean;
  readonly autoLighting: boolean;
  readonly exposureCorrection: boolean;
  readonly beautyMode: boolean;
  readonly intensity: number;
}

export const DEFAULT_ENHANCEMENT_PREFERENCES: EnhancementPreferences = {
  enabled: true,
  smoothSkin: true,
  autoLighting: true,
  exposureCorrection: true,
  beautyMode: false,
  intensity: 50,
};

const ENHANCEMENT_BOOLEANS = ['enabled', 'smoothSkin', 'autoLighting', 'exposureCorrection', 'beautyMode'] as const;

export function validateEnhancements(raw: unknown): EnhancementPreferences {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    throw new ValidationError({ enhancements: 'invalid' });
  const o = raw as Record<string, unknown>;
  const allowed = new Set<string>([...ENHANCEMENT_BOOLEANS, 'intensity']);
  if (Object.keys(o).some((k) => !allowed.has(k))) throw new ValidationError({ enhancements: 'invalid' });
  const result: Record<string, boolean | number> = {};
  for (const key of ENHANCEMENT_BOOLEANS) {
    if (typeof o[key] !== 'boolean') throw new ValidationError({ enhancements: 'invalid' });
    result[key] = o[key];
  }
  const intensity = o['intensity'];
  if (typeof intensity !== 'number' || !Number.isInteger(intensity) || intensity < 0 || intensity > 100) {
    throw new ValidationError({ enhancements: 'invalid' });
  }
  result['intensity'] = intensity;
  return result as unknown as EnhancementPreferences;
}

/** Reads what is stored, falling back to the defaults for anything missing or malformed (never throws). */
export function enhancementsFromStored(
  stored: unknown,
  intensity: number = DEFAULT_ENHANCEMENT_PREFERENCES.intensity,
): EnhancementPreferences {
  const defaults = { ...DEFAULT_ENHANCEMENT_PREFERENCES, intensity };
  try {
    return validateEnhancements({ ...defaults, ...(stored as object) });
  } catch {
    return defaults;
  }
}

// ---------------------------------------------------------------- matchmaking preferences (what the user wants to find)

export type GenderPreference = 'female' | 'male' | 'any';
export interface MatchmakingPreferences {
  readonly genderPreference: GenderPreference;
  readonly languages: readonly string[];
  readonly geography:
    | { readonly mode: 'all' }
    | {
        readonly mode: 'continents';
        readonly continents: readonly string[];
        readonly deselectedCountries: readonly string[];
      };
}

export const DEFAULT_MATCHMAKING_PREFERENCES: MatchmakingPreferences = {
  genderPreference: 'any',
  languages: [],
  geography: { mode: 'all' },
};

const LANGUAGE_RE = /^[a-z]{2,3}$/;
const CONTINENT_RE = /^[a-z][a-z-]{1,23}$/;
const COUNTRY_RE = /^[A-Z]{2}$/;

function codeList(value: unknown, field: string, re: RegExp, max: number): readonly string[] {
  if (!Array.isArray(value)) throw new ValidationError({ [field]: 'invalid' });
  if (value.length > max) throw new ValidationError({ [field]: 'too_many' });
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !re.test(item)) throw new ValidationError({ [field]: 'invalid' });
    if (seen.has(item)) throw new ValidationError({ [field]: 'duplicate' });
    seen.add(item);
  }
  return [...value] as string[];
}

export function validateMatchmaking(raw: unknown): MatchmakingPreferences {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    throw new ValidationError({ matchmaking: 'invalid' });
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => !['genderPreference', 'languages', 'geography'].includes(k))) {
    throw new ValidationError({ matchmaking: 'invalid' });
  }
  const gender = o['genderPreference'];
  if (gender !== 'female' && gender !== 'male' && gender !== 'any') {
    throw new ValidationError({ genderPreference: 'invalid' });
  }
  const languages = codeList(o['languages'], 'languages', LANGUAGE_RE, LANGUAGES_MAX);
  const geo = o['geography'];
  if (geo === null || typeof geo !== 'object' || Array.isArray(geo))
    throw new ValidationError({ geography: 'invalid' });
  const g = geo as Record<string, unknown>;
  if (g['mode'] === 'all') {
    if (Object.keys(g).length !== 1) throw new ValidationError({ geography: 'invalid' });
    return { genderPreference: gender, languages, geography: { mode: 'all' } };
  }
  if (
    g['mode'] !== 'continents' ||
    Object.keys(g).some((k) => !['mode', 'continents', 'deselectedCountries'].includes(k))
  ) {
    throw new ValidationError({ geography: 'invalid' });
  }
  const continents = codeList(g['continents'], 'continents', CONTINENT_RE, CONTINENTS_MAX);
  if (continents.length < 1) throw new ValidationError({ continents: 'required' });
  const deselectedCountries = codeList(
    g['deselectedCountries'] ?? [],
    'deselectedCountries',
    COUNTRY_RE,
    DESELECTED_COUNTRIES_MAX,
  );
  return { genderPreference: gender, languages, geography: { mode: 'continents', continents, deselectedCountries } };
}
