/**
 * The home page shows two illustrative profile cards: one boy and one girl, each picked at random from five images and
 * replaced independently every 15 seconds. These are pictures only, not real people and not people online.
 */
export const PREVIEW_COUNT = 5;
export const PREVIEW_INTERVAL_MS = 15_000;
export const PREVIEW_FADE_MS = 600;

export type PreviewKind = 'boy' | 'girl';
export const previewSrc = (kind: PreviewKind, index: number): string => `/previews/${kind}-${index + 1}.jpg`;

/**
 * A random image index below `count`, never equal to `current` while another choice exists.
 * `random` returns a number in [0, 1) and is injectable so the choice can be tested.
 */
export function pickImage(count: number, current: number | null, random: () => number = Math.random): number {
  if (count <= 1 || current === null || current < 0 || current >= count) return Math.floor(random() * count);
  // One draw among the other images: no retry loop, and no repeat.
  const offset = 1 + Math.floor(random() * (count - 1));
  return (current + offset) % count;
}
