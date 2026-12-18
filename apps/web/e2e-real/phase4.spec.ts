import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 4 against the real backend (PostgreSQL + Valkey): settings that persist, the saved and blocked
 * lists, and account deletion with the 30-day recovery. Runs in Codespaces/CI only.
 */
const PASSWORD = 'a very long passphrase 42';
const run = Date.now().toString(36);
let counter = 0;
const unique = () => `${run}${++counter}`;

function watch(page: Page) {
  const bodies: string[] = [];
  page.on('response', async (res) => {
    if (res.url().includes('/v1/')) {
      try {
        bodies.push(`${res.status()} ${res.url()} ${await res.text()}`);
      } catch {
        /* redirect or empty */
      }
    }
  });
  return bodies;
}

async function registered(page: Page) {
  const email = `p4.${unique()}@example.com`;
  const name = `P4 ${unique()}`;
  await page.goto('/');
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();
  await page.goto('/register');
  await page.getByLabel('Username', { exact: true }).fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page.getByText('Signed in as')).toBeVisible();
  return { email, name };
}

test('settings default to Invisible and persist across a reload, from the server', async ({ page }) => {
  const bodies = watch(page);
  await registered(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  const visibility = page.getByRole('switch', { name: /Appear online/ });
  const notify = page.getByRole('switch', { name: /Saved user comes online/ });
  await expect(visibility).not.toBeChecked();
  await expect(notify).not.toBeChecked();

  const saved = (path: string) =>
    page.waitForResponse((r) => r.url().includes(path) && r.request().method() === 'PUT' && r.ok());
  const visibilitySaved = saved('/v1/profile/visibility');
  await visibility.click();
  await visibilitySaved;
  const notifySaved = saved('/v1/profile/notifications');
  await notify.click();
  await notifySaved;
  await expect(visibility).toBeChecked();

  await page.reload();
  await expect(page.getByRole('switch', { name: /Appear online/ })).toBeChecked();
  await expect(page.getByRole('switch', { name: /Saved user comes online/ })).toBeChecked();

  expect(bodies.join('\n')).not.toMatch(/ARIL|token_hash|argon2/i);
});

test('find preferences and keywords are remembered with the account', async ({ page }) => {
  await registered(page);
  await page.goto('/find');
  await page
    .getByLabel(/Keyword/i)
    .first()
    .fill('chess');
  await page.keyboard.press('Enter');
  await page.getByText('Male', { exact: true }).click();
  const patched = page.waitForResponse((r) => r.url().includes('/v1/profile') && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'Start finding people' }).click();
  const response = await patched;
  expect(response.status(), await response.text()).toBe(200);

  await page.goto('/find');
  await expect(page.getByText('chess')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Male', exact: true })).toBeChecked();
});

test('saved and blocked lists load from the server and show their empty states', async ({ page }) => {
  await registered(page);
  await page.getByRole('link', { name: 'Saved' }).click();
  await expect(page.getByText('No saved users yet')).toBeVisible();
  await page.getByRole('link', { name: 'Blocked' }).click();
  await expect(page.getByText('You have not blocked anyone')).toBeVisible();
});

test('deleting the account signs out everywhere; login offers restoration; restoring needs the password', async ({
  page,
}) => {
  const bodies = watch(page);
  const { email } = await registered(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('Current password').fill('not the right password');
  await page.getByRole('button', { name: 'Delete account' }).click();
  await expect(page.getByText('That password is not correct.')).toBeVisible();

  await page.getByLabel('Current password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Delete account' }).click();
  await expect(page.getByText('Account deletion requested')).toBeVisible();
  await expect(page.getByText('Signed in as')).toHaveCount(0); // every session was revoked

  await page.reload();
  await expect(page.getByText('Signed in as')).toHaveCount(0);

  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  const loggedIn = page.waitForResponse((r) => r.url().includes('/v1/account/login'));
  await page.getByRole('button', { name: 'Log in' }).click();
  expect((await loggedIn).status()).toBe(200); // let the login finish before navigating
  await page.goto('/settings');
  await expect(page.getByText('Deletion is pending')).toBeVisible();

  await page.getByLabel('Current password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Restore account' }).click();
  await expect(page.getByRole('heading', { name: 'Delete your account' })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Signed in as')).toBeVisible();

  const all = bodies.join('\n');
  expect(all).not.toMatch(/ARIL|user_id|token_hash|argon2/i);
  expect(all).not.toContain(PASSWORD);
});

test('a guest cannot reach the registered-only lists and settings offer no stored toggles', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await page.goto('/settings');
  await expect(page.getByText('Visibility is available to registered users.')).toBeVisible();
  const status = await page.evaluate(async () => (await fetch('/v1/profile', { credentials: 'include' })).status);
  expect(status).toBe(403);
});

test('axe and a narrow viewport: settings and lists', async ({ page }) => {
  await registered(page);
  for (const path of ['/settings', '/saved', '/blocked']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    expect(result.violations, path).toEqual([]);
  }
  await page.setViewportSize({ width: 360, height: 700 });
  await page.goto('/settings');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});
