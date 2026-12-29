import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionPreview } from './ConnectionPreview';
import { PREVIEW_INTERVAL_MS } from './previewRotation';

const image = (kind: 'boy' | 'girl') => Number(screen.getByTestId(`preview-card-${kind}`).getAttribute('data-image'));
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
function setVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setVisibility('visible');
});

describe('home page preview cards', () => {
  it('shows exactly two image cards: one boy and one girl, each one of five images', () => {
    render(<ConnectionPreview />);
    const cards = screen.getAllByTestId(/^preview-card-/);
    expect(cards).toHaveLength(2);
    for (const kind of ['boy', 'girl'] as const) {
      const n = image(kind);
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(5);
      expect(screen.getByTestId(`preview-card-${kind}`).querySelector('img')).toHaveAttribute(
        'src',
        `/previews/${kind}-${n}.jpg`,
      );
    }
  });

  it('says they are illustrative previews, not real people or people online', () => {
    render(<ConnectionPreview />);
    expect(screen.getByText(/Illustrative profile previews/)).toHaveTextContent(/not real people/);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('changes each card independently every 15 seconds and never repeats the image it just showed', () => {
    render(<ConnectionPreview />);
    const seen = { boy: [image('boy')], girl: [image('girl')] };
    advance(PREVIEW_INTERVAL_MS - 1);
    expect([image('boy'), image('girl')]).toEqual([seen.boy[0], seen.girl[0]]); // not before 15 s
    for (let step = 0; step < 40; step++) {
      advance(step === 0 ? 1 : PREVIEW_INTERVAL_MS);
      for (const kind of ['boy', 'girl'] as const) {
        const now = image(kind);
        expect(now).not.toBe(seen[kind].at(-1));
        seen[kind].push(now);
      }
    }
    // Independent: over 40 rounds the two sequences are not identical.
    expect(seen.boy.join()).not.toBe(seen.girl.join());
  });

  it('cross-fades: the previous image stays underneath until the fade is over', () => {
    render(<ConnectionPreview />);
    const card = screen.getByTestId('preview-card-boy');
    expect(card.querySelectorAll('img')).toHaveLength(1);
    advance(PREVIEW_INTERVAL_MS);
    expect(card.querySelectorAll('img')).toHaveLength(2);
    expect(card.querySelector('.preview-fade-in')).not.toBeNull();
    advance(1000);
    expect(card.querySelectorAll('img')).toHaveLength(1);
  });

  it('stops rotating while the page is hidden and carries on when it is visible again', () => {
    render(<ConnectionPreview />);
    const frame = screen.getByTestId('connection-preview');
    expect(frame).toHaveAttribute('data-rotating', 'true');
    setVisibility('hidden');
    expect(frame).toHaveAttribute('data-rotating', 'false');
    const before = [image('boy'), image('girl')];
    advance(PREVIEW_INTERVAL_MS * 5);
    expect([image('boy'), image('girl')]).toEqual(before);
    expect(vi.getTimerCount()).toBe(0); // no interval is left running in the background
    setVisibility('visible');
    expect(frame).toHaveAttribute('data-rotating', 'true');
    advance(PREVIEW_INTERVAL_MS);
    expect(image('boy')).not.toBe(before[0]);
  });

  it('removes its timers when it leaves the page', () => {
    const { unmount } = render(<ConnectionPreview />);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
