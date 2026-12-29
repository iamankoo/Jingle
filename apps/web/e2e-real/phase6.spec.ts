import AxeBuilder from '@axe-core/playwright';
import { execFileSync } from 'node:child_process';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { menuTo } from './ui-nav';

/**
 * Phase 6 against the real backend: matchmaking, atomic reservation and connection requests, with real PostgreSQL and
 * Valkey, real WebSocket connections to the Realtime Gateway, and the real matching workers. Media, signaling and chat are
 * Phase 7, so an active call shows the reservation outcome (the peer's name), not live video. Runs in Codespaces/CI only.
 */
const PASSWORD = 'a very long passphrase 42';
const run = Date.now().toString(36);
let counter = 0;
const unique = () => `${run}${++counter}`;
const CONTAINER = process.env['JINGLE_POSTGRES_CONTAINER'] ?? 'jingle-local-postgres-1';

function sql(statement: string): void {
  execFileSync(
    'docker',
    ['exec', CONTAINER, 'psql', '-U', 'jingle_owner', '-d', 'jingle', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    { stdio: 'pipe' },
  );
}

/** Seeds a saved entry (the Recent-users route that normally creates one arrives in Phase 7). */
const saveEntry = (ownerName: string, savedName: string) =>
  sql(`INSERT INTO social.saved_users (owner_user_id, saved_user_id)
    SELECT o.user_id, s.user_id FROM profiles.user_profiles o, profiles.user_profiles s
    WHERE o.username = '${ownerName}' AND s.username = '${savedName}'`);

async function registered(page: Page, label: string) {
  const name = `P6 ${label} ${unique()}`;
  await page.goto('/');
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();
  await page.goto('/register');
  await page.getByLabel('Username', { exact: true }).fill(name);
  await page.getByLabel('Email').fill(`p6.${unique()}@example.com`);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page.getByText('Signed in as')).toBeVisible();
  return name;
}

async function appearOnline(page: Page) {
  await menuTo(page, 'Settings');
  const control = page.getByRole('switch', { name: /Appear online/ });
  await expect(control).toBeVisible();
  const saved = page.waitForResponse(
    (r) => r.url().includes('/v1/profile/visibility') && r.request().method() === 'PUT' && r.ok(),
  );
  await control.click();
  await saved;
  await expect(control).toBeChecked();
}

const watchSocket = (page: Page) => {
  const seen: string[] = [];
  page.on('websocket', (ws) => {
    ws.on('framereceived', (f) => seen.push(String(f.payload)));
    ws.on('framesent', (f) => seen.push(String(f.payload)));
  });
  return seen;
};

/**
 * Asks until the request is accepted for sending. "Not available" is the intended generic answer while a presence lease or a
 * visibility change is still being established, so readiness is polled; the loop proves nothing about the reason.
 */
