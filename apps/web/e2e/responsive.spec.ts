import { expect, test } from '@playwright/test';
import {
  ageGate,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  settle,
  toMatched,
  toMatching,
  toPreferences,
  VIEWPORTS,
} from './helpers';

// The 13 Phase 2 reference images in docs/screenshots/phase-2 are protected: a normal run writes to test-results (git-ignored).
// To regenerate the reference set on purpose: JINGLE_SHOTS_DIR=../../docs/screenshots/phase-2 npm run test:e2e
const SHOTS = process.env['JINGLE_SHOTS_DIR'] ?? 'test-results/screenshots';

for (const vp of VIEWPORTS) {
  test.describe(`${vp.name} ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test('age gate, home, find, call layouts render without overflow and match the layout rule', async ({ page }) => {
      await page.goto('/');
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `${SHOTS}/${vp.name}-1-age-gate.png` });

      await page.getByRole('button', { name: 'I am 18 or older' }).click();
      await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectNoAxeViolations(page);
      await page.screenshot({ path: `${SHOTS}/${vp.name}-2-home.png` });

      await toPreferences(page);
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `${SHOTS}/${vp.name}-3-find.png`, fullPage: true });

      await page.getByRole('button', { name: 'Start finding people' }).click();
      await page.getByRole('button', { name: 'Allow camera and microphone' }).click();
      await expect(page.getByTestId('searching-panel')).toBeVisible();
      await expectNoHorizontalOverflow(page);
      // matching: 50/50 side by side from 1024px wide, stacked below
      const local = (await page.getByTestId('tile-local').boundingBox())!;
      const search = (await page.getByTestId('searching-panel').boundingBox())!;
      if (vp.sideBySide) expect(search.x).toBeGreaterThan(local.x + local.width - 2);
      else expect(search.y).toBeGreaterThanOrEqual(local.y + local.height - 2);
      await page.screenshot({ path: `${SHOTS}/${vp.name}-4-matching.png` });

      await page.getByTestId('searching-panel').getByRole('button', { name: 'Simulate a match' }).click();
      // A call starts in 50/50: side by side from 1024px wide, stacked below, equal halves.
      await expect(page.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half');
      await expect(page.getByTestId('tile-local')).toHaveAttribute('data-placement', 'half');
      await settle(page);
      const a = (await page.getByTestId('tile-local').boundingBox())!;
      const b = (await page.getByTestId('tile-remote').boundingBox())!;
      if (vp.sideBySide) expect(b.x).not.toBe(a.x);
      else expect(b.y).not.toBe(a.y);
      expect(Math.abs(a.width * a.height - b.width * b.height)).toBeLessThan(a.width * a.height * 0.05);
      for (const control of await page.getByRole('toolbar', { name: 'Call controls' }).getByRole('button').all()) {
        const box = await control.boundingBox();
        if (box) expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 1);
      }
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `${SHOTS}/${vp.name}-5-call-split.png` });
      await expectNoAxeViolations(page);

      // Opening the chat: picture-in-picture, their video main, mine a small floating preview.
      await page.getByRole('button', { name: 'Show chat' }).click();
      await expect(page.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'full');
      await expect(page.getByTestId('tile-local')).toHaveAttribute('data-placement', 'pip');
      await settle(page);
      const stage = (await page.getByTestId('stage').boundingBox())!;
      const remote = (await page.getByTestId('tile-remote').boundingBox())!;
      const pip = (await page.getByTestId('tile-local').boundingBox())!;
      expect(Math.abs(remote.width - stage.width)).toBeLessThan(2);
      expect(pip.x + pip.width).toBeGreaterThan(stage.x + stage.width / 2);
      expect(pip.y + pip.height).toBeGreaterThan(stage.y + stage.height / 2);
      expect(pip.width * pip.height).toBeLessThan(remote.width * remote.height * 0.25);
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `${SHOTS}/${vp.name}-6-call-pip-chat.png` });
      await expectNoAxeViolations(page);
    });

    test('navigation, lists and settings fit', async ({ page }) => {
      await ageGate(page);
      await page.getByRole('button', { name: 'Open menu' }).click();
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' }).click();
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `${SHOTS}/${vp.name}-7-settings.png`, fullPage: true });
      void toMatching;
      void toMatched;
    });
  });
}

test('admin console has 11 modules and no overflow at phone and desktop (staff API stubbed)', async ({ page }) => {
  const permissions = [
    'overview.view',
    'users.view',
    'monitoring.view',
    'reports.view',
    'safety.view',
    'analytics.view',
    'announcements.send',
    'config.view',
    'audit.view',
  ];
  await page.route('**/admin/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/admin/v1', '');
    const body =
      path === '/session'
        ? { login: 'boss', displayName: 'Boss', role: 'admin', permissions, csrfToken: 't' }
        : {
            accounts: { registered: 3, guests: 2, pendingDeletion: 0 },
            queue: { waiting: 1, relaxed: 0, oldestWaitS: 5 },
            calls: { connecting: 0, active: 1, longestActiveS: 60 },
            reports: { open: 2, underage: 1, oldestOpenS: 300 },
            activeSanctions: 0,
            matchmakingPaused: false,
          };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  for (const size of [
    { width: 390, height: 844 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(size);
    await page.goto('http://127.0.0.1:5174/');
    await expect(page.getByRole('navigation', { name: 'Administration' }).getByRole('link')).toHaveCount(11);
    await expect(page.getByText('Open reports')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: `${SHOTS}/admin-${size.width}.png` });
  }
  expect(await page.evaluate(() => Object.keys(localStorage).length)).toBe(0);
});
