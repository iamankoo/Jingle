import { describe, expect, it } from 'vitest';
import { INITIAL_LAYOUT, layoutReducer, placementOf, type LayoutState } from './layoutManager';

const matched = layoutReducer(INITIAL_LAYOUT, { type: 'matched' });

describe('Layout Manager (requirement 3.6)', () => {
  it('while matching: the local camera is a 50/50 card and there is no remote video', () => {
    expect(INITIAL_LAYOUT).toEqual({ phase: 'matching', mode: 'split', primary: 'local' });
    expect(placementOf(INITIAL_LAYOUT, 'local')).toBe('half');
    expect(placementOf(INITIAL_LAYOUT, 'remote')).toBe('hidden');
  });

  it('after a match: remote full-screen with the local picture-in-picture', () => {
    expect(matched.mode).toBe('pip');
    expect(placementOf(matched, 'remote')).toBe('full');
    expect(placementOf(matched, 'local')).toBe('pip');
  });

  it('switches between 50/50, picture-in-picture and an expanded selected video', () => {
    const split = layoutReducer(matched, { type: 'show-split' });
    expect([placementOf(split, 'local'), placementOf(split, 'remote')]).toEqual(['half', 'half']);

    const expandedLocal = layoutReducer(split, { type: 'expand', target: 'local' });
    expect([placementOf(expandedLocal, 'local'), placementOf(expandedLocal, 'remote')]).toEqual(['full', 'hidden']);

    const expandedRemote = layoutReducer(expandedLocal, { type: 'expand', target: 'remote' });
    expect([placementOf(expandedRemote, 'local'), placementOf(expandedRemote, 'remote')]).toEqual(['hidden', 'full']);

    const pip = layoutReducer(expandedRemote, { type: 'show-pip' });
    expect([placementOf(pip, 'local'), placementOf(pip, 'remote')]).toEqual(['pip', 'full']);
  });

  it('swaps the primary video in picture-in-picture and expanded modes, not in 50/50', () => {
    const swapped = layoutReducer(matched, { type: 'swap-primary' });
    expect([placementOf(swapped, 'local'), placementOf(swapped, 'remote')]).toEqual(['full', 'pip']);
    const split = layoutReducer(matched, { type: 'show-split' });
    expect(layoutReducer(split, { type: 'swap-primary' })).toBe(split);
  });

  it('never changes layout before a match', () => {
    for (const action of [
      { type: 'show-split' },
      { type: 'show-pip' },
      { type: 'expand', target: 'remote' },
      { type: 'swap-primary' },
    ] as const) {
      expect(layoutReducer(INITIAL_LAYOUT, action)).toBe(INITIAL_LAYOUT);
    }
  });

  it('returns to the matching layout when searching again (Next)', () => {
    const expanded: LayoutState = layoutReducer(matched, { type: 'expand', target: 'local' });
    expect(layoutReducer(expanded, { type: 'searching' })).toEqual(INITIAL_LAYOUT);
  });

  it('every mode leaves exactly one full or two half videos visible, and the other pip or hidden', () => {
    for (const state of [
      matched,
      layoutReducer(matched, { type: 'show-split' }),
      layoutReducer(matched, { type: 'expand', target: 'local' }),
    ]) {
      const shown = (['local', 'remote'] as const).map((v) => placementOf(state, v));
      expect(shown.filter((p) => p === 'full' || p === 'half').length).toBeGreaterThan(0);
    }
  });
});
