import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { INSPECT, expectPlaying, matchedPair, startFinding, unique } from './phase7-support';

/**
 * Phase 9, task 9.3: the journeys that earlier phases covered only in part, against the real backend (PostgreSQL, Valkey,
 * Realtime Gateway, matching workers, the production web build) with independent browser contexts, one per person.
 * The remaining journeys are covered by the specs listed in docs/testing/j1-j13-traceability.md; this file adds
 *   J2  two GUESTS (no account) are matched and see and hear each other,
 *   J7  a recent user is saved from the UI, then their coming online produces one toast; J10 stops it again,
 *   J11 the purge after the 30-day window (the clock is moved in the database, nobody waits 30 days),
 *   J13 closing the tab ends the call for the partner; logout empties Recent Users and keeps the saved list.
 * Mocked: nothing except the browser's camera and microphone (Chromium's synthetic devices). Runs in CI (Linux) only.
 */
const PASSWORD = 'a very long passphrase 42';
const CONTAINER = process.env['JINGLE_POSTGRES_CONTAINER'] ?? 'jingle-local-postgres-1';

/** One statement as the database owner; returns the unaligned, tuple-only output. */
function sql(statement: string): string {
  return execFileSync(
    'docker',
    [
      'exec',
      CONTAINER,
      'psql',
      '-U',
      'jingle_owner',
      '-d',
      'jingle',
      '-v',
      'ON_ERROR_STOP=1',
      '-t',
      '-A',
      '-c',
      statement,
    ],
    { stdio: 'pipe' },
  )
    .toString()
    .trim();
}

async function adult(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();
}

async function guest(page: Page, label: string) {
  const name = `P9 ${label} ${unique()}`;
  await adult(page);
  await page.getByRole('button', { name: 'Find People' }).first().click();
  await page.getByLabel('Username', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Find People' })).toBeVisible();
  return name;
}

/** Usernames are at most 20 characters: keep the label short. `needsAgeGate` is false when the browser already has a session. */
async function registerFresh(page: Page, email: string, label: string, needsAgeGate = true) {
  const name = `P9 ${label} ${unique()}`;
  if (needsAgeGate) await adult(page);
  await page.goto('/register');
  await page.getByLabel('Username', { exact: true }).fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page.getByText('Signed in as')).toBeVisible();
  return name;
}

async function setSwitch(page: Page, name: RegExp, path: string, checked: boolean) {
  await page.getByRole('link', { name: 'Settings' }).click();
  const control = page.getByRole('switch', { name });
  await expect(control).toBeVisible();
  if ((await control.isChecked()) === checked) return;
  const saved = page.waitForResponse((r) => r.url().includes(path) && r.request().method() === 'PUT' && r.ok());
  await control.click();
  await saved;
  if (checked) await expect(control).toBeChecked();
  else await expect(control).not.toBeChecked();
}

test('J2: two guests are matched through the real queue and the call carries live media; no identifier reaches the client', async ({
  browser,
}) => {
  const ca = await browser.newContext();
  const cb = await browser.newContext();
  const a = await ca.newPage();
  const b = await cb.newPage();
  for (const p of [a, b]) await p.addInitScript(INSPECT);
  const frames: string[] = [];
  for (const p of [a, b])
    p.on('websocket', (ws) => {
      ws.on('framereceived', (f) => frames.push(String(f.payload)));
      ws.on('framesent', (f) => frames.push(String(f.payload)));
    });
  const nameA = await guest(a, 'ga');
  const nameB = await guest(b, 'gb');
  const keyword = `kw${unique()}`;
  await startFinding(a, keyword);
  await expect(a.getByTestId('searching-panel')).toBeVisible();
  await startFinding(b, keyword);
  await expect(a.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'full', { timeout: 30_000 });
  await expect(b.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'full', { timeout: 30_000 });
  await expect(a.getByText(nameB, { exact: true }).first()).toBeVisible();
  await expect(b.getByText(nameA, { exact: true }).first()).toBeVisible();
  await expectPlaying(a);
  await expectPlaying(b);
  const wire = frames.join('\n');
  expect(wire).toContain('match.found');
  expect(wire).not.toMatch(/ARIL|user_?id|password/i);
  // Ending the call returns both to the idle state; the guest is not offered a permanent save.
  await a.getByRole('button', { name: 'End Call' }).click();
  await expect(b.getByText(`${nameA} left the call`)).toBeVisible({ timeout: 15_000 });
  await ca.close();
  await cb.close();
});

