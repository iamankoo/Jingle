/**
 * Candidate eligibility, scoring and the gender distribution tracker (Phase 6, tasks 6.4, 6.5; AD-24;
 * matchmaking.md sections 3.3, 6.1, 6.2). Pure functions: no I/O, so the properties of the rules are unit-tested.
 *
 * Provisional values (OD-06 is open; the architecture accepts any value as configuration): see DEFAULT_SCORING.
 * Own attributes (gender, languages spoken, country) are NOT collected (DBD-74, OD-04, OD-05). An entry may carry
 * `attrs` when a later decision adds them; until then those factors read "unknown" and are neutral (never a filter).
 */

export type Stage = 'preferred' | 'relaxed';
export type GenderPreference = 'female' | 'male' | 'any';
export type Gender = 'f' | 'm' | 'u';

export interface Geography {
  readonly mode: 'all' | 'continents';
  readonly continents: readonly string[];
  readonly deselectedCountries: readonly string[];
}

/** What a queue entry holds. Preference data only, kept in ephemeral storage and deleted when the entry ends. */
export interface QueueEntry {
  readonly searchId: string;
  readonly userId: number;
  /** The entry version: the row_version of the search, used for compare-and-set. */
  readonly version: number;
  readonly stage: Stage;
  /** Enqueue time, ms since the epoch. */
  readonly enqueuedAt: number;
  /** Normalized keyword keys (OD-32). */
  readonly keywords: readonly string[];
  readonly genderPreference: GenderPreference;
  readonly languages: readonly string[];
  readonly geography: Geography;
  readonly kind: 'guest' | 'registered';
  /** Own attributes, when collected (not yet). */
  readonly attrs?: {
    readonly gender?: Gender;
    readonly country?: string;
    readonly continent?: string;
  };
}

export interface ScoringSettings {
  /** One shared keyword outranks every other factor combined during `preferred` (keyword dominance). */
  readonly keywordWeight: number;
  /** The caps of the other factors. Their sum must stay below `keywordWeight`. */
  readonly genderMax: number;
  readonly languageMax: number;
  readonly geographyMax: number;
  readonly waitMax: number;
  /** Wait time at which the bonus saturates. */
  readonly waitSaturationMs: number;
  /** The preferred window. */
  readonly relaxAfterMs: number;
  /** Multipliers of gender, language and geography once relaxed. */
  readonly relaxedFactor: number;
  /** Rolling gender window: the last N matched partners. */
  readonly genderWindow: number;
  /** Target share of the preferred gender (the finalized product value is 0.6). */
  readonly genderMajorShare?: number;
}

export const DEFAULT_SCORING: ScoringSettings = {
  keywordWeight: 1000,
  genderMax: 100,
  languageMax: 100,
  geographyMax: 200,
  waitMax: 100,
  waitSaturationMs: 5 * 60_000,
  relaxAfterMs: 45_000,
  relaxedFactor: 0.4,
  genderWindow: 20,
  genderMajorShare: 0.6,
};

export function keywordDominates(s: ScoringSettings): boolean {
  return s.genderMax + s.languageMax + s.geographyMax + s.waitMax < s.keywordWeight;
}

const shared = <T>(a: readonly T[], b: readonly T[]): number => {
  const set = new Set(b);
  let n = 0;
  for (const x of a) if (set.has(x)) n += 1;
  return n;
};

// ------------------------------------------------------------------------------ tier eligibility

/**
 * Does X's CURRENT stage accept Y? Never about hard constraints (those are checked elsewhere and never relax).
 *  - preferred: Y must share a selected language when both selected some, and lie in X's selected continents when
 *    Y's location is known. Unknown data never excludes.
 *  - relaxed: everything is allowed; the factors only score.
 */
export function stageAccepts(x: QueueEntry, y: QueueEntry): boolean {
  if (x.stage === 'relaxed') return true;
  if (x.languages.length > 0 && y.languages.length > 0 && shared(x.languages, y.languages) === 0) return false;
  const where = y.attrs?.continent;
  if (x.geography.mode === 'continents' && where !== undefined && !x.geography.continents.includes(where)) return false;
  return true;
}

/** A pair is tier-eligible only if EACH participant's current stage accepts the other (AD-24). */
export const tierEligible = (x: QueueEntry, y: QueueEntry): boolean => stageAccepts(x, y) && stageAccepts(y, x);

