import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCORING,
  deficits,
  genderFit,
  keywordDominates,
  mutualScore,
  observedShares,
  pairKey,
  stageAccepts,
  stageAt,
  tierEligible,
  type Gender,
  type QueueEntry,
} from './scoring.js';

const entry = (over: Partial<QueueEntry> & { userId: number }): QueueEntry => ({
  searchId: `s${over.userId}`,
  version: 1,
  stage: 'preferred',
  enqueuedAt: 0,
  keywords: [],
  genderPreference: 'any',
  languages: [],
  geography: { mode: 'all', continents: [], deselectedCountries: [] },
  kind: 'registered',
  ...over,
});
const score = (a: QueueEntry, b: QueueEntry, now = 0) => mutualScore(a, b, { now, windowA: [], windowB: [] });

describe('weights', () => {
  it('keyword dominance holds for the default weights', () => {
    expect(keywordDominates(DEFAULT_SCORING)).toBe(true);
  });
  it('one more shared keyword outranks language, gender, geography and a long wait together', () => {
    const seeker = entry({ userId: 1, keywords: ['a', 'b'], languages: ['en'], enqueuedAt: 0 });
    const withKeyword = entry({ userId: 2, keywords: ['a'], languages: ['fr'], enqueuedAt: 0 });
    const withoutKeyword = entry({ userId: 3, keywords: [], languages: ['en'], enqueuedAt: 0 });
    const later = DEFAULT_SCORING.waitSaturationMs;
    expect(score(seeker, withKeyword, later)).toBeGreaterThan(score(seeker, withoutKeyword, later));
  });
  it('more shared keywords score higher', () => {
    const seeker = entry({ userId: 1, keywords: ['a', 'b'] });
    expect(score(seeker, entry({ userId: 2, keywords: ['a', 'b'] }))).toBeGreaterThan(
      score(seeker, entry({ userId: 3, keywords: ['a'] })),
    );
  });
  it('the score is symmetric in the pair', () => {
    const a = entry({ userId: 1, keywords: ['x'], languages: ['en'], enqueuedAt: 100 });
    const b = entry({ userId: 2, keywords: ['x', 'y'], languages: ['en'], enqueuedAt: 5000 });
    expect(score(a, b, 9000)).toBe(score(b, a, 9000));
  });
  it('waiting raises the score and saturates', () => {
    const a = entry({ userId: 1 });
    const b = entry({ userId: 2 });
    expect(score(a, b, 60_000)).toBeGreaterThan(score(a, b, 1_000));
    expect(score(a, b, DEFAULT_SCORING.waitSaturationMs)).toBe(score(a, b, DEFAULT_SCORING.waitSaturationMs * 10));
  });
});

describe('tier eligibility and relaxation', () => {
  it('preferred requires a shared language when both selected some', () => {
    const a = entry({ userId: 1, languages: ['en'] });
    expect(tierEligible(a, entry({ userId: 2, languages: ['fr'] }))).toBe(false);
    expect(tierEligible(a, entry({ userId: 3, languages: ['en', 'fr'] }))).toBe(true);
  });
  it('a side with no selected language never excludes', () => {
    expect(tierEligible(entry({ userId: 1, languages: ['en'] }), entry({ userId: 2 }))).toBe(true);
  });
  it('a pair is eligible only if BOTH sides accept: one relaxed side is not enough', () => {
    const relaxed = entry({ userId: 1, stage: 'relaxed', languages: ['en'] });
    const strict = entry({ userId: 2, languages: ['fr'] });
    expect(stageAccepts(relaxed, strict)).toBe(true);
    expect(stageAccepts(strict, relaxed)).toBe(false);
    expect(tierEligible(relaxed, strict)).toBe(false);
    expect(tierEligible(relaxed, entry({ userId: 3, stage: 'relaxed', languages: ['fr'] }))).toBe(true);
  });
  it('geography selected continents exclude a known other continent until relaxed', () => {
    const a = entry({ userId: 1, geography: { mode: 'continents', continents: ['EU'], deselectedCountries: [] } });
    const far = entry({ userId: 2, attrs: { continent: 'AS' } });
    expect(tierEligible(a, far)).toBe(false);
    expect(tierEligible({ ...a, stage: 'relaxed' }, far)).toBe(true);
    expect(tierEligible(a, entry({ userId: 3 }))).toBe(true); // unknown location never excludes
  });
  it('the stage boundary is exact', () => {
    expect(stageAt(0, DEFAULT_SCORING.relaxAfterMs - 1)).toBe('preferred');
    expect(stageAt(0, DEFAULT_SCORING.relaxAfterMs)).toBe('relaxed');
  });
});

describe('gender distribution (never a filter)', () => {
  const w = (s: string): Gender[] => s.split('').map((c) => (c === 'f' ? 'f' : c === 'm' ? 'm' : 'u'));
  it('targets follow the preference', () => {
    expect(deficits('female', [])).toEqual({ f: 0.6, m: 0.4 });
    expect(deficits('male', [])).toEqual({ f: 0.4, m: 0.6 });
    expect(deficits('any', [])).toEqual({ f: 0.5, m: 0.5 });
  });
  it('the deficit moves toward the under-represented gender', () => {
    expect(genderFit('any', w('ffff'), 'm')).toBeGreaterThan(genderFit('any', w('ffff'), 'f'));
    expect(genderFit('any', w('mmmm'), 'f')).toBeGreaterThan(genderFit('any', w('mmmm'), 'm'));
  });
  it('unknown gender is neutral', () => {
    expect(genderFit('female', w('ffff'), undefined)).toBe(0);
    expect(genderFit('female', w('ffff'), 'u')).toBe(0);
    expect(observedShares(w('uuuu'))).toEqual({ f: 0, m: 0 });
  });
  it('a rolling simulation converges on the 60/40 target without ever filtering', () => {
    const pool: Gender[] = ['f', 'm'];
    const window: Gender[] = [];
    const counts = { f: 0, m: 0 };
    let seed = 7;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    for (let i = 0; i < 2000; i += 1) {
      const a = pool[Math.floor(rnd() * 2)] as 'f' | 'm';
      const b = pool[Math.floor(rnd() * 2)] as 'f' | 'm';
      const pick =
        genderFit('female', window.slice(-DEFAULT_SCORING.genderWindow), a) >=
        genderFit('female', window.slice(-DEFAULT_SCORING.genderWindow), b)
          ? a
          : b;
      window.push(pick);
      counts[pick] += 1;
    }
    const share = counts.f / (counts.f + counts.m);
    expect(share).toBeGreaterThan(0.5);
    expect(share).toBeLessThan(0.7);
  });
});

it('pairKey is unordered', () => {
  expect(pairKey(9, 3)).toBe('3:9');
  expect(pairKey(3, 9)).toBe('3:9');
});
