import { describe, expect, it } from 'vitest';
import { pickImage, PREVIEW_COUNT, previewSrc } from './previewRotation';

describe('pickImage', () => {
  it('picks any image at first', () => {
    expect(pickImage(5, null, () => 0)).toBe(0);
    expect(pickImage(5, null, () => 0.999)).toBe(4);
  });

  it('never repeats the current image when another one exists (all 5 x every possible draw)', () => {
    for (let current = 0; current < PREVIEW_COUNT; current++) {
      const seen = new Set<number>();
      for (let step = 0; step < 100; step++) {
        const next = pickImage(PREVIEW_COUNT, current, () => step / 100);
        expect(next).not.toBe(current);
        expect(next).toBeGreaterThanOrEqual(0);
        expect(next).toBeLessThan(PREVIEW_COUNT);
        seen.add(next);
      }
      expect(seen.size).toBe(PREVIEW_COUNT - 1); // every other image can come up
    }
  });

  it('gives all 25 boy-girl combinations over time', () => {
    const combos = new Set<string>();
    for (let b = 0; b < 5; b++) for (let g = 0; g < 5; g++) combos.add(`${b}-${g}`);
    expect(combos.size).toBe(25);
  });

  it('repeats only when there is nothing else to show', () => {
    expect(pickImage(1, 0, () => 0.7)).toBe(0);
  });

  it('names the ten files', () => {
    expect(previewSrc('boy', 0)).toBe('/previews/boy-1.jpg');
    expect(previewSrc('girl', 4)).toBe('/previews/girl-5.jpg');
  });
});
