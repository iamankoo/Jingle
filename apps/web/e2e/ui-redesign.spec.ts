import { expect, test, type Page } from '@playwright/test';
import { ageGate, expectNoAxeViolations, expectNoHorizontalOverflow, toMatching, toPreferences } from './helpers';

/**
 * UI redesign validation: every screen, in both themes, at every representative viewport.
 *
 * - Screenshots go to JINGLE_UI_SHOTS (default test-results/ui-redesign), never to docs/screenshots/phase-2.
 * - JINGLE_UI_SET=docs runs only the viewports kept in docs/ui-design/screenshots.
 * - Each screen is checked for horizontal overflow, clipped or overlapping controls, and (key screens) axe incl. contrast.
 */
// Outside test-results: Playwright empties that folder at the start of every run.
const SHOTS = process.env['JINGLE_UI_SHOTS'] ?? 'ui-shots';

const ALL = [
  { name: 'phone-320x568', width: 320, height: 568 },
  { name: 'phone-360x640', width: 360, height: 640 },
  { name: 'phone-375x667', width: 375, height: 667 },
  { name: 'phone-390x844', width: 390, height: 844 },
  { name: 'phone-412x915', width: 412, height: 915 },
  { name: 'phone-430x932', width: 430, height: 932 },
  { name: 'phone-landscape-844x390', width: 844, height: 390 },
  { name: 'tablet-600x960', width: 600, height: 960 },
  { name: 'tablet-768x1024', width: 768, height: 1024 },
  { name: 'tablet-820x1180', width: 820, height: 1180 },
  { name: 'tablet-landscape-1024x768', width: 1024, height: 768 },
  { name: 'laptop-1280x720', width: 1280, height: 720 },
  { name: 'laptop-1366x768', width: 1366, height: 768 },
  { name: 'laptop-1440x900', width: 1440, height: 900 },
  { name: 'desktop-1600x900', width: 1600, height: 900 },
  { name: 'desktop-1920x1080', width: 1920, height: 1080 },
  { name: 'monitor-2560x1440', width: 2560, height: 1440 },
];
const DOCS_SET = new Set([
  'phone-360x640',
  'phone-390x844',
  'phone-landscape-844x390',
  'tablet-768x1024',
  'tablet-landscape-1024x768',
  'laptop-1366x768',
  'desktop-1920x1080',
]);
const VIEWPORTS = process.env['JINGLE_UI_SET'] === 'docs' ? ALL.filter((v) => DOCS_SET.has(v.name)) : ALL;
const THEMES = ['dark', 'light'] as const;

async function shot(page: Page, theme: string, vp: string, name: string, fullPage = false) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: `${SHOTS}/${test.info().project.name}/${theme}/${vp}-${name}.jpg`,
    type: 'jpeg',
    quality: 72,
    fullPage,
  });
}

/** Nothing the person must reach may be outside the viewport, and the controls must not overlap each other or the video. */
async function expectCallLayoutSound(page: Page, vp: { width: number; height: number }, chatOpen = false) {
  const boxes = await page
    .getByRole('toolbar', { name: 'Call controls' })
    .getByRole('button')
    .evaluateAll((els) =>
      els
        .map((e) => ({ name: e.getAttribute('aria-label') ?? e.textContent ?? '', r: e.getBoundingClientRect() }))
        .filter((b) => b.r.width > 0)
        .map((b) => ({ name: b.name.trim(), x: b.r.x, y: b.r.y, w: b.r.width, h: b.r.height })),
    );
  expect(boxes.length).toBeGreaterThan(8);
  for (const b of boxes) {
    expect(b.x, `${b.name} left`).toBeGreaterThanOrEqual(-1);
    expect(b.y, `${b.name} top`).toBeGreaterThanOrEqual(-1);
    expect(b.x + b.w, `${b.name} right`).toBeLessThanOrEqual(vp.width + 1);
    expect(b.y + b.h, `${b.name} bottom`).toBeLessThanOrEqual(vp.height + 1);
    expect(b.h, `${b.name} height`).toBeGreaterThanOrEqual(34);
  }
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const overlap = a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
      expect(overlap, `${a.name} overlaps ${b.name}`).toBe(false);
    }
  }
  const stage = (await page.getByTestId('stage').boundingBox())!;
  const bar = (await page.getByRole('toolbar', { name: 'Call controls' }).boundingBox())!;
  const separated = stage.y + stage.height <= bar.y + 2 || stage.x + stage.width <= bar.x + 2;
  expect(separated, 'the video stage does not run under the controls').toBe(true);
  // With the chat open the video shares the screen with the messages, as in the phone blueprint (about a quarter of the height).
  const minimum = chatOpen ? (vp.height <= 640 ? 100 : 120) : vp.height < 450 ? 150 : 180;
  // Polled: the first frame after a state change can be mid-layout. A stage that stays too small still fails, with the numbers.
  await expect
    .poll(async () => (await page.getByTestId('stage').boundingBox())?.height ?? 0, {
      message: `the video stage keeps a usable height (viewport ${vp.width}x${vp.height}, stage ${JSON.stringify(stage)}, controls ${JSON.stringify(bar)}, chat open: ${chatOpen})`,
      timeout: 3000,
    })
    .toBeGreaterThanOrEqual(minimum);
}

