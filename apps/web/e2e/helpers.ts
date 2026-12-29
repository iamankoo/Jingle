import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

export const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844, sideBySide: false },
  { name: 'phone-landscape', width: 844, height: 390, sideBySide: false },
  { name: 'tablet-portrait', width: 820, height: 1180, sideBySide: false },
  { name: 'tablet-landscape', width: 1180, height: 820, sideBySide: true },
  { name: 'laptop', width: 1366, height: 768, sideBySide: true },
  { name: 'desktop', width: 1920, height: 1080, sideBySide: true },
] as const;

export async function ageGate(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();
}

export async function toPreferences(page: Page, username = 'Sam') {
  await page.getByRole('button', { name: 'Find People' }).first().click();
  await page.getByLabel('Username', { exact: true }).fill(username);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Find People' })).toBeVisible();
}

export async function toMatching(page: Page) {
  await toPreferences(page);
  await page.getByRole('button', { name: 'Start finding people' }).click();
  await page.getByRole('button', { name: 'Allow camera and microphone' }).click();
  await expect(page.getByTestId('searching-panel')).toBeVisible();
}

export async function toMatched(page: Page) {
  await toMatching(page);
  await page.getByTestId('searching-panel').getByRole('button', { name: 'Simulate a match' }).click();
  // A call starts in 50/50.
  await expect(page.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half');
  await expect(page.getByTestId('tile-local')).toHaveAttribute('data-placement', 'half');
}

/** Opening the chat switches to picture-in-picture: their video main, mine a small preview. */
export async function openChat(page: Page) {
  await page.getByRole('button', { name: 'Show chat' }).click();
  await expect(page.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'full');
  await expect(page.getByTestId('tile-local')).toHaveAttribute('data-placement', 'pip');
}

/** Goes to a page through the header menu (Home, Settings, Account or About). */
export async function menuTo(page: Page, name: 'Home' | 'Settings' | 'Account' | 'About') {
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name }).click();
}

/** Waits for the finite CSS animations and transitions to end, so boxes and colours are measured in their final state. */
export async function settle(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

export async function expectNoAxeViolations(page: Page) {
  // Let CSS transitions finish so contrast is measured on the final colours, not mid-animation.
  await settle(page);
  const results = await new AxeBuilder({ page }).disableRules(['region']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
}

export async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}
