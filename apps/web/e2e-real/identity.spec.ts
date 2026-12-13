import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'a very long passphrase 42';
const run = Date.now().toString(36);
let counter = 0;
const unique = () => `${run}${++counter}`;

/** Every response body and URL seen by the page, so the whole journey can be scanned for leaks. */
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

async function adult(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();
}

async function register(page: Page, name: string, email: string) {
  await page.goto('/register');
  await page.getByLabel('Username', { exact: true }).fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Register' }).click();
}

test('the age gate is enforced by the server and survives a reload (cookie, no browser storage)', async ({
  page,
  context,
}) => {
  const bodies = watch(page);
  await page.goto('/');
  await expect(page.getByText(/self-declaration/i)).toBeVisible();
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible(); // session restored from the cookie

  const cookies = await context.cookies();
  const session = cookies.find((c) => c.name === 'jm_sid');
  expect(session?.httpOnly).toBe(true);
  expect(session?.sameSite).toBe('Lax');
  expect(await page.evaluate(() => document.cookie)).not.toContain('jm_sid'); // invisible to scripts
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toMatch(/[agr]\.[A-Za-z0-9_-]{43}/);
  expect(bodies.join('\n')).not.toMatch(/ARIL|user_id|token_hash/i);
});

test('under 18: denial, no session, and the 24-hour retry deterrent holds after reload', async ({ page, context }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'I am under 18' }).click();
  await expect(page.getByRole('heading', { name: /cannot use Jingle Mingle/ })).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: /cannot use Jingle Mingle/ })).toBeVisible();
  const cookies = await context.cookies();
  expect(cookies.some((c) => c.name === 'jm_sid')).toBe(false);
  const deterrent = cookies.find((c) => c.name === 'jm_u18');
  expect(deterrent?.httpOnly).toBe(true);
  const remaining = (deterrent?.expires ?? 0) - Date.now() / 1000;
  expect(remaining).toBeGreaterThan(23 * 3600);
  expect(remaining).toBeLessThanOrEqual(24 * 3600 + 5);
});

test('guest, register (promotion), logout, login and wrong password, all against the real backend', async ({
  page,
}) => {
  const bodies = watch(page);
  const name = `Web ${unique()}`;
  const email = `web.${unique()}@example.com`;
  await adult(page);

  // Guest: Find People asks for a username and creates a real guest identity.
  await page.getByRole('button', { name: 'Find People' }).first().click();
  await page.getByLabel('Username', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Find People' })).toBeVisible();

  // Registration promotes the guest; the server answers with a registered identity.
  await register(page, name, email);
  await expect(page.getByText('Signed in as')).toBeVisible();
  await expect(page.getByText(name).first()).toBeVisible();

  // Reload: still signed in (HttpOnly cookie).
  await page.reload();
  await expect(page.getByText('Signed in as')).toBeVisible();

  // Logout, then the wrong password, then the right one.
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByText('Signed in as')).toHaveCount(0);
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('not the right password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByText('The email or password is not correct.')).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByText('Signed in as')).toBeVisible();

  const all = bodies.join('\n');
  expect(all).not.toMatch(/ARIL|user_id|token_hash|argon2/i);
  expect(all).not.toContain(PASSWORD);
});

test('a taken username is refused with a clear message on the username field; a duplicate e-mail with a generic one', async ({
  browser,
}) => {
  const name = `Dup ${unique()}`;
  const email = `dup.${unique()}@example.com`;
  const first = await browser.newContext();
  const a = await first.newPage();
  await adult(a);
  await register(a, name, email);
  await expect(a.getByText('Signed in as')).toBeVisible();

  const second = await browser.newContext();
  const b = await second.newPage();
  await adult(b);
  await register(b, name.toUpperCase(), `other.${unique()}@example.com`);
  await expect(b.getByText('That username is taken. Choose another.')).toBeVisible();
  await expect(b.getByText('Signed in as')).toHaveCount(0);

  await register(b, `Fresh ${unique()}`, email.toUpperCase());
  await expect(b.getByText('That email address cannot be used.')).toBeVisible();
  await first.close();
  await second.close();
});

test('registration shows server-side password rules and creates no account', async ({ page }) => {
  await adult(page);
  await page.goto('/register');
  await page.getByLabel('Username', { exact: true }).fill(`Weak ${unique()}`);
  await page.getByLabel('Email').fill(`weak.${unique()}@example.com`);
  await page.getByLabel('Password', { exact: true }).fill('1234567890'); // long enough, but a common password
  await page.getByLabel('Confirm password').fill('1234567890');
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page.getByText(/commonly used password/)).toBeVisible();
  await expect(page.getByText('Signed in as')).toHaveCount(0);
});

test('password recovery is not offered and its endpoints do not exist', async ({ page }) => {
  await adult(page);
  await page.goto('/register');
  await expect(page.getByText(/Password recovery is not available/i)).toBeVisible();
  for (const path of ['/v1/account/password-reset', '/v1/account/forgot-password', '/v1/account/recover']) {
    expect((await page.request.get(path)).status(), path).toBe(404);
  }
});

test('a state-changing call from a foreign origin or without the CSRF token is refused', async ({ page }) => {
  await adult(page);
  const noCsrf = await page.request.post('/v1/session/guest', {
    data: { username: 'Sneaky' },
    headers: { origin: 'http://127.0.0.1:4173' },
  });
  expect(noCsrf.status()).toBe(403);
  const foreign = await page.request.post('/v1/session/guest', {
    data: { username: 'Sneaky' },
    headers: { origin: 'https://evil.example' },
  });
  expect(foreign.status()).toBe(403);
});