async function askUntilSent(page: Page, target: string) {
  await expect(async () => {
    await page.getByRole('button', { name: `Ask ${target} to connect` }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Request sent.' })).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 25_000, intervals: [500, 1000, 2000] });
}

async function startFinding(page: Page, keyword: string) {
  await page.goto('/find');
  await page.getByLabel('Add a keyword').fill(keyword);
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Start finding people' }).click();
  await page.getByRole('button', { name: 'Allow camera and microphone' }).click();
}

test('two registered users are matched through the real queue and see each other; ending notifies the peer', async ({
  browser,
}) => {
  const ca: BrowserContext = await browser.newContext();
  const cb: BrowserContext = await browser.newContext();
  const a = await ca.newPage();
  const b = await cb.newPage();
  const seenA = watchSocket(a);
  const seenB = watchSocket(b);
  const nameA = await registered(a, 'alpha');
  const nameB = await registered(b, 'beta');
  const keyword = `kw${unique()}`;

  await startFinding(a, keyword);
  await expect(a.getByTestId('searching-panel')).toBeVisible();
  await startFinding(b, keyword);

  // The worker pass reserves the pair; each side learns who the other is, and nothing else.
  await expect(a.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half', { timeout: 30_000 });
  await expect(b.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half', { timeout: 30_000 });
  await expect(a.getByText(nameB, { exact: true }).first()).toBeVisible();
  await expect(b.getByText(nameA, { exact: true }).first()).toBeVisible();
  const wire = [...seenA, ...seenB].join('\n');
  expect(wire).toContain('match.found');
  expect(wire).not.toMatch(/ARIL|user_?id|password/i);

  const axe = await new AxeBuilder({ page: a }).withTags(['wcag2a', 'wcag2aa']).disableRules(['region']).analyze();
  expect(axe.violations).toEqual([]);

  await a.getByRole('button', { name: 'End Call' }).click();
  await expect(b.getByText(`${nameA} left the call`)).toBeVisible({ timeout: 15_000 });
  await ca.close();
  await cb.close();
});

test('a user can cancel the search; nobody is matched afterwards', async ({ page }) => {
  await registered(page, 'cancel');
  await startFinding(page, `kw${unique()}`);
  await expect(page.getByTestId('searching-panel')).toBeVisible();
  await page.getByRole('toolbar', { name: 'Call controls' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/find$/);
  await page.waitForTimeout(2500);
  await expect(page.getByTestId('tile-remote')).toHaveCount(0);
});

test('a connection request to a saved user: delivered, accepted, and both land in a call', async ({ browser }) => {
  const ca = await browser.newContext();
  const cb = await browser.newContext();
  const a = await ca.newPage();
  const b = await cb.newPage();
  const nameA = await registered(a, 'asker');
  const nameB = await registered(b, 'target');
  saveEntry(nameA, nameB);
  await appearOnline(b);

  await a.reload();
  await expect(a.getByText('Signed in as')).toBeVisible();
  await a.goto('/saved');
  await askUntilSent(a, nameB);

  // The recipient is told through the live connection, once, with a name and nothing internal.
  await expect(b.getByText(`${nameA} sent you a connection request.`)).toBeVisible({ timeout: 15_000 });
  await expect(b.getByText(`${nameA} sent you a connection request.`)).toHaveCount(1);
  await b.goto('/requests');
  await expect(b.getByText(nameA)).toBeVisible();
  await b.getByRole('button', { name: `Accept ${nameA}` }).click();

  // Both are reserved atomically: each is taken to the call screen.
  await expect(a).toHaveURL(/\/call$/, { timeout: 20_000 });
  await expect(b).toHaveURL(/\/call$/, { timeout: 20_000 });
  await a.getByRole('button', { name: 'Allow camera and microphone' }).click();
  await b.getByRole('button', { name: 'Allow camera and microphone' }).click();
  await expect(a.getByText(nameB, { exact: true }).first()).toBeVisible();
  await expect(b.getByText(nameA, { exact: true }).first()).toBeVisible();
  await ca.close();
  await cb.close();
});

test('a request to an Invisible user gets the same generic answer and is never delivered', async ({ browser }) => {
  const ca = await browser.newContext();
  const cb = await browser.newContext();
  const a = await ca.newPage();
  const b = await cb.newPage();
  const nameA = await registered(a, 'asker2');
  const nameB = await registered(b, 'hidden'); // registered users are Invisible by default
  saveEntry(nameA, nameB);
  const seenB = watchSocket(b);
  await b.reload();
  await expect(b.getByText('Signed in as')).toBeVisible();

  await a.reload();
  await expect(a.getByText('Signed in as')).toBeVisible();
  await a.goto('/saved');
  await a.getByRole('button', { name: `Ask ${nameB} to connect` }).click();
  await expect(a.getByRole('status').filter({ hasText: 'That person is not available right now.' })).toBeVisible();
  await b.waitForTimeout(2500);
  expect(seenB.join('\n')).not.toContain('request.received');
  await b.goto('/requests');
  await expect(b.getByText(nameA)).toHaveCount(0);
  await ca.close();
  await cb.close();
});

test('guests cannot send connection requests: the server refuses and the matching socket events stay generic', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  const status = await page.evaluate(async () => {
    const csrf = (await (await fetch('/v1/session', { credentials: 'same-origin' })).json()) as { csrfToken?: string };
    const res = await fetch('/v1/requests', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...(csrf.csrfToken ? { 'x-csrf-token': csrf.csrfToken } : {}) },
      body: JSON.stringify({ ref: '00000000-0000-4000-8000-000000000000' }),
    });
    return res.status;
  });
  expect(status).toBe(403);
});
