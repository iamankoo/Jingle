import { describe, expect, it } from 'vitest';
import { parseTunables } from './tunables';

const geography = [{ id: 'europe', name: 'Europe', countries: [{ code: 'FR', name: 'France' }] }];

describe('web provisional values (D8)', () => {
  it('has the documented defaults', () => {
    expect(parseTunables({})).toEqual({
      chatMaxChars: 1000,
      enhanceIntensity: 50,
      enhanceBudgetMs: [20, 18, 14],
      geography: null,
    });
  });

  it('accepts valid overrides', () => {
    const t = parseTunables({
      JINGLE_PUBLIC_CHAT_MAX_CHARS: '200',
      JINGLE_PUBLIC_ENHANCE_BUDGET_MS: '30,20,10',
      JINGLE_PUBLIC_GEOGRAPHY_JSON: JSON.stringify(geography),
    });
    expect(t).toMatchObject({ chatMaxChars: 200, enhanceBudgetMs: [30, 20, 10], geography });
  });

  it.each([
    ['JINGLE_PUBLIC_CHAT_MAX_CHARS', '1001'],
    ['JINGLE_PUBLIC_ENHANCE_INTENSITY', 'high'],
    ['JINGLE_PUBLIC_ENHANCE_BUDGET_MS', '10,20,30'],
    ['JINGLE_PUBLIC_ENHANCE_BUDGET_MS', '20,18'],
    ['JINGLE_PUBLIC_GEOGRAPHY_JSON', '[]'],
    ['JINGLE_PUBLIC_GEOGRAPHY_JSON', JSON.stringify([...geography, ...geography])],
  ])('rejects %s=%s', (name, value) => {
    expect(() => parseTunables({ [name]: value })).toThrow(name);
  });
});
