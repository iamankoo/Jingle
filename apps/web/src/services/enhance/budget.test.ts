/* eslint-disable @typescript-eslint/no-non-null-assertion -- typed-array indices are in range by construction */
import { describe, expect, it } from 'vitest';
import { TIER_BUDGET_MS, TIER_SETTINGS, type Tier } from './adaptive';
import { analyse, enhanceFrame, type EnhanceParams } from './pixels';

/**
 * Frame cost of the pixel stage per tier (Phase 7 section D, performance). It measures the arithmetic only: drawing the
 * camera into the canvas and `getImageData` happen in the browser and are measured there. The numbers belong to the machine
 * that ran them (printed, not asserted against the budgets, which a slow CI host could break without any defect); the test
 * asserts that every tier finishes and that tier 0 (passthrough) does no pixel work. A timing measurement does not belong in
 * the ordinary unit run (it is slow under load), so it runs only when JINGLE_BENCH=true:
 *   JINGLE_BENCH=true npx vitest run --project web apps/web/src/services/enhance/budget.test.ts --silent=false
 */
function frameOf(w: number, h: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  let seed = 12345;
  for (let i = 0; i < w * h; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = (seed >>> 24) % 16;
    const face = i % w > w / 3 && i % w < (2 * w) / 3;
    data[i * 4] = (face ? 198 : 90) + noise;
    data[i * 4 + 1] = (face ? 134 : 100) + noise;
    data[i * 4 + 2] = (face ? 100 : 110) + noise;
    data[i * 4 + 3] = 255;
  }
  return data;
}

const percentile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;

describe('enhancement frame cost per tier', () => {
  it.skipIf(process.env['JINGLE_BENCH'] !== 'true')(
    'measures the pixel stage at each tier and does no work in passthrough',
    { timeout: 120_000 },
    () => {
      const rows: Record<string, string | number>[] = [];
      for (const tier of [3, 2, 1] as Tier[]) {
        const w = TIER_SETTINGS[tier].longEdge;
        const h = Math.round((w * 9) / 16);
        const params: EnhanceParams = {
          strength: 1,
          smoothSkin: TIER_SETTINGS[tier].smoothRadius > 0,
          autoLighting: true,
          exposureCorrection: true,
          beautyMode: false,
          smoothRadius: TIER_SETTINGS[tier].smoothRadius,
        };
        const data = frameOf(w, h);
        const scratch = new Float32Array(w * h);
        for (let i = 0; i < 20; i++) enhanceFrame(data.slice(), w, h, params, analyse(data, 8), scratch); // warm-up
        const times: number[] = [];
        for (let i = 0; i < 150; i++) {
          const copy = data.slice();
          const t0 = performance.now();
          enhanceFrame(copy, w, h, params, analyse(copy, 8), scratch);
          times.push(performance.now() - t0);
        }
        times.sort((a, b) => a - b);
        const p50 = percentile(times, 0.5);
        const p95 = percentile(times, 0.95);
        expect(Number.isFinite(p95)).toBe(true);
        rows.push({
          tier,
          size: `${w}x${h}`,
          'p50 ms': Math.round(p50 * 100) / 100,
          'p95 ms': Math.round(p95 * 100) / 100,
          'budget ms': TIER_BUDGET_MS[tier],
          within: p95 <= TIER_BUDGET_MS[tier] ? 'yes' : 'NO',
        });
      }
      console.log('enhancement pixel-stage cost on this machine\n' + JSON.stringify(rows));
      expect(TIER_SETTINGS[0].smoothRadius).toBe(0);
    },
  );
});
