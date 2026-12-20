import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** The prototype wording belongs to mock mode only; in real mode it would tell the user that nothing is real. */
describe('prototype wording', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const banner = async (mode: string) => {
    vi.stubEnv('JINGLE_PUBLIC_API_MODE', mode);
    vi.resetModules();
    const { MockBanner } = await import('./features/shell/MockBanner');
    return render(<MockBanner />).container.textContent;
  };

  it('is shown with mock services', async () => {
    expect(await banner('mock')).toContain('mock data only');
  });

  it('is not shown in real mode', async () => {
    expect(await banner('real')).toBe('');
  });
});