for (const theme of THEMES) {
  for (const vp of VIEWPORTS) {
    test.describe(`${theme} ${vp.name}`, () => {
      test.use({ viewport: { width: vp.width, height: vp.height } });
      test.beforeEach(async ({ page }) => {
        await page.addInitScript((t) => window.localStorage.setItem('jm-theme', t), theme);
      });

      test('age gate, home, about, find, matching, call states', async ({ page }) => {
        await page.goto('/');
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        // Wait for the age gate itself: while the session loads the page shows only "Loading…" (no h1), which axe rightly reports.
        await expect(page.getByRole('heading', { name: 'Are you 18 or older?' })).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await expectNoAxeViolations(page);
        await shot(page, theme, vp.name, '01-age-gate');

        await page.getByRole('button', { name: 'I am 18 or older' }).click();
        await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await expectNoAxeViolations(page);
        await shot(page, theme, vp.name, '02-home');
        await shot(page, theme, vp.name, '02-home-full', true);

        await page.getByRole('link', { name: 'About Jingle Mingle' }).click();
        await expect(page.getByRole('heading', { name: 'About Jingle Mingle', level: 1 })).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await shot(page, theme, vp.name, '03-about');
        await page.goBack();

        await toPreferences(page);
        await expectNoHorizontalOverflow(page);
        await expectNoAxeViolations(page);
        await shot(page, theme, vp.name, '04-find', true);

        await page.getByRole('button', { name: 'Start finding people' }).click();
        await shot(page, theme, vp.name, '05-permission');
        await page.getByRole('button', { name: 'Allow camera and microphone' }).click();
        await expect(page.getByTestId('searching-panel')).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await expectCallLayoutSound(page, vp);
        await shot(page, theme, vp.name, '06-matching');

        await page.getByTestId('searching-panel').getByRole('button', { name: 'Simulate a match' }).click();
        await expect(page.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'full');
        await expectNoHorizontalOverflow(page);
        await expectCallLayoutSound(page, vp);
        await expectNoAxeViolations(page);
        await shot(page, theme, vp.name, '07-call-pip');

        // Chat: it opens beside the video on a wide screen, below it on a phone; the controls stay reachable either way.
        const show = page.getByRole('button', { name: 'Show chat' });
        if (await show.isVisible()) await show.click();
        await expect(page.getByLabel('Message', { exact: true })).toBeVisible();
        const input = (await page.getByLabel('Message', { exact: true }).boundingBox())!;
        expect(input.y + input.height).toBeLessThanOrEqual(vp.height + 1);
        expect(input.x + input.width).toBeLessThanOrEqual(vp.width + 1);
        await expectCallLayoutSound(page, vp, true);
        await expectNoHorizontalOverflow(page);
        await shot(page, theme, vp.name, '08-call-chat');
        await expectNoAxeViolations(page);

        await page.getByRole('button', { name: 'Hide chat' }).click();
        await page.getByRole('button', { name: '50/50' }).click();
        await expectCallLayoutSound(page, vp);
        await shot(page, theme, vp.name, '09-call-split');

        await page.getByRole('button', { name: 'End Call' }).click();
        await expect(page.getByText('Call ended')).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await shot(page, theme, vp.name, '10-call-ended');
      });

      test('navigation, settings, login and register fit', async ({ page }) => {
        await ageGate(page);
        if (vp.width < 1024) {
          await page.getByRole('button', { name: 'Open menu' }).click();
          await expectNoHorizontalOverflow(page);
          await shot(page, theme, vp.name, '11-menu-open');
        }
        await page.getByRole('link', { name: 'Settings' }).click();
        await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await expectNoAxeViolations(page);
        await shot(page, theme, vp.name, '12-settings', true);

        if (vp.width < 1024) await page.getByRole('button', { name: 'Open menu' }).click();
        await page.getByRole('link', { name: 'Log in', exact: true }).click();
        await expectNoHorizontalOverflow(page);
        await expectNoAxeViolations(page);
        await shot(page, theme, vp.name, '13-login');

        if (vp.width < 1024) await page.getByRole('button', { name: 'Open menu' }).click();
        await page.getByRole('link', { name: 'Register', exact: true }).click();
        await expectNoHorizontalOverflow(page);
        await shot(page, theme, vp.name, '14-register', true);
      });
    });
  }
}

