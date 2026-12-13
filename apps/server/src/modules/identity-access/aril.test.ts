import { describe, expect, it } from 'vitest';
import { ARIL_COUNTER_MAX, ARIL_FIRST_ORDINARY } from './aril-ceiling.js';
import { encodeAril, remainingNumericCapacity } from './aril.js';
import { ArilRangeExhaustedError } from './errors.js';

describe('encodeAril (AD-05, OD-01)', () => {
  it('encodes the numeric range with eight digits', () => {
    expect(encodeAril(1)).toBe('ARIL00000001');
    expect(encodeAril(ARIL_FIRST_ORDINARY)).toBe('ARIL00000011');
    expect(encodeAril(12_345)).toBe('ARIL00012345');
    expect(encodeAril(99_999_999)).toBe('ARIL99999999');
  });

  it('is exactly 12 characters wherever it is defined', () => {
    for (const n of [1, 11, 999, 1_000_000, 99_999_999]) expect(encodeAril(n)).toHaveLength(12);
  });

  it('REFUSES past ARIL99999999 instead of guessing the continuation (OD-01)', () => {
    expect(ARIL_COUNTER_MAX).toBe(99_999_999);
    expect(() => encodeAril(100_000_000)).toThrow(ArilRangeExhaustedError);
    expect(() => encodeAril(100_000_001)).toThrow(ArilRangeExhaustedError);
    expect(() => encodeAril(Number.MAX_SAFE_INTEGER)).toThrow(ArilRangeExhaustedError);
  });

  it('never encodes zero, negatives or non-integers (ARIL00000000 is never issued)', () => {
    for (const n of [0, -1, 1.5, Number.NaN]) expect(() => encodeAril(n)).toThrow(RangeError);
  });

  it('is deterministic and strictly increasing', () => {
    let previous = '';
    for (let n = 11; n < 500; n += 7) {
      const id = encodeAril(n);
      expect(id).toBe(encodeAril(n));
      expect(id > previous).toBe(true);
      previous = id;
    }
  });

  it('reports the remaining numeric capacity', () => {
    expect(remainingNumericCapacity(10)).toBe(99_999_989);
    expect(remainingNumericCapacity(99_999_999)).toBe(0);
    expect(remainingNumericCapacity(150_000_000)).toBe(0);
  });
});