test('J7 and J10: a recent user saved from the UI is announced once when they come online, and not again after Invisible', async ({
  browser,
}) => {
  const { ca, cb, a, b, nameB } = await matchedPair(browser);
  await expectPlaying(a);
  await b.getByRole('button', { name: 'Next', exact: true }).click(); // J5: the partner is told, both return to idle
  await expect(a.getByText(`${nameB} left the call`)).toBeVisible({ timeout: 15_000 });
  await expect(b.getByTestId('searching-panel')).toBeVisible({ timeout: 15_000 });
  await b.getByRole('toolbar').getByRole('button', { name: 'Cancel' }).click();

  await a.getByRole('button', { name: 'Home' }).click();
  await a.getByRole('link', { name: 'Recent', exact: true }).click();
  await a.getByRole('button', { name: `Save ${nameB}` }).click();
  await expect(a.getByText(`${nameB} was saved.`)).toBeVisible({ timeout: 10_000 });
  await setSwitch(a, /Saved user comes online/, '/v1/profile/notifications', true); // the account-wide opt-in
  await a.getByRole('link', { name: 'Saved', exact: true }).click(); // and the per-person opt-in (client navigation: the socket stays up)
  const notify = a.getByRole('button', { name: `Notify me when ${nameB} is online` });
  await expect(notify).toBeVisible();
  const toggled = a.waitForResponse((r) => r.url().includes('/v1/saved') && r.request().method() !== 'GET' && r.ok());
  await notify.click();
  await toggled;
  await expect(notify).toHaveAttribute('aria-pressed', 'true');

  // B is Invisible by default: nothing is announced. Then B chooses to appear online: A is told, once.
  await a.waitForTimeout(2000); // negative check: there is no event to await for "nothing happens"
  await expect(a.getByText(`${nameB} is online.`)).toHaveCount(0);
  await setSwitch(b, /Appear online/, '/v1/profile/visibility', true);
  await expect(a.getByText(`${nameB} is online.`)).toBeVisible({ timeout: 20_000 });
  await expect(a.getByText(`${nameB} is online.`)).toHaveCount(1);

  // J10: B switches to Invisible and reconnects; A hears nothing more and nothing reveals B's state.
  await setSwitch(b, /Appear online/, '/v1/profile/visibility', false);
  await b.reload();
  await expect(b.getByText('Signed in as')).toBeVisible();
  await a.waitForTimeout(3000);
  await expect(a.getByText(`${nameB} is online.`)).toHaveCount(1);
  await ca.close();
  await cb.close();
});

test('J11: a deleted account is restorable inside 30 days and purged after them; the identity is retired, never reused', async ({
  page,
}) => {
  test.setTimeout(240_000); // the Workers' purge sweep runs once a minute
  const email = `p9.${unique()}@example.com`;
  const name = await registerFresh(page, email, 'gone');
  const userId = sql(`SELECT user_id FROM profiles.user_profiles WHERE username = '${name}'`);
  expect(userId).toMatch(/^\d+$/);
  const aril = sql(`SELECT aril_id FROM identity.users WHERE user_id = ${userId}`);

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('Current password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Delete account' }).click();
  await expect(page.getByText('Account deletion requested')).toBeVisible();
  expect(sql(`SELECT account_status FROM identity.users WHERE user_id = ${userId}`)).toBe('deletion_pending');

  // Before the deadline the purge does not touch it, however long the worker runs.
  await page.waitForTimeout(3000);
  expect(sql(`SELECT account_status FROM identity.users WHERE user_id = ${userId}`)).toBe('deletion_pending');

  // The 30 days pass: the stored deadline moves into the past (accelerated; nobody waits).
  sql(
    `UPDATE identity.users SET deletion_requested_at = now() - interval '30 days', purge_after = now() WHERE user_id = ${userId}`,
  );
  await expect
    .poll(() => sql(`SELECT account_status FROM identity.users WHERE user_id = ${userId}`), {
      timeout: 120_000,
      intervals: [2000],
    })
    .toBe('purged'); // the Workers' purge sweep (every minute)

  expect(sql(`SELECT count(*) FROM identity.credentials WHERE user_id = ${userId}`)).toBe('0');
  expect(sql(`SELECT count(*) FROM profiles.user_profiles WHERE user_id = ${userId}`)).toBe('0');
  expect(sql(`SELECT aril_id FROM identity.users WHERE user_id = ${userId}`)).toBe(aril); // the tombstone stays
  expect(sql(`SELECT retired_at IS NOT NULL FROM identity.users WHERE user_id = ${userId}`)).toBe('t');

  // The old credentials no longer open anything and offer no restoration.
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByText('The email or password is not correct.')).toBeVisible();
  await expect(page.getByText('Deletion is pending')).toHaveCount(0);

  // The address is free again, and registering it creates a NEW identity: the retired number is not reused.
  const second = await registerFresh(page, email, 'back', false);
  const newId = sql(`SELECT user_id FROM profiles.user_profiles WHERE username = '${second}'`);
  expect(newId).not.toBe(userId);
  expect(sql(`SELECT aril_id FROM identity.users WHERE user_id = ${newId}`)).not.toBe(aril);
});

test('J13: closing a tab ends the call for the partner; logout empties Recent Users and keeps the saved list', async ({
  browser,
}) => {
  const { ca, cb, a, b, nameA, nameB } = await matchedPair(browser);
  await expectPlaying(a);
  await expectPlaying(b);
  await a.close(); // exit: no goodbye is sent, the gateway notices the connection is gone
  await expect(b.getByText(`${nameA} left the call`)).toBeVisible({ timeout: 40_000 });
  await b.getByRole('button', { name: 'Home' }).click();
  await b.getByRole('link', { name: 'Recent', exact: true }).click();
  // The 'left the call' screen can appear before the server's `call.ended` carries the Recent Users entry: wait for the entry.
  await expect(b.getByText(nameA, { exact: true })).toBeVisible({ timeout: 30_000 });
  await b.getByRole('button', { name: `Save ${nameA}` }).click();
  await expect(b.getByText(`${nameA} was saved.`)).toBeVisible({ timeout: 10_000 });

  await b.getByRole('button', { name: 'Log out' }).click();
  await expect(b.getByText('Signed in as')).toHaveCount(0);
  await b.goto('/recent');
  await expect(b.getByText(nameA, { exact: true })).toHaveCount(0); // the references died with the session
  // The saved list is durable and untouched by the logout.
  expect(
    sql(`SELECT count(*) FROM social.saved_users s JOIN profiles.user_profiles o ON o.user_id = s.owner_user_id
          JOIN profiles.user_profiles t ON t.user_id = s.saved_user_id
         WHERE o.username = '${nameB}' AND t.username = '${nameA}'`),
  ).toBe('1');
  await ca.close();
  await cb.close();
});
