import { describe, expect, it } from 'vitest';
import { TIER_SETTINGS, frameSize } from './adaptive';

describe('sent frame size', () => {
  it.each([
    [1280, 720, 3, 640, 360],
    [720, 1280, 3, 360, 640],
    [720, 1280, 2, 270, 480],
    [720, 1280, 0, 360, 640],
    [320, 240, 3, 320, 240],
  ] as const)('%i x %i at tier %i is %i x %i', (vw, vh, tier, w, h) => {
    expect(frameSize(vw, vh, TIER_SETTINGS[tier].longEdge)).toEqual({ w, h });
  });
});