// ------------------------------------------------------------------------------ gender distribution

/** Target share of matched partners by the selected preference (requirement 3.4). */
export function genderTarget(pref: GenderPreference, major = 0.6): { readonly f: number; readonly m: number } {
  const minor = Math.round((1 - major) * 1000) / 1000;
  return pref === 'female' ? { f: major, m: minor } : pref === 'male' ? { f: minor, m: major } : { f: 0.5, m: 0.5 };
}

/** Observed shares over the window; unknown partners are excluded from the share (interim, OD-04). */
export function observedShares(window: readonly Gender[]): { readonly f: number; readonly m: number } {
  let f = 0;
  let m = 0;
  for (const g of window) {
    if (g === 'f') f += 1;
    else if (g === 'm') m += 1;
  }
  const known = f + m;
  return known === 0 ? { f: 0, m: 0 } : { f: f / known, m: m / known };
}

/** target - observed, per gender. An empty window gives the target itself. */
export function deficits(
  pref: GenderPreference,
  window: readonly Gender[],
  major?: number,
): { readonly f: number; readonly m: number } {
  const t = genderTarget(pref, major);
  const o = observedShares(window);
  return { f: t.f - o.f, m: t.m - o.m };
}

/** In [0, 1]. Unknown candidate gender is neutral (0); gender never filters. */
export function genderFit(
  pref: GenderPreference,
  window: readonly Gender[],
  candidate: Gender | undefined,
  major?: number,
): number {
  if (candidate === undefined || candidate === 'u') return 0;
  const d = deficits(pref, window, major)[candidate];
  return Math.max(0, Math.min(1, d));
}

// ------------------------------------------------------------------------------ scoring

export interface ScoreContext {
  readonly now: number;
  /** The seeker's rolling gender window. */
  readonly window: readonly Gender[];
}

/** S_X(Y). */
export function oneWayScore(x: QueueEntry, y: QueueEntry, ctx: ScoreContext, s: ScoringSettings): number {
  const factor = x.stage === 'relaxed' ? s.relaxedFactor : 1;
  const keyword = s.keywordWeight * shared(x.keywords, y.keywords);
  const gender = s.genderMax * factor * genderFit(x.genderPreference, ctx.window, y.attrs?.gender, s.genderMajorShare);
  const language = x.languages.length > 0 && shared(x.languages, y.languages) > 0 ? s.languageMax * factor : 0;
  let geography = 0;
  const where = y.attrs?.country ?? undefined;
  if (x.geography.mode === 'continents' && y.attrs?.continent !== undefined) {
    if (
      where !== undefined &&
      !x.geography.deselectedCountries.includes(where) &&
      x.geography.continents.includes(y.attrs.continent)
    ) {
      geography = s.geographyMax * factor; // a selected country
    } else if (x.geography.continents.includes(y.attrs.continent)) {
      geography = (s.geographyMax / 2) * factor; // another country of a selected continent
    }
  }
  const wait = s.waitMax * Math.min(1, Math.max(0, ctx.now - x.enqueuedAt) / s.waitSaturationMs);
  return keyword + gender + language + geography + wait;
}

/** The mutual score S_A(B) + S_B(A). `windowB` is B's own rolling window. */
export function mutualScore(
  a: QueueEntry,
  b: QueueEntry,
  ctx: { readonly now: number; readonly windowA: readonly Gender[]; readonly windowB: readonly Gender[] },
  s: ScoringSettings = DEFAULT_SCORING,
): number {
  return (
    oneWayScore(a, b, { now: ctx.now, window: ctx.windowA }, s) +
    oneWayScore(b, a, { now: ctx.now, window: ctx.windowB }, s)
  );
}

/** The stage an entry belongs in at `now` (the Relaxation Scheduler's rule, exact at the boundary). */
export const stageAt = (enqueuedAt: number, now: number, s: ScoringSettings = DEFAULT_SCORING): Stage =>
  now - enqueuedAt >= s.relaxAfterMs ? 'relaxed' : 'preferred';

/** The unordered pair key `<lowUserId>:<highUserId>` (rematch cooldown). */
export const pairKey = (a: number, b: number): string => `${Math.min(a, b)}:${Math.max(a, b)}`;