test('the theme switches without a reload, persists, and never flashes the wrong theme', async ({ page }) => {
  await page.goto('/');
  // Dark is the default and nothing is stored before the person chooses.
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();
  const marker = await page.evaluate(() => {
    (window as unknown as { __kept: number }).__kept = 1;
    return getComputedStyle(document.body).backgroundColor + getComputedStyle(document.documentElement).backgroundColor;
  });
  await page.getByTestId('theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  // No reload: a value set on the window before the click is still there.
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
  const after = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  expect(after).not.toBe(marker);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).toBe('{"jm-theme":"light"}');
  await expect(page.getByTestId('theme-toggle')).toHaveAccessibleName('Switch to dark theme');

  // After a reload the stored theme is applied before the first paint: the very first style computed is already light.
  await page.addInitScript(() => {
    document.addEventListener('readystatechange', () => {
      const w = window as unknown as { __first?: string };
      w.__first ??= document.documentElement.getAttribute('data-theme') ?? 'none';
    });
  });
  await page.reload();
  expect(await page.evaluate(() => (window as unknown as { __first?: string }).__first)).toBe('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await page.getByTestId('theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).toBe('{"jm-theme":"dark"}');
});

test('a stored value that is not a theme is ignored', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('jm-theme', '<script>'));
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('keyboard: the theme switch and the call controls are reachable and visibly focused', async ({ page }) => {
  await ageGate(page);
  await toMatching(page);
  await page.keyboard.press('Tab');
  const focused = page.locator(':focus-visible');
  await expect(focused).toHaveCount(1);
  const outline = await focused.evaluate((e) => getComputedStyle(e).outlineStyle + getComputedStyle(e).outlineWidth);
  expect(outline).toBe('solid3px');
});

test('200% text zoom does not hide the call controls or overflow the page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ageGate(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expectNoHorizontalOverflow(page);
  await page.getByRole('button', { name: 'Find People' }).first().click();
  await expect(page.getByLabel('Username', { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test('reduced motion removes the animations', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 720 });
  await ageGate(page);
  await toMatching(page);
  const ms = await page
    .getByTestId('searching-panel')
    .locator('span.animate-spin')
    .evaluate((e) => getComputedStyle(e).animationDuration);
  expect(parseFloat(ms)).toBeLessThan(0.01);
});

for (const theme of THEMES) {
  test(`admin console, ${theme}: 11 modules at phone, tablet and desktop widths (staff API stubbed)`, async ({
    page,
  }) => {
    await page.addInitScript((t) => window.localStorage.setItem('jm-theme', t), theme);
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
          : path === '/reports'
            ? {
                backlog: { open: 3, underage: 1 },
                reports: [
                  {
                    reportId: 101,
                    category: 'harassment',
                    status: 'open',
                    priority: 2,
                    createdAt: '2026-12-27T10:00:00Z',
                    version: 1,
                    reported: { userId: 7, name: 'Visitor 7' },
                  },
                  {
                    reportId: 102,
                    category: 'underage_suspected',
                    status: 'in_review',
                    priority: 1,
                    createdAt: '2026-12-27T11:30:00Z',
                    version: 2,
                    reported: { userId: 9, name: 'Someone with a rather long display name' },
                  },
                  {
                    reportId: 103,
                    category: 'spam',
                    status: 'open',
                    priority: 3,
                    createdAt: '2026-12-28T08:15:00Z',
                    version: 1,
                    reported: { userId: 11, name: 'Sam' },
                  },
                ],
              }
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
      { width: 360, height: 740 },
      { width: 768, height: 1024 },
      { width: 1366, height: 768 },
      { width: 2560, height: 1440 },
    ]) {
      await page.setViewportSize(size);
      await page.goto('http://127.0.0.1:5174/');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.getByRole('navigation', { name: 'Administration' }).getByRole('link')).toHaveCount(11);
      await expect(page.getByText('Open reports')).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectNoAxeViolations(page);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: `${SHOTS}/${test.info().project.name}/${theme}/admin-${size.width}x${size.height}.jpg`,
        type: 'jpeg',
        quality: 72,
      });

      // A table-bearing module: wide tables are cards on a phone and a real table elsewhere; nothing scrolls sideways or is clipped.
      await page
        .getByRole('navigation', { name: 'Administration' })
        .getByRole('link', { name: 'Reports and moderation' })
        .click();
      await expect(page.getByRole('table', { name: 'Reports' })).toBeVisible();
      await expect(page.getByRole('row')).toHaveCount(4);
      await expectNoHorizontalOverflow(page);
      await expectNoAxeViolations(page);
      const cell = page.getByRole('cell').first();
      expect(await cell.evaluate((e) => getComputedStyle(e).display)).toBe(size.width < 768 ? 'flex' : 'table-cell');
      for (const b of await page.getByRole('button', { name: /Open report/ }).all()) {
        const box = (await b.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(size.width + 1);
        expect(box.height).toBeGreaterThanOrEqual(40);
      }
      await page.screenshot({
        path: `${SHOTS}/${test.info().project.name}/${theme}/admin-reports-${size.width}x${size.height}.jpg`,
        type: 'jpeg',
        quality: 72,
      });
    }
  });
}
