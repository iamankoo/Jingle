/* eslint-disable @typescript-eslint/no-non-null-assertion -- typed-array indices are in range by construction */
/**
 * Camera enhancement, pixel stage (Phase 7, task 7.8; camera-enhancements.md; requirement 3.7).
 *
 * Classical, fully on-device techniques on RGBA frames (OD-23 interim: no face-detection model, so nothing here
 * can identify anyone). Every operation works on LUMINANCE only, in YCbCr, and leaves each pixel's chroma
 * (Cb, Cr) exactly as captured, so skin hue and saturation are preserved by construction. The white-balance step is the
 * only one that touches colour; it is clamped to a few per cent and never estimated from skin-coloured pixels.
 *
 * Not implemented, by policy: skin lightening or whitening, any change of face geometry, any identity change.
 */

export interface EnhanceParams {
  /** 0..1: how strongly each active effect is applied. */
  readonly strength: number;
  readonly smoothSkin: boolean;
  readonly autoLighting: boolean;
  readonly exposureCorrection: boolean;
  readonly beautyMode: boolean;
  /** Blur radius of the smoothing stage in pixels (the tier sets it; 0 disables smoothing). */
  readonly smoothRadius: number;
}

/** Above this output level a brightening gain is compressed, so lifting a dark scene cannot clip bright areas. */
const HIGHLIGHT_KNEE = 180;

/** The luminance reported when the scene cannot be measured: inside the no-correction band. */
export const NEUTRAL_LUMA = 128;

export interface FrameStats {
  readonly meanLuma: number;
  readonly gains: readonly [number, number, number];
  readonly nonSkinShare: number;
}

/** The limits that keep the correction subtle and skin-safe. Tested. */
export const LIMITS = {
  /** Brighten only an under-exposed frame, to this mean luminance at most. */
  exposureTarget: 112,
  maxExposureGain: 1.35,
  /** Pull an over-exposed frame down only slightly. */
  overExposedAbove: 190,
  minExposureGain: 0.85,
  /** White balance: per-channel gain range, applied only when enough non-skin pixels exist to measure the cast. */
  wbMin: 0.97,
  wbMax: 1.03,
  wbMinNonSkinShare: 0.2,
  /** Smoothing never moves a pixel's luminance by more than this, and leaves strong edges alone. */
  smoothMaxShift: 18,
  edgeThreshold: 22,
} as const;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const byte = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

export const lumaOf = (r: number, g: number, b: number): number => 0.299 * r + 0.587 * g + 0.114 * b;
export const cbOf = (r: number, g: number, b: number): number => 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
export const crOf = (r: number, g: number, b: number): number => 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

/** The classic chroma-box skin likelihood. It selects pixels to PROTECT or SMOOTH; it never recolours them. */
export const isSkinChroma = (cb: number, cr: number, y: number): boolean =>
  y > 35 && cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173;

/** Hue angle (degrees) and chroma magnitude of a pixel, for the preservation tests. */
export function hueChroma(r: number, g: number, b: number): { hue: number; chroma: number } {
  const cb = cbOf(r, g, b) - 128;
  const cr = crOf(r, g, b) - 128;
  return { hue: (Math.atan2(cr, cb) * 180) / Math.PI, chroma: Math.hypot(cb, cr) };
}

/** Frame statistics from a sample of the pixels (every `step`-th). */
export function analyse(data: Uint8ClampedArray, step = 4): FrameStats {
  let n = 0;
  let sumSceneY = 0;
  let nonSkin = 0;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (let i = 0; i < data.length; i += 4 * step) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const y = lumaOf(r, g, b);
    n += 1;
    if (!isSkinChroma(cbOf(r, g, b), crOf(r, g, b), y)) {
      nonSkin += 1;
      sumSceneY += y;
      sr += r;
      sg += g;
      sb += b;
    }
  }
  const share = n === 0 ? 0 : nonSkin / n;
  let gains: [number, number, number] = [1, 1, 1];
  if (share >= LIMITS.wbMinNonSkinShare && nonSkin > 0) {
    // Gray-world on the NON-skin pixels only, so a face-filled frame is never "corrected" towards grey.
    const mean = (sr + sg + sb) / (3 * nonSkin);
    gains = [
      clamp(mean / (sr / nonSkin || 1), LIMITS.wbMin, LIMITS.wbMax),
      clamp(mean / (sg / nonSkin || 1), LIMITS.wbMin, LIMITS.wbMax),
      clamp(mean / (sb / nonSkin || 1), LIMITS.wbMin, LIMITS.wbMax),
    ];
  }
  // Exposure is judged from the SCENE (non-skin pixels) only. A face filling the frame therefore never changes how much a
  // frame is brightened: the same scene gets the same correction whatever the skin tone of the person in it. With too
  // little scene to measure, the frame is treated as correctly exposed.
  const meanLuma = share >= LIMITS.wbMinNonSkinShare && nonSkin > 0 ? sumSceneY / nonSkin : NEUTRAL_LUMA;
  return { meanLuma, gains, nonSkinShare: share };
}

