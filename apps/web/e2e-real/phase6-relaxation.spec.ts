import { expect, test, type Page } from '@playwright/test';
import { expectPlaying, registered, unique } from './phase7-support';

/**
 * J6 (Phases.md Phase 6, section D): users whose language preferences do not overlap are NOT matched while the preferred
 * stage lasts and ARE matched after the 45-second relaxation, as soft preferences (never filters). Two real browsers, real
 * queue and workers. Takes about a minute.
 */
async function findWithLanguage(page: Page, language: string) {
  await page.goto('/find');
  await page.getByLabel('Add a keyword').fill(`kw${unique()}`); // a different keyword each: nothing shared
  await page.keyboard.press('Enter');
  await page.getByRole('checkbox', { name: language, exact: true }).check();
  await page.getByRole('button', { name: 'Start finding people' }).click();
  await page.getByRole('button', { name: 'Allow camera and microphone' }).click();
}

// Language selection was removed from Find People (UI corrections round 1), so the browser can no longer send a language
// preference and this journey cannot be driven through the UI. The server's relaxation by language and keyword is covered by the
// integration tests (apps/server, real PostgreSQL and Valkey). Restore this test if language selection returns.
test.fixme('J6: users with different languages wait, then are matched after the 45-second relaxation', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const ca = await browser.newContext();
  const cb = await browser.newContext();
  const a = await ca.newPage();
  const b = await cb.newPage();
  const frames: string[] = [];
  for (const p of [a, b]) {
    p.on('websocket', (ws) => ws.on('framereceived', (f) => frames.push(String(f.payload))));
  }
  await registered(a, 'lang-a');
  await registered(b, 'lang-b');
  const started = Date.now();
  await findWithLanguage(a, 'English');
  await findWithLanguage(b, 'French');
  await expect(a.getByTestId('searching-panel')).toBeVisible();
  // Preferred stage: not matched (nothing is shared), and nobody is told about a widening yet.
  await a.waitForTimeout(20_000);
  expect(frames.some((f) => f.includes('"match.found"'))).toBe(false);
  expect(frames.some((f) => f.includes('"match.relaxed"'))).toBe(false);
  // After 45 seconds the preference relaxes and the pair forms.
  await expect.poll(() => frames.some((f) => f.includes('"match.relaxed"')), { timeout: 60_000 }).toBe(true);
  await expect(a.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half', { timeout: 30_000 });
  await expect(b.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half', { timeout: 30_000 });
  const seconds = Math.round((Date.now() - started) / 1000);
  test.info().annotations.push({ type: 'matched after (s)', description: String(seconds) });
  console.log(`relaxation: matched after ${seconds} s`);
  expect(seconds).toBeGreaterThanOrEqual(40);
  await expectPlaying(a);
  await ca.close();
  await cb.close();
});
