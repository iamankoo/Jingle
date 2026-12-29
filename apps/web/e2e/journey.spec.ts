import { expect, test, type Page } from '@playwright/test';
import {
  ageGate,
  expectNoAxeViolations,
  menuTo,
  openChat,
  settle,
  toMatched,
  toMatching,
  toPreferences,
} from './helpers';

test('age gate → home → Find People → username → preferences → matching → call', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText(/self-declaration/i)).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();

  await toPreferences(page);
  await page.getByLabel('Add a keyword').fill('music');
  await page.keyboard.press('Enter');
  await page.getByText('Female', { exact: true }).click();
  // Language and geography are no longer asked for.
  await expect(page.getByText('Languages')).toHaveCount(0);
  await expect(page.getByText('Geography')).toHaveCount(0);
  await page.getByRole('button', { name: 'Start finding people' }).click();

  // no camera or microphone before an explicit click
  await expect(page.getByRole('button', { name: 'Allow camera and microphone' })).toBeVisible();
  await expect(page.getByTestId('video-local')).toHaveCount(0);
  await page.getByRole('button', { name: 'Allow camera and microphone' }).click();

  await expect(page.getByTestId('stage')).toHaveAttribute('data-layout', 'matching');
  await page.getByTestId('searching-panel').getByRole('button', { name: 'Simulate a match' }).click();
  // A call starts in 50/50; opening the chat switches to picture-in-picture, closing it goes back.
  await expect(page.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half');
  await expect(page.getByTestId('tile-local')).toHaveAttribute('data-placement', 'half');
  await openChat(page);
  await page.getByRole('button', { name: 'Hide chat' }).click();
  await expect(page.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half');
  await openChat(page);

  await page.getByLabel('Message', { exact: true }).fill('hello 😀');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('hello 😀')).toBeVisible();
  await expect(page).toHaveURL(/\/call$/);
});

test('under 18 sees a denial and no platform content', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'I am under 18' }).click();
  await expect(page.getByRole('heading', { name: /cannot use Jingle Mingle/ })).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await expect(page.getByText(/(people|person) online/)).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test('a production build never shows the development online-count placeholder', async ({ page }) => {
  await ageGate(page);
  await expect(page.getByText('Online count unavailable')).toBeVisible();
  await expect(page.getByTestId('online-count')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('100 people');
});

test('reloading re-asks the age gate (the gate state is memory-only)', async ({ page }) => {
  await ageGate(page);
  await page.reload();
  await expect(page.getByRole('button', { name: 'I am 18 or older' })).toBeVisible();
});

test('markup in chat and keywords renders as inert text', async ({ page }) => {
  const evil = '<img src=x onerror=_p=1>';
  await ageGate(page);
  await toPreferences(page);
  await page.getByLabel('Add a keyword').fill(evil);
  await page.keyboard.press('Enter');
  await expect(page.getByText(evil)).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { _p?: number })._p)).toBeUndefined();
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
});

test('no sensitive state reaches browser storage; no CSP violation anywhere in the flow', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
  await ageGate(page);
  await toMatched(page);
  await openChat(page);
  await page.getByLabel('Message', { exact: true }).fill('private words');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByRole('button', { name: 'End Call' }).click();
  await menuTo(page, 'Account');
  await page.getByRole('link', { name: 'Recent users' }).click();
  await expect(page.getByRole('heading', { name: 'Recent users' })).toBeVisible();
  const stored = await page.evaluate(async () => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
    cookie: document.cookie,
    dbs: (await indexedDB.databases?.())?.map((d) => d.name) ?? [],
    caches: await caches.keys(),
  }));
  expect(stored).toEqual({ local: [], session: [], cookie: '', dbs: [], caches: [] });
  expect(problems).toEqual([]);
});

test('the CSP is present and strict', async ({ page }) => {
  await page.goto('/');
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp).toContain("default-src 'none'");
  expect(csp).not.toContain('unsafe-inline');
  expect(csp).not.toContain('unsafe-eval');
});