/**
 * The luminance lookup table of the lighting stage: a pure MULTIPLICATIVE gain (no tone curve). A curve such as a gamma
 * lift raises dark values proportionally more than light ones, which would treat dark skin differently from light skin;
 * a gain changes every luminance by the same ratio. Identity for a well-exposed frame.
 */
export function lumaTable(meanLuma: number, p: EnhanceParams): Uint8Array {
  const table = new Uint8Array(256);
  let gain = 1;
  if (meanLuma > 0 && meanLuma < LIMITS.exposureTarget && (p.autoLighting || p.exposureCorrection)) {
    gain = 1 + (clamp(LIMITS.exposureTarget / meanLuma, 1, LIMITS.maxExposureGain) - 1) * p.strength;
  } else if (meanLuma > LIMITS.overExposedAbove && p.exposureCorrection) {
    gain = 1 - (1 - clamp(LIMITS.overExposedAbove / meanLuma, LIMITS.minExposureGain, 1)) * p.strength;
  }
  for (let i = 0; i < 256; i += 1) {
    let o = i * gain;
    if (gain > 1 && o > HIGHLIGHT_KNEE) o = HIGHLIGHT_KNEE + (o - HIGHLIGHT_KNEE) * 0.4; // brightening never clips highlights
    table[i] = byte(o);
  }
  return table;
}

/**
 * Applies lighting, optional skin smoothing and the (clamped) white balance, in place. `stats` come from `analyse`.
 * `scratch` must hold width*height floats; it is reused between frames.
 */
export function enhanceFrame(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  p: EnhanceParams,
  stats: FrameStats,
  scratch: Float32Array,
): void {
  const table = lumaTable(stats.meanLuma, p);
  const wb = p.autoLighting ? stats.gains.map((g) => 1 + (g - 1) * p.strength) : [1, 1, 1];
  const lightingOn = p.autoLighting || p.exposureCorrection;
  const smoothing = p.smoothSkin && p.smoothRadius > 0;
  const n = width * height;

  // 1. white balance (clamped, skin never used to estimate it) and capture the luminance plane.
  for (let px = 0, i = 0; px < n; px += 1, i += 4) {
    let r = data[i]!;
    let g = data[i + 1]!;
    let b = data[i + 2]!;
    if (lightingOn && (wb[0] !== 1 || wb[1] !== 1 || wb[2] !== 1)) {
      r = byte(r * wb[0]!);
      g = byte(g * wb[1]!);
      b = byte(b * wb[2]!);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
    scratch[px] = lumaOf(r, g, b);
  }

  // 2. a box-blurred luminance plane for the smoothing stage.
  let blurred: Float32Array | null = null;
  if (smoothing) blurred = boxBlur(scratch, width, height, p.smoothRadius);

  // 3. luminance-only changes: Cb and Cr of every pixel are carried over unchanged.
  const smoothAmount = clamp(p.strength * (p.beautyMode ? 0.85 : 0.55), 0, 1);
  for (let px = 0, i = 0; px < n; px += 1, i += 4) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const y = scratch[px]!;
    const cb = cbOf(r, g, b) - 128;
    const cr = crOf(r, g, b) - 128;
    let y2 = y;
    if (smoothing && blurred && isSkinChroma(cb + 128, cr + 128, y)) {
      const diff = blurred[px]! - y;
      if (Math.abs(diff) < LIMITS.edgeThreshold) {
        y2 = y + clamp(diff * smoothAmount, -LIMITS.smoothMaxShift, LIMITS.smoothMaxShift);
      }
    }
    if (lightingOn) y2 = table[byte(y2)]!;
    if (y2 === y) continue;
    // Same Cb/Cr, new Y.
    data[i] = byte(y2 + 1.402 * cr);
    data[i + 1] = byte(y2 - 0.344136 * cb - 0.714136 * cr);
    data[i + 2] = byte(y2 + 1.772 * cb);
  }
}

/** Separable box blur of one float plane (running sums; edges clamp). */
export function boxBlur(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const span = 2 * radius + 1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let k = -radius; k <= radius; k += 1) sum += src[row + clamp(k, 0, width - 1)]!;
    for (let x = 0; x < width; x += 1) {
      tmp[row + x] = sum / span;
      sum += src[row + Math.min(x + radius + 1, width - 1)]! - src[row + Math.max(x - radius, 0)]!;
    }
  }
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let k = -radius; k <= radius; k += 1) sum += tmp[clamp(k, 0, height - 1) * width + x]!;
    for (let y = 0; y < height; y += 1) {
      out[y * width + x] = sum / span;
      sum += tmp[Math.min(y + radius + 1, height - 1) * width + x]! - tmp[Math.max(y - radius, 0) * width + x]!;
    }
  }
  return out;
}
