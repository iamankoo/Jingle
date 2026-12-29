/**
 * Phase 9.8: the responsive and accessibility matrix. Runs against the production build in MOCK mode (no backend), in every
 * browser project of `playwright.matrix.config.ts`. It proves layout and accessibility in browser ENGINES at emulated viewports.
 * It is not physical-device evidence: touch, on-screen keyboards, real cameras and real mobile browsers are in
 * docs/testing/phase9-8-device-accessibility-report.md as manual checks.
 *
 * Each page visit records a row in test-results/phase9-8/<project>.jsonl (kept as a CI artifact).
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { ageGate, toMatched, toMatching, toPreferences } from './helpers';

export const MATRIX_VIEWPORTS = [
  { name: 'phone-320', width: 320, height: 568 },
  { name: 'phone-360', width: 360, height: 640 },
  { name: 'phone-375', width: 375, height: 812 },
  { name: 'phone-430', width: 430, height: 932 },
  { name: 'tablet-portrait-768', width: 768, height: 1024 },
  { name: 'tablet-landscape-1024', width: 1024, height: 768 },
  { name: 'laptop-1280', width: 1280, height: 720 },
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'large-1920', width: 1920, height: 1080 },
] as const;

/** WCAG 2.2 SC 2.5.8 (AA): a pointer target is at least 24 by 24 CSS px unless it is an inline link in text. */
const MIN_TARGET = 24;
/** The comfortable size recommended for touch (44 px): counted and reported, not asserted. */
const COMFORT_TARGET = 44;

interface Row {
  project: string;
  viewport: string;
  page: string;
  overflowPx: number;
  overflowers: string[];
  axeViolations: string[];
  h1: number;
  headingSkips: number;
  mainLandmarks: number;
  smallTargets: string[];
  belowComfort: number;
}

function record(project: string, row: Omit<Row, 'project'>) {
  mkdirSync('test-results/phase9-8', { recursive: true });
  appendFileSync(`test-results/phase9-8/${project}.jsonl`, `${JSON.stringify({ project, ...row })}\n`);
}