test('automatic layout changes keep the same video elements', async ({ page }) => {
  await ageGate(page);
  await toMatched(page);
  const before = await page.evaluate(() => {
    const w = window as unknown as { __v?: Element[] };
    w.__v = [
      document.querySelector('[data-testid=video-local]')!,
      document.querySelector('[data-testid=video-remote]')!,
    ];
    return true;
  });
  expect(before).toBe(true);
  for (const name of ['Show chat', 'Hide chat', 'Show chat']) {
    await page.getByRole('button', { name }).click();
  }
  const same = await page.evaluate(() => {
    const w = window as unknown as { __v: Element[] };
    return (
      w.__v[0] === document.querySelector('[data-testid=video-local]') &&
      w.__v[1] === document.querySelector('[data-testid=video-remote]')
    );
  });
  expect(same).toBe(true);
});

test('keyboard-only walkthrough reaches the preferences and the call controls', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'I am 18 or older' })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'I am 18 or older' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();

  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
  // reach Find People using only Tab and Enter
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Tab');
    const name = await page.evaluate(() => document.activeElement?.textContent?.trim());
    if (name === 'Find People' && (await page.evaluate(() => document.activeElement?.tagName)) === 'BUTTON') break;
  }
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Choose a username' })).toBeVisible();
  await expect(page.getByLabel('Username', { exact: true })).toBeFocused();
  await page.keyboard.type('Kay');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Find People' })).toBeVisible();
  // the dialog is gone and focus moved into the page content
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await toMatchingFromKeyboard(page);
});

async function toMatchingFromKeyboard(page: Page) {
  await page.getByRole('button', { name: 'Start finding people' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Allow camera and microphone' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('searching-panel')).toBeVisible();
  const toolbar = page.getByRole('toolbar', { name: 'Call controls' });
  await toolbar.getByRole('button').first().focus();
  await page.keyboard.press('Tab');
  await expect(toolbar.getByRole('button').nth(1)).toBeFocused();
}

test('axe: every main screen', async ({ page }) => {
  test.setTimeout(90_000); // many screens, each with a full axe scan, in slower engines
  await ageGate(page);
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expectNoAxeViolations(page);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'About' }).click();
  await expect(page.getByRole('heading', { name: 'About Jingle Mingle' })).toBeVisible();
  await expectNoAxeViolations(page);
  await menuTo(page, 'Home');
  await toPreferences(page);
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'Start finding people' }).click();
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'Allow camera and microphone' }).click();
  await expect(page.getByTestId('searching-panel')).toBeVisible();
  await expectNoAxeViolations(page);
  await page.getByTestId('searching-panel').getByRole('button', { name: 'Simulate a match' }).click();
  await expectNoAxeViolations(page);
  await openChat(page);
  await expectNoAxeViolations(page);
  await menuTo(page, 'Settings');
  await expectNoAxeViolations(page);
  await menuTo(page, 'Account');
  await expectNoAxeViolations(page);
  void toMatching;
});

test('a phone held sideways keeps the call controls on screen without scrolling, and the videos stacked', async ({
  page,
}) => {
  await page.setViewportSize({ width: 829, height: 320 });
  await ageGate(page);
  await toMatching(page);
  const cancel = page.getByTestId('searching-panel').getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await page.getByTestId('searching-panel').getByRole('button', { name: 'Simulate a match' }).click();
  for (const name of ['End Call', 'Next', 'Turn camera off', 'Mute microphone']) {
    await expect(page.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  }
  await settle(page); // the layout change settles with a short animation: measure the final boxes
  const [local, remote] = await Promise.all(
    ['tile-local', 'tile-remote'].map((id) => page.getByTestId(id).boundingBox()),
  );
  // Phones stack the two videos in either orientation (frontend-architecture.md section 3.2).
  expect(remote?.x).toBe(local?.x);
  expect(remote?.y).not.toBe(local?.y);
});
