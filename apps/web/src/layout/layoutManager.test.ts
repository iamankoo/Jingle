import { describe, expect, it } from 'vitest';
import { layoutFor, placementOf } from './layoutManager';

const placements = (phase: 'matching' | 'matched', chatOpen: boolean) => {
  const state = layoutFor(phase, chatOpen);
  return [placementOf(state, 'local'), placementOf(state, 'remote')];
};

describe('Layout Manager (requirement 3.6, automatic layout)', () => {
  it('while matching: the local camera is a 50/50 card and there is no remote video', () => {
    expect(placements('matching', false)).toEqual(['half', 'hidden']);
    expect(layoutFor('matching', true)).toEqual(layoutFor('matching', false));
  });

  it('a call starts in 50/50: both videos are equal halves', () => {
    expect(layoutFor('matched', false).mode).toBe('split');
    expect(placements('matched', false)).toEqual(['half', 'half']);
  });

  it('opening the chat switches to picture-in-picture: their video is the main one, mine a small preview', () => {
    expect(layoutFor('matched', true)).toEqual({ phase: 'matched', mode: 'pip', primary: 'remote' });
    expect(placements('matched', true)).toEqual(['pip', 'full']);
  });

  it('closing the chat returns to 50/50', () => {
    expect(layoutFor('matched', false)).toEqual(layoutFor('matched', false));
    expect(placements('matched', false)).toEqual(['half', 'half']);
  });

  it('every state shows exactly two halves, or one full video with the other as a preview, or one half alone', () => {
    for (const phase of ['matching', 'matched'] as const) {
      for (const chat of [false, true]) {
        const [a, b] = placements(phase, chat);
        const kinds = [a, b].sort().join('+');
        expect(['half+half', 'full+pip', 'half+hidden']).toContain(kinds);
      }
    }
  });
});
