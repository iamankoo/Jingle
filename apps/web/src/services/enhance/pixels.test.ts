/* eslint-disable @typescript-eslint/no-non-null-assertion -- typed-array indices are in range by construction */
import { describe, expect, it } from 'vitest';
import { ADAPTIVE, AdaptiveController, TIER_BUDGET_MS } from './adaptive';
import { analyse, boxBlur, enhanceFrame, hueChroma, isSkinChroma, lumaOf, LIMITS, type EnhanceParams } from './pixels';

const FULL: EnhanceParams = {
  strength: 1,
  smoothSkin: true,
  autoLighting: true,
  exposureCorrection: true,
  beautyMode: false,
  smoothRadius: 2,
};
const BEAUTY: EnhanceParams = { ...FULL, beautyMode: true };

// Reference skin tones across the range (sRGB), light to dark. The point of the test: the same treatment for all of them.
const SKIN_TONES: readonly [string, number, number, number][] = [
  ['very light', 255, 224, 196],
  ['light', 241, 194, 165],
  ['light-medium', 224, 172, 140],
  ['medium', 198, 134, 100],
  ['medium-dark', 141, 85, 60],
  ['dark', 92, 56, 40],
  ['very dark', 62, 38, 28],
];

/** A frame: skin-coloured "face" disc with texture on a neutral background. */
function frame(
  w: number,
  h: number,
  skin: readonly [number, number, number],
  bg: readonly [number, number, number],
  noise = 6,
) {
  const data = new Uint8ClampedArray(w * h * 4);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 2 * noise;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const inFace = (x - w / 2) ** 2 + (y - h / 2) ** 2 < (Math.min(w, h) / 3) ** 2;
      const [r, g, b] = inFace ? skin : bg;
      const n = rnd();
      const i = (y * w + x) * 4;
      data[i] = r + n;
      data[i + 1] = g + n;
      data[i + 2] = b + n;
      data[i + 3] = 255;
    }
  }
  return data;
}

function run(data: Uint8ClampedArray, w: number, h: number, p: EnhanceParams) {
  const before = new Uint8ClampedArray(data);
  const stats = analyse(data, 1);
  enhanceFrame(data, w, h, p, stats, new Float32Array(w * h));
  return { before, after: data, stats };
}

describe('skin-tone preservation (requirement 3.7)', () => {
  const W = 64;
  const H = 48;
  for (const [name, r, g, b] of SKIN_TONES) {
    it(`${name}: skin hue and chroma stay within tolerance, and the skin is never lightened`, () => {
      const bg: [number, number, number] = [124, 126, 128];
      for (const p of [FULL, BEAUTY]) {
        const data = frame(W, H, [r, g, b], bg);
        const { before, after } = run(data, W, H, p);
        let n = 0;
        let dHue = 0;
        let dChroma = 0;
        let dLuma = 0;
        for (let y = 0; y < H; y += 1) {
          for (let x = 0; x < W; x += 1) {
            if ((x - W / 2) ** 2 + (y - H / 2) ** 2 >= (Math.min(W, H) / 3 - 2) ** 2) continue;
            const i = (y * W + x) * 4;
            const a = hueChroma(before[i]!, before[i + 1]!, before[i + 2]!);
            const c = hueChroma(after[i]!, after[i + 1]!, after[i + 2]!);
            dHue = Math.max(dHue, Math.abs(a.hue - c.hue));
            dChroma = Math.max(dChroma, Math.abs(a.chroma - c.chroma));
            dLuma +=
              lumaOf(after[i]!, after[i + 1]!, after[i + 2]!) - lumaOf(before[i]!, before[i + 1]!, before[i + 2]!);
            n += 1;
          }
        }
        expect(dHue).toBeLessThan(4); // degrees: 8-bit rounding plus the clamped ±3% white balance
        expect(dChroma).toBeLessThan(6); // Cb/Cr units
        // Mean luminance of the skin region does not rise by more than rounding noise: no lightening.
        expect(dLuma / n).toBeLessThan(1.5);
      }
    });
  }

  it('a frame filled by a face is not white-balanced towards grey (skin is excluded from the estimate)', () => {
    const data = frame(W0, H0, [198, 134, 100], [198, 134, 100]);
    const stats = analyse(data, 1);
    expect(stats.gains).toEqual([1, 1, 1]);
    expect(stats.nonSkinShare).toBeLessThan(LIMITS.wbMinNonSkinShare);
  });

  it('the white-balance gains never leave their clamp', () => {
    const data = frame(W0, H0, [200, 150, 120], [60, 90, 200]); // a strongly blue background
    const { gains } = analyse(data, 1);
    for (const g of gains) {
      expect(g).toBeGreaterThanOrEqual(LIMITS.wbMin);
      expect(g).toBeLessThanOrEqual(LIMITS.wbMax);
    }
  });
});
const W0 = 32;
const H0 = 32;