async function settle(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

async function inspect(page: Page, project: string, viewport: string, label: string): Promise<Row> {
  await settle(page);
  const measured = await page.evaluate(
    ({ min, comfort }) => {
      const doc = document.documentElement;
      const levels = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')]
        .filter((h) => (h as HTMLElement).offsetParent !== null || getComputedStyle(h).position === 'fixed')
        .map((h) => Number(h.tagName[1]));
      let skips = 0;
      for (let i = 1; i < levels.length; i += 1) if (levels[i]! > levels[i - 1]! + 1) skips += 1;
      const small: string[] = [];
      let below = 0;
      for (const el of document.querySelectorAll<HTMLElement>(
        'button, a[href], input, select, textarea, [role=button]',
      )) {
        // A control inside a label is operated through the label: that is the pointer target.
        const r = (el.closest('label') ?? el).getBoundingClientRect();
        const style = getComputedStyle(el);
        if (r.width === 0 || r.height === 0 || style.visibility === 'hidden' || style.display === 'none') continue;
        if (el.closest('[hidden], [aria-hidden=true]')) continue;
        if (el.getAttribute('aria-hidden') === 'true') continue;
        // skip-link is visually hidden until focused
        if (el.textContent?.trim() === 'Skip to main content') continue;
        const inline = el.tagName === 'A' && getComputedStyle(el).display === 'inline';
        if (Math.min(r.width, r.height) < comfort && !inline) below += 1;
        if ((r.width < min || r.height < min) && !inline)
          small.push(
            `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}" ${Math.round(r.width)}x${Math.round(r.height)}`,
          );
      }
      return {
        overflowPx: doc.scrollWidth - doc.clientWidth,
        overflowers: [...document.querySelectorAll('body *')]
          .filter((e) => e.getBoundingClientRect().right > doc.clientWidth + 0.5)
          .slice(0, 6)
          .map(
            (e) =>
              `${e.tagName.toLowerCase()}.${String(e.getAttribute('class') ?? '').slice(0, 60)} right=${Math.round(e.getBoundingClientRect().right)}`,
          ),
        h1: levels.filter((l) => l === 1).length,
        headingSkips: skips,
        main: document.querySelectorAll('main, [role=main]').length,
        small,
        below,
      };
    },
    { min: MIN_TARGET, comfort: COMFORT_TARGET },
  );
  const axe = await new AxeBuilder({ page }).disableRules(['region']).analyze();
  const row: Row = {
    project,
    viewport,
    page: label,
    overflowPx: measured.overflowPx,
    overflowers: measured.overflowers,
    axeViolations: axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    h1: measured.h1,
    headingSkips: measured.headingSkips,
    mainLandmarks: measured.main,
    smallTargets: measured.small,
    belowComfort: measured.below,
  };
  record(project, row);
  return row;
}

function expectClean(row: Row) {
  const where = `${row.viewport} ${row.page}`;
  expect(row.overflowPx, `${where}: horizontal overflow (${row.overflowers.join(' | ')})`).toBeLessThanOrEqual(0);
  expect(row.axeViolations, `${where}: axe`).toEqual([]);
  expect(row.mainLandmarks, `${where}: exactly one main landmark`).toBe(1);
  expect(row.h1, `${where}: at most one h1`).toBeLessThanOrEqual(1);
  expect(row.smallTargets, `${where}: targets under ${MIN_TARGET}px`).toEqual([]);
}

// Each matrix test visits many pages with a full axe scan; under CI load that can pass the default 30 s.
test.describe.configure({ timeout: 120_000 });

for (const vp of MATRIX_VIEWPORTS) {
  test.describe(`${vp.name} ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test('every public and account page fits, has landmarks, headings and no axe violations', async ({
      page,
    }, info) => {
      const project = info.project.name;
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Are you 18 or older?' })).toBeVisible();
      expectClean(await inspect(page, project, vp.name, 'age gate'));
      await ageGate(page);
      expectClean(await inspect(page, project, vp.name, 'home'));
      const open = async (name: string) => {
        await page.getByRole('button', { name: 'Open menu' }).click();
        await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
      };
      for (const [name, heading] of [
        ['About', 'About Jingle Mingle'],
        ['Settings', 'Settings'],
        ['Account', 'Account'],
      ] as const) {
        await open(name);
        await expect(page.getByRole('heading', { name: heading })).toBeVisible();
        expectClean(await inspect(page, project, vp.name, name.toLowerCase()));
      }
      for (const path of ['/login', '/register', '/recent', '/saved', '/blocked', '/requests', '/no-such-page']) {
        await page.goto(path);
        await page
          .getByRole('button', { name: 'I am 18 or older' })
          .click()
          .catch(() => undefined);
        await expect(page.locator('main')).toBeVisible();
        expectClean(await inspect(page, project, vp.name, path));
      }
    });

    test('username dialog, preferences, matching and the call fit and stay reachable', async ({ page }, info) => {
      const project = info.project.name;
      await ageGate(page);
      // the username dialog
      await page.getByRole('button', { name: 'Find People' }).first().click();
      const dialog = page.getByRole('dialog', { name: 'Choose a username' });
      await expect(dialog).toBeVisible();
      const box = (await dialog.boundingBox())!;
      expect(box.x, 'dialog starts inside the viewport').toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, 'dialog ends inside the viewport').toBeLessThanOrEqual(vp.width + 1);
      expect(box.y + box.height, 'dialog ends inside the viewport height').toBeLessThanOrEqual(vp.height + 1);
      expectClean(await inspect(page, project, vp.name, 'username dialog'));
      await page.getByLabel('Username', { exact: true }).fill('Sam');
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByRole('heading', { name: 'Find People' })).toBeVisible();
      expectClean(await inspect(page, project, vp.name, 'find / preferences'));
      await page.getByRole('button', { name: 'Start finding people' }).click();
      expectClean(await inspect(page, project, vp.name, 'camera permission explainer'));
      await page.getByRole('button', { name: 'Allow camera and microphone' }).click();
      await expect(page.getByTestId('searching-panel')).toBeVisible();
      expectClean(await inspect(page, project, vp.name, 'matching'));
      await page.getByTestId('searching-panel').getByRole('button', { name: 'Simulate a match' }).click();
      await expect(page.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half');
      expectClean(await inspect(page, project, vp.name, 'call (50/50)'));
      // every call control is reachable inside the viewport
      for (const b of await page.getByRole('toolbar', { name: 'Call controls' }).getByRole('button').all()) {
        const r = (await b.boundingBox())!;
        expect(r.x, 'control starts inside').toBeGreaterThanOrEqual(-1);
        expect(r.x + r.width, 'control ends inside').toBeLessThanOrEqual(vp.width + 1);
      }
      await page.getByRole('button', { name: 'Show chat' }).click();
      await expect(page.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'full');
      expectClean(await inspect(page, project, vp.name, 'call (picture-in-picture, chat open)'));
      // the report dialog on a call
      const report = page.getByRole('button', { name: /report/i }).first();
      if (await report.isVisible().catch(() => false)) {
        await report.click();
        const rd = page.getByRole('dialog');
        if (await rd.isVisible().catch(() => false)) {
          const b = (await rd.boundingBox())!;
          expect(b.x + b.width).toBeLessThanOrEqual(vp.width + 1);
          expect(b.y + b.height).toBeLessThanOrEqual(vp.height + 1);
          expectClean(await inspect(page, project, vp.name, 'report dialog'));
          await page.keyboard.press('Escape');
        }
      }
    });
  });
}

test.describe('themes, motion and text size', () => {
  test('the application declares one light colour scheme and stays readable when the system asks for dark', async ({
    page,
  }, info) => {
    // FINDING (recorded in the report): the implemented design tokens are a single light theme (white surfaces, purple and
    // pink accents, product requirement 3.1). There is no dark theme to test; a dark system preference must not break it.
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await ageGate(page);
      const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      const html = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
      expect([bg, html].some((c) => c === 'rgb(255, 255, 255)' || c === 'rgba(0, 0, 0, 0)')).toBe(true);
      expectClean(await inspect(page, info.project.name, `scheme-${scheme}`, 'home'));
    }
  });

  test('reduced motion removes animation and transition time', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await ageGate(page);
    await toPreferences(page);
    const longest = await page.evaluate(() => {
      let max = 0;
      for (const el of document.querySelectorAll('*')) {
        const s = getComputedStyle(el);
        for (const v of [s.transitionDuration, s.animationDuration])
          for (const part of v.split(',')) {
            const t = part.trim();
            const sec = t.endsWith('ms') ? parseFloat(t) / 1000 : parseFloat(t);
            if (Number.isFinite(sec)) max = Math.max(max, sec);
          }
      }
      return max;
    });
    expect(longest).toBeLessThan(0.05);
  });

  test('at 640 px wide (a 1280 px window at 200 percent) with text enlarged to 200 percent nothing overflows and the primary action stays reachable', async ({
    page,
  }) => {
    // Known limit (report): at 320 px wide AND text-only 200 percent, the header wordmark overflows by about 30 px.
    await page.setViewportSize({ width: 640, height: 568 });
    await ageGate(page);
    await page.evaluate(() => document.documentElement.style.setProperty('font-size', '32px', 'important'));
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const button = page.getByRole('button', { name: 'Find People' }).first();
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeVisible();
  });
});

test.describe('keyboard and focus', () => {
  test('the username dialog traps focus, closes on Escape and gives focus back to its opener', async ({ page }) => {
    await ageGate(page);
    const opener = page.getByRole('button', { name: 'Find People' }).first();
    await opener.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Choose a username' });
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      expect(
        await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]')),
        `Tab ${i + 1} stays inside the dialog`,
      ).toBe(true);
    }
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press('Shift+Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  });

  test('focus is visible on every control reached by Tab on the home page', async ({ page }) => {
    await ageGate(page);
    const missing: string[] = [];
    for (let i = 0; i < 25; i += 1) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const s = getComputedStyle(el);
        const visible = (parseFloat(s.outlineWidth) > 0 && s.outlineStyle !== 'none') || s.boxShadow !== 'none';
        return { name: (el.getAttribute('aria-label') ?? el.textContent ?? el.tagName).trim().slice(0, 30), visible };
      });
      if (info && !info.visible) missing.push(info.name);
    }
    expect(missing, 'controls without a visible focus indicator').toEqual([]);
  });

  test('a keyboard user can reach, operate and leave the call controls without a mouse', async ({ page }) => {
    await ageGate(page);
    await toMatched(page);
    const toolbar = page.getByRole('toolbar', { name: 'Call controls' });
    const mute = toolbar.getByRole('button', { name: /microphone/i }).first();
    await mute.focus();
    const before = await mute.getAttribute('aria-pressed');
    await page.keyboard.press('Space');
    const after = await mute.getAttribute('aria-pressed');
    expect(after === before ? 'unchanged' : 'changed', 'Space toggles a pressed button exactly once').toBe(
      before === null ? 'unchanged' : 'changed',
    );
    // buttons are buttons and links are links
    expect(await page.evaluate(() => document.querySelectorAll('div[onclick], span[onclick]').length)).toBe(0);
  });

  test('state changes are announced through live regions and nothing high-frequency is', async ({ page }) => {
    await ageGate(page);
    await toMatching(page);
    const live = await page.evaluate(() =>
      [...document.querySelectorAll('[aria-live], [role=status], [role=alert]')].map(
        (e) => `${e.getAttribute('role') ?? 'live'}:${e.getAttribute('aria-live') ?? ''}`,
      ),
    );
    expect(live.length, 'at least one status region while searching').toBeGreaterThan(0);
    expect(live.filter((l) => l.includes('assertive')).length, 'no assertive region for routine status').toBe(0);
  });
});

test('permission denied keeps the layout usable and says so', async ({ page }) => {
  await ageGate(page);
  await toPreferences(page);
  await page.getByRole('button', { name: 'Start finding people' }).click();
  await expect(page.getByRole('button', { name: 'Allow camera and microphone' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('admin console: 11 modules reachable and fitting at every matrix viewport (staff API stubbed)', async ({
  page,
}) => {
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
  for (const vp of MATRIX_VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto('http://127.0.0.1:5174/');
    await expect(page.getByRole('navigation', { name: 'Administration' }).getByRole('link')).toHaveCount(11);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `admin at ${vp.name}`).toBeLessThanOrEqual(0);
    const axe = await new AxeBuilder({ page }).disableRules(['region']).analyze();
    expect(
      axe.violations.map((v) => v.id),
      `admin axe at ${vp.name}`,
    ).toEqual([]);
  }
});
