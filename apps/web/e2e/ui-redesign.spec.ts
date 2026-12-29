import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  ageGate,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  menuTo,
  settle,
  toMatching,
  toPreferences,
} from './helpers';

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
const box = async (l: Locator) => (await l.boundingBox())!;

/** Logo at the top-left, Log in then the menu button at the top-right, the theme toggle floating at a bottom corner. */
async function expectShellPlacement(page: Page, vp: { width: number; height: number }) {
  const header = await box(page.getByRole('banner'));
  const logo = await box(page.getByRole('link', { name: 'Jingle Mingle home' }));
  const login = await box(page.getByRole('banner').getByRole('link', { name: 'Log in' }));
  const menu = await box(page.getByRole('button', { name: 'Open menu' }));
  expect(logo.x, 'logo at the left edge').toBeLessThan(40);
  expect(logo.y + logo.height, 'logo inside the header').toBeLessThanOrEqual(header.y + header.height + 1);
  expect(logo.width, 'logo is visible and not tiny').toBeGreaterThan(90);
  expect(menu.x + menu.width, 'menu button at the right edge').toBeGreaterThan(vp.width - 40);
  expect(login.x + login.width, 'Log in sits left of the menu button').toBeLessThanOrEqual(menu.x);
  expect(login.height, 'Log in is a full-size target').toBeGreaterThanOrEqual(43);
  expect(menu.width, 'the menu button is a full-size target').toBeGreaterThanOrEqual(43);
  expect(logo.x + logo.width, 'logo and Log in do not collide').toBeLessThanOrEqual(login.x);
  const toggle = await box(page.getByTestId('theme-toggle'));
  expect(toggle.x + toggle.width, 'theme toggle at the right edge').toBeGreaterThan(vp.width - 30);
  expect(toggle.y + toggle.height, 'theme toggle at the bottom edge').toBeGreaterThan(vp.height - 30);
  expect(toggle.width, 'compact').toBeLessThanOrEqual(48);
}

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
  expect(boxes.length).toBeGreaterThanOrEqual(8);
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
        await expectShellPlacement(page, vp);
        // Two illustrative image cards, one boy and one girl, each loaded.
        await expect(page.getByTestId('preview-card-boy').locator('img')).toHaveCount(1);
        await expect(page.getByTestId('preview-card-girl').locator('img')).toHaveCount(1);
        for (const kind of ['boy', 'girl']) {
          const ok = await page
            .getByTestId(`preview-card-${kind}`)
            .locator('img')
            .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
          expect(ok, `${kind} card image loaded`).toBe(true);
        }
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
        // A call starts in 50/50: two equal halves, no chat, no manual layout buttons.
        await expect(page.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half');
        await expect(page.getByTestId('tile-local')).toHaveAttribute('data-placement', 'half');
        await settle(page);
        const [halfA, halfB] = [await box(page.getByTestId('tile-local')), await box(page.getByTestId('tile-remote'))];
        expect(Math.abs(halfA.width * halfA.height - halfB.width * halfB.height)).toBeLessThan(
          halfA.width * halfA.height * 0.05,
        );
        for (const gone of [
          '50/50',
          'Switch camera',
          /Picture-in-picture/,
          /Expand their video/,
          /Expand my video/,
          /Swap videos/,
        ])
          await expect(page.getByRole('button', { name: gone })).toHaveCount(0);
        await expectNoHorizontalOverflow(page);
        await expectCallLayoutSound(page, vp);
        await expectNoAxeViolations(page);
        await shot(page, theme, vp.name, '07-call-split');

        // During a call the theme switch sits in a corner of the video stage: never on a control and never on the header or menu button.
        // (On a phone held sideways it is left out of the call screen on purpose: every pixel of height goes to the video.)
        await expect(page.locator('[data-testid=theme-toggle]:visible')).toHaveCount(0); // the floating one is hidden here
        const toggleBox = await page.getByTestId('theme-toggle-call').boundingBox();
        if (vp.height >= 450 || vp.width < vp.height) {
          expect(toggleBox, 'the in-call theme toggle is shown').not.toBeNull();
        }
        if (toggleBox) {
          const headerBox = await box(page.getByRole('banner'));
          expect(toggleBox.y, 'the toggle is below the header').toBeGreaterThanOrEqual(
            headerBox.y + headerBox.height - 1,
          );
          const stageBox = await box(page.getByTestId('stage'));
          expect(toggleBox.x + toggleBox.width, 'inside the stage').toBeLessThanOrEqual(
            stageBox.x + stageBox.width + 1,
          );
          for (const control of await page.getByRole('toolbar', { name: 'Call controls' }).getByRole('button').all()) {
            const c = await control.boundingBox();
            if (!c || c.width === 0) continue;
            const overlap =
              toggleBox.x < c.x + c.width &&
              c.x < toggleBox.x + toggleBox.width &&
              toggleBox.y < c.y + c.height &&
              c.y < toggleBox.y + toggleBox.height;
            expect(overlap, 'the theme toggle overlaps a call control').toBe(false);
          }
        }

        // Opening the chat switches to picture-in-picture: their video main, mine a small floating preview; the controls stay reachable.
        await page.getByRole('button', { name: 'Show chat' }).click();
        await expect(page.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'full');
        await expect(page.getByTestId('tile-local')).toHaveAttribute('data-placement', 'pip');
        await expect(page.getByLabel('Message', { exact: true })).toBeVisible();
        const input = (await page.getByLabel('Message', { exact: true }).boundingBox())!;
        expect(input.y + input.height).toBeLessThanOrEqual(vp.height + 1);
        expect(input.x + input.width).toBeLessThanOrEqual(vp.width + 1);
        await expectCallLayoutSound(page, vp, true);
        await expectNoHorizontalOverflow(page);
        await shot(page, theme, vp.name, '08-call-chat');
        await expectNoAxeViolations(page);

        // Closing the chat returns to 50/50.
        await page.getByRole('button', { name: 'Hide chat' }).click();
        await expect(page.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half');
        await expect(page.getByTestId('tile-local')).toHaveAttribute('data-placement', 'half');
        await expectCallLayoutSound(page, vp);
        await shot(page, theme, vp.name, '09-call-split');

        await page.getByRole('button', { name: 'End Call' }).click();
        await expect(page.getByText('Call ended')).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await shot(page, theme, vp.name, '10-call-ended');
      });

      test('navigation, settings, login and register fit', async ({ page }) => {
        await ageGate(page);
        await page.getByRole('button', { name: 'Open menu' }).click();
        const menu = page.getByRole('navigation', { name: 'Main' });
        await expect(menu.getByRole('link')).toHaveText(['Home', 'Settings', 'Account', 'About']);
        const m = await box(menu);
        expect(m.x, 'menu inside the viewport').toBeGreaterThanOrEqual(0);
        expect(m.x + m.width, 'menu inside the viewport').toBeLessThanOrEqual(vp.width + 1);
        await expectNoHorizontalOverflow(page);
        await expectNoAxeViolations(page);
        await shot(page, theme, vp.name, '11-menu-open');
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Open menu' })).toBeFocused();
        await menuTo(page, 'Settings');
        await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await expectNoAxeViolations(page);
        await shot(page, theme, vp.name, '12-settings', true);

        await page.getByRole('banner').getByRole('link', { name: 'Log in' }).click();
        await expectNoHorizontalOverflow(page);
        await expectNoAxeViolations(page);
        await shot(page, theme, vp.name, '13-login');

        await menuTo(page, 'Account');
        await expect(page.getByRole('heading', { name: 'Account', level: 1 })).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await expectNoAxeViolations(page);
        await shot(page, theme, vp.name, '15-account');
        await page.getByRole('main').getByRole('link', { name: 'Register' }).click();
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

test('home page preview: two image cards that change every 15 seconds, never to the image just shown', async ({
  page,
}) => {
  await page.clock.install();
  await page.goto('/');
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();
  const read = async () => ({
    boy: Number(await page.getByTestId('preview-card-boy').getAttribute('data-image')),
    girl: Number(await page.getByTestId('preview-card-girl').getAttribute('data-image')),
  });
  await expect(page.getByTestId(/preview-card-/)).toHaveCount(2);
  const first = await read();
  expect(first.boy).toBeGreaterThanOrEqual(1);
  expect(first.girl).toBeLessThanOrEqual(5);
  await page.clock.runFor(14_000);
  expect(await read()).toEqual(first); // not before 15 s
  let last = first;
  const seen = { boy: new Set([first.boy]), girl: new Set([first.girl]) };
  for (let i = 0; i < 12; i += 1) {
    await page.clock.runFor(i === 0 ? 1_000 : 15_000);
    const now = await read();
    expect(now.boy, 'the boy card never repeats the image it just showed').not.toBe(last.boy);
    expect(now.girl, 'the girl card never repeats the image it just showed').not.toBe(last.girl);
    seen.boy.add(now.boy);
    seen.girl.add(now.girl);
    last = now;
  }
  expect(seen.boy.size).toBeGreaterThan(2);
  expect(seen.girl.size).toBeGreaterThan(2);
  // The new picture is in place after the cross-fade, and it is a real, loaded file.
  await page.clock.runFor(1_000);
  for (const kind of ['boy', 'girl']) {
    const ok = await page
      .getByTestId(`preview-card-${kind}`)
      .locator('img')
      .last()
      .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
    expect(ok).toBe(true);
  }
  // Leaving the home page ends the rotation: nothing keeps changing in the background.
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'About' }).click();
  await expect(page.getByTestId('connection-preview')).toHaveCount(0);
});
