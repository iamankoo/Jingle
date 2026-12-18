/**
 * The web client's provisional values (decision D8), read from `JINGLE_PUBLIC_*` variables at build time. Pure, so that
 * the Vite configuration checks them too: an invalid value fails the build instead of shipping a broken page.
 */
export interface GeographyEntry {
  readonly id: string;
  readonly name: string;
  readonly countries: readonly { readonly code: string; readonly name: string }[];
}

export interface WebTunables {
  /** OD-09. The server enforces its own limit. */
  readonly chatMaxChars: number;
  /** OD-23. */
  readonly enhanceIntensity: number;
  /** OD-23: frame budgets of tiers 3, 2 and 1. */
  readonly enhanceBudgetMs: readonly [number, number, number];
  /** OD-25: a replacement for the placeholder dataset, or null for the built-in one. */
  readonly geography: readonly GeographyEntry[] | null;
}

function integer(env: Record<string, unknown>, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name}: must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function budgets(raw: unknown): [number, number, number] {
  if (raw === undefined || raw === '') return [20, 18, 14];
  const parts = String(raw).split(',').map(Number);
  const [high, middle, low] = parts;
  const valid = parts.length === 3 && parts.every((n) => Number.isFinite(n) && n >= 5 && n <= 100);
  if (!valid || high === undefined || middle === undefined || low === undefined || high < middle || middle < low) {
    throw new Error('JINGLE_PUBLIC_ENHANCE_BUDGET_MS: three numbers from 5 to 100, not increasing');
  }
  return [high, middle, low];
}

function geography(raw: unknown): readonly GeographyEntry[] | null {
  if (raw === undefined || raw === '') return null;
  const fail = () =>
    new Error('JINGLE_PUBLIC_GEOGRAPHY_JSON: continents with unique ids and unique two-letter countries');
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    throw fail();
  }
  if (!Array.isArray(parsed) || parsed.length === 0) throw fail();
  const ids = new Set<string>();
  const codes = new Set<string>();
  const text = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
  for (const c of parsed as Partial<GeographyEntry>[]) {
    if (!text(c?.id) || !/^[a-z-]{2,32}$/.test(c.id) || ids.has(c.id) || !text(c.name)) throw fail();
    if (!Array.isArray(c.countries) || c.countries.length === 0) throw fail();
    ids.add(c.id);
    for (const country of c.countries) {
      if (!text(country?.code) || !/^[A-Z]{2}$/.test(country.code) || codes.has(country.code) || !text(country.name)) {
        throw fail();
      }
      codes.add(country.code);
    }
  }
  return parsed as GeographyEntry[];
}

export function parseTunables(env: Record<string, unknown>): WebTunables {
  return {
    chatMaxChars: integer(env, 'JINGLE_PUBLIC_CHAT_MAX_CHARS', 1000, 1, 1000),
    enhanceIntensity: integer(env, 'JINGLE_PUBLIC_ENHANCE_INTENSITY', 50, 0, 100),
    enhanceBudgetMs: budgets(env['JINGLE_PUBLIC_ENHANCE_BUDGET_MS']),
    geography: geography(env['JINGLE_PUBLIC_GEOGRAPHY_JSON']),
  };
}
