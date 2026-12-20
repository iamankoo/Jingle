import { expect, test } from '@playwright/test';
import { expectPlaying, registered, startFinding, unique } from './phase7-support';

/** OD-17 in real browsers: two tabs of one person, one call. Runs in Codespaces/CI only. */
test('the searching tab gets the call; a second tab of the same person only says it is elsewhere', async ({
  browser,
}) => {
  const ca = await browser.newContext();
  const cb = await browser.newContext();
  const first = await ca.newPage();
  const partner = await cb.newPage();
  await registered(first, 'owner');
  await registered(partner, 'partner');
  const second = await ca.newPage();
  const keyword = `kw${unique()}`;
  await startFinding(first, keyword);
  // The second tab says so as soon as it loads, and starting from it starts nothing.
  await second.goto('/find');
  await expect(second.getByText('You are in a call in another tab.')).toBeVisible({ timeout: 15_000 });
  await second.getByRole('button', { name: 'Start finding people' }).click();
  await expect(second.getByRole('button', { name: 'Allow camera and microphone' })).toHaveCount(0);
  await expect(second.getByText('You are in a call in another tab.')).toBeVisible();
  await startFinding(partner, keyword);
  await expect(first.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'full', { timeout: 30_000 });
  await expectPlaying(first);
  await expectPlaying(partner);
  await expect(second.getByText('You are in a call in another tab.')).toBeVisible();
  await expect(second.getByTestId('video-remote')).toHaveCount(0);
  await ca.close();
  await cb.close();
});
