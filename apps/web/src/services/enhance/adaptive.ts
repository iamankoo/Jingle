/**
 * The Adaptive Controller (Phase 7, task 7.8; camera-enhancements.md): picks the enhancement tier from measured frame cost.
 *
 *   tier 3  full pipeline (lighting, white balance, skin smoothing) at the largest working size
 *   tier 2  lighting and a lighter smoothing at a smaller size
 *   tier 1  lighting only
 *   tier 0  passthrough (the captured frame, no processing)
 *
 * Hysteresis: a tier is left after several CONSECUTIVE over-budget frames, and the next tier up is tried only after a
 * long run of frames that would comfortably fit its budget, and never straight after a step down. Provisional values (OD-23).
 */
import { TUNABLES } from '../../config';

export type Tier = 0 | 1 | 2 | 3;

const [high, middle, low] = TUNABLES.enhanceBudgetMs;
export const TIER_BUDGET_MS: Record<Tier, number> = { 3: high, 2: middle, 1: low, 0: Infinity };
export const TIER_SETTINGS: Record<Tier, { readonly longEdge: number; readonly smoothRadius: number }> = {
  3: { longEdge: 640, smoothRadius: 2 },
  2: { longEdge: 480, smoothRadius: 1 },
  1: { longEdge: 480, smoothRadius: 0 },
  0: { longEdge: 0, smoothRadius: 0 },
};

/**
 * The frame to draw and send: the camera's shape with its longer side bounded, so that a phone in portrait costs the same
 * as a landscape camera. Passthrough (tier 0, no bound of its own) uses the full 640.
 */
export function frameSize(vw: number, vh: number, longEdge: number): { readonly w: number; readonly h: number } {
  const scale = Math.min(1, (longEdge > 0 ? longEdge : 640) / Math.max(vw, vh));
  return { w: Math.round(vw * scale), h: Math.round(vh * scale) };
}

export const ADAPTIVE = {
  /** Consecutive over-budget frames before stepping down. */
  downAfter: 10,
  /** Consecutive frames cheap enough for the next tier before stepping up. */
  upAfter: 150,
  /** A frame is "cheap enough" for the tier above when it costs under this share of that tier's budget. */
  upHeadroom: 0.45,
  /** Frames to wait after a step down before a step up is considered. */
  coolDownFrames: 300,
} as const;

export class AdaptiveController {
  private current: Tier;
  private over = 0;
  private under = 0;
  private cool = 0;
  /** Tier 0 forced by the user (enhancements off) or by a lost context; the controller then stays out of the way. */
  private forced: Tier | null = null;

  constructor(start: Tier = 3) {
    this.current = start;
  }

  get tier(): Tier {
    return this.forced ?? this.current;
  }

  force(tier: Tier | null): void {
    this.forced = tier;
    this.over = this.under = 0;
  }

  /** Feeds the cost of one processed frame; returns the (possibly new) tier. */
  observe(frameMs: number): Tier {
    if (this.forced !== null) return this.forced;
    if (this.cool > 0) this.cool -= 1;
    const budget = TIER_BUDGET_MS[this.current];
    if (frameMs > budget) {
      this.over += 1;
      this.under = 0;
      if (this.over >= ADAPTIVE.downAfter && this.current > 0) {
        this.current = (this.current - 1) as Tier;
        this.over = 0;
        this.cool = ADAPTIVE.coolDownFrames;
      }
      return this.current;
    }
    this.over = 0;
    const above = this.current < 3 ? ((this.current + 1) as Tier) : null;
    if (above !== null && this.cool === 0 && frameMs < TIER_BUDGET_MS[above] * ADAPTIVE.upHeadroom) {
      this.under += 1;
      if (this.under >= ADAPTIVE.upAfter) {
        this.current = above;
        this.under = 0;
      }
    } else this.under = 0;
    return this.current;
  }
}