describe('lighting correction', () => {
  it('treats every skin tone alike: the same dark scene gives the same relative brightening, whoever is in it', () => {
    const ratio = (skin: readonly [number, number, number]) => {
      const data = frame(48, 48, skin, [38, 38, 40], 0);
      const { before, after } = run(data, 48, 48, { ...FULL, smoothSkin: false });
      const c = (24 * 48 + 24) * 4; // a pixel inside the face
      return lumaOf(after[c]!, after[c + 1]!, after[c + 2]!) / lumaOf(before[c]!, before[c + 1]!, before[c + 2]!);
    };
    const light = ratio([241, 194, 165]);
    const dark = ratio([92, 56, 40]);
    // Dark skin is never brightened LESS than light skin (light skin may only be held back by highlight protection).
    expect(dark).toBeGreaterThanOrEqual(light - 0.01);
    expect(light).toBeGreaterThanOrEqual(1);
    expect(light).toBeLessThan(LIMITS.maxExposureGain + 0.05);
  });

  it('leaves a well-exposed frame essentially unchanged', () => {
    const data = frame(W0, H0, [224, 172, 140], [128, 128, 128], 0);
    const { before, after } = run(data, W0, H0, { ...FULL, smoothSkin: false });
    let maxDiff = 0;
    for (let i = 0; i < before.length; i += 1) maxDiff = Math.max(maxDiff, Math.abs(before[i]! - after[i]!));
    expect(maxDiff).toBeLessThanOrEqual(6);
  });

  it('brightens an under-exposed frame by a bounded amount', () => {
    const data = frame(W0, H0, [70, 45, 32], [30, 30, 32], 0);
    const mean0 = analyse(data, 1).meanLuma;
    const { after } = run(data, W0, H0, { ...FULL, smoothSkin: false });
    const mean1 = analyse(after, 1).meanLuma;
    expect(mean1).toBeGreaterThan(mean0);
    expect(mean1).toBeLessThanOrEqual(mean0 * LIMITS.maxExposureGain + 2);
  });

  it('does nothing when every effect is off', () => {
    const data = frame(W0, H0, [141, 85, 60], [40, 40, 44]);
    const { before, after } = run(data, W0, H0, {
      ...FULL,
      smoothSkin: false,
      autoLighting: false,
      exposureCorrection: false,
    });
    expect(Array.from(after)).toEqual(Array.from(before));
  });

  it('is never geometric: pixel positions of a sharp edge are kept (no warping)', () => {
    const w = 40;
    const h = 8;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      const v = i % w < 20 ? 40 : 220;
      data.set([v, v, v, 255], i * 4);
    }
    run(data, w, h, FULL);
    expect(data[19 * 4]).toBeLessThan(120);
    expect(data[20 * 4]).toBeGreaterThan(120);
  });
});

describe('skin smoothing', () => {
  it('reduces texture inside skin and leaves strong edges alone', () => {
    const w = 48;
    const h = 48;
    const data = frame(w, h, [224, 172, 140], [20, 20, 20], 10);
    const variance = (d: Uint8ClampedArray) => {
      let s = 0;
      let s2 = 0;
      let n = 0;
      for (let y = 18; y < 30; y += 1) {
        for (let x = 18; x < 30; x += 1) {
          const v = lumaOf(d[(y * w + x) * 4]!, d[(y * w + x) * 4 + 1]!, d[(y * w + x) * 4 + 2]!);
          s += v;
          s2 += v * v;
          n += 1;
        }
      }
      return s2 / n - (s / n) ** 2;
    };
    const { before, after } = run(data, w, h, { ...FULL, autoLighting: false, exposureCorrection: false });
    expect(variance(after)).toBeLessThan(variance(before));
  });

  it('classifies typical skin chroma as skin and a saturated blue as not skin', () => {
    expect(isSkinChroma(105, 150, 150)).toBe(true);
    expect(isSkinChroma(200, 100, 100)).toBe(false);
  });

  it('a box blur keeps the mean of a plane', () => {
    const src = Float32Array.from({ length: 100 }, (_, i) => (i * 7) % 255);
    const out = boxBlur(src, 10, 10, 2);
    const m = (a: Float32Array) => a.reduce((s, v) => s + v, 0) / a.length;
    expect(Math.abs(m(src) - m(out))).toBeLessThan(3);
  });
});

describe('Adaptive Controller tiers and hysteresis', () => {
  const feed = (c: AdaptiveController, ms: number, n: number) => {
    for (let i = 0; i < n; i += 1) c.observe(ms);
  };

  it('starts at the full tier and stays there while frames fit the budget', () => {
    const c = new AdaptiveController();
    feed(c, 8, 500);
    expect(c.tier).toBe(3);
  });

  it('steps down after sustained over-budget frames, not after a single spike', () => {
    const c = new AdaptiveController();
    c.observe(TIER_BUDGET_MS[3] + 30);
    feed(c, 5, 20);
    expect(c.tier).toBe(3);
    feed(c, TIER_BUDGET_MS[3] + 10, ADAPTIVE.downAfter);
    expect(c.tier).toBe(2);
  });

  it('degrades all the way to passthrough on an extremely weak device', () => {
    const c = new AdaptiveController();
    feed(c, 200, ADAPTIVE.downAfter * 6);
    expect(c.tier).toBe(0);
    feed(c, 200, 50);
    expect(c.tier).toBe(0);
  });

  it('does not climb back immediately (cool-down) and climbs only after a long cheap run', () => {
    const c = new AdaptiveController();
    feed(c, 100, ADAPTIVE.downAfter);
    expect(c.tier).toBe(2);
    feed(c, 1, ADAPTIVE.upAfter + 5);
    expect(c.tier).toBe(2); // still cooling down
    feed(c, 1, ADAPTIVE.coolDownFrames + ADAPTIVE.upAfter + 5);
    expect(c.tier).toBe(3);
  });

  it('a forced tier (enhancements off, lost context) ignores measurements until released', () => {
    const c = new AdaptiveController();
    c.force(0);
    feed(c, 1, 1000);
    expect(c.tier).toBe(0);
    c.force(null);
    expect(c.tier).toBe(3);
  });
});
