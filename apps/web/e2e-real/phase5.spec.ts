/* eslint-disable @typescript-eslint/no-non-null-assertion -- a socket the test just waited for */
import AxeBuilder from '@axe-core/playwright';
import { execFileSync } from 'node:child_process';
import { expect, test, type Page, type WebSocket } from '@playwright/test';
import { menuTo } from './ui-nav';

/**
 * Phase 5 against the real backend: the Realtime Gateway, presence and saved-user notifications, with real PostgreSQL and
 * Valkey, real WebSocket connections (through the preview server's /ws proxy, which stands in for the entry proxy; EdgeFlow
 * is not involved), the real outbox consumers in the Background Workers. Runs in Codespaces/CI only.
 */
const PASSWORD = 'a very long passphrase 42';
const run = Date.now().toString(36);
let counter = 0;
const unique = () => `${run}${++counter}`;
const CONTAINER = process.env['JINGLE_POSTGRES_CONTAINER'] ?? 'jingle-local-postgres-1';

/** Seeds a saved entry (the Recent-users route that normally creates one arrives in Phase 7). */
function saveEntry(ownerName: string, savedName: string): void {
  const sql = `INSERT INTO social.saved_users (owner_user_id, saved_user_id, notify_online)
    SELECT o.user_id, s.user_id, true FROM profiles.user_profiles o, profiles.user_profiles s
    WHERE o.username = '${ownerName}' AND s.username = '${savedName}'`;
  execFileSync(
    'docker',
    ['exec', CONTAINER, 'psql', '-U', 'jingle_owner', '-d', 'jingle', '-v', 'ON_ERROR_STOP=1', '-c', sql],
    {
      stdio: 'pipe',
    },
  );
}

async function registered(page: Page, label: string) {
  const name = `P5 ${label} ${unique()}`;
  await page.goto('/');
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();
  await page.goto('/register');
  await page.getByLabel('Username', { exact: true }).fill(name);
  await page.getByLabel('Email').fill(`p5.${unique()}@example.com`);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page.getByText('Signed in as')).toBeVisible();
  return name;
}

async function setSwitch(page: Page, name: RegExp, path: string) {
  await menuTo(page, 'Settings');
  const control = page.getByRole('switch', { name });
  await expect(control).toBeVisible();
  const saved = page.waitForResponse((r) => r.url().includes(path) && r.request().method() === 'PUT' && r.ok());
  await control.click();
  await saved;
  await expect(control).toBeChecked();
}

const frames = (ws: WebSocket) => {
  const seen: string[] = [];
  ws.on('framereceived', (f) => seen.push(String(f.payload)));
  ws.on('framesent', (f) => seen.push(String(f.payload)));
  return seen;
};

test('the home page shows a live online count that the gateway keeps broadcasting', async ({ browser }) => {
  // The exact distinct-identity counts (one per identity across tabs, guests, anonymous sessions) are asserted against isolated
  // state in the integration tests; a shared environment has other sessions coming and going, so this checks the live path.
  const context = await browser.newContext();
  const first = await context.newPage();
  const socket = first.waitForEvent('websocket');
  await first.goto('/');
  await first.getByRole('button', { name: 'I am 18 or older' }).click();
  const ws = await socket;
  const seen = frames(ws);
  await expect(first.getByTestId('online-count')).toBeVisible();
  await expect(first.getByText('(development placeholder)')).toHaveCount(0);
  await expect(first.getByTestId('online-count')).not.toHaveText('0', { timeout: 15_000 }); // the gateway's count has arrived
  expect(Number(await first.getByTestId('online-count').innerText())).toBeGreaterThanOrEqual(1);

  // The Background Workers broadcast the count periodically: more than one update arrives without any page action.
  await expect
    .poll(() => seen.filter((f) => f.includes('presence.count')).length, { timeout: 20_000 })
    .toBeGreaterThanOrEqual(2);

  // A second tab of the same browser session is the same identity and shows a number too.
  const second = await context.newPage();
  await second.goto('/');
  await expect(second.getByTestId('online-count')).toBeVisible();

  expect(seen.join('\n')).not.toMatch(/ARIL|user_?id|password/i);
  const axe = await new AxeBuilder({ page: first }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);
  await context.close();
});

test('an opted-in watcher gets a toast when a saved user goes Online; nothing while the saved user is Invisible', async ({
  browser,
}) => {
  const watcherContext = await browser.newContext();
  const targetContext = await browser.newContext();
  const watcherPage = await watcherContext.newPage();
  const targetPage = await targetContext.newPage();
  const watcherName = await registered(watcherPage, 'watcher');
  const targetName = await registered(targetPage, 'target');

  await setSwitch(watcherPage, /Saved user comes online/, '/v1/profile/notifications');
  saveEntry(watcherName, targetName);

  // The target stays Invisible and reconnects: the watcher hears nothing.
  await targetPage.reload();
  await expect(targetPage.getByText('Signed in as')).toBeVisible();
  await watcherPage.waitForTimeout(3000);
  await expect(watcherPage.getByText(`${targetName} is online.`)).toHaveCount(0);

  // The target chooses to appear online: the watcher is told, once.
  const received = frames(
    await new Promise<WebSocket>((resolve) => {
      watcherPage.once('websocket', resolve);
      void watcherPage.reload();
    }),
  );
  // The watcher is only reachable once the gateway has subscribed its delivery channel, which happens before `session.ready`.
  // A notification published earlier is dropped by design (there is no inbox), so wait for readiness, not for the socket's creation.
  await expect.poll(() => received.some((f) => f.includes('session.ready')), { timeout: 20_000 }).toBe(true);
  await setSwitch(targetPage, /Appear online/, '/v1/profile/visibility');
  await expect(watcherPage.getByText(`${targetName} is online.`)).toBeVisible({ timeout: 15_000 });
  await expect(watcherPage.getByText(`${targetName} is online.`)).toHaveCount(1);
  const text = received.join('\n');
  expect(text).toContain('notification.saved_user_online');
  expect(text).not.toMatch(/ARIL|user_?id/i);
  const axe = await new AxeBuilder({ page: watcherPage }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);
  await watcherContext.close();
  await targetContext.close();
});

test('logging out closes the socket at once; the page reconnects as the new (anonymous) session', async ({ page }) => {
  const opened: WebSocket[] = [];
  page.on('websocket', (ws) => opened.push(ws));
  await registered(page, 'logout');
  // Registering replaces the session, so the socket of the anonymous session was closed and a new one opened.
  await expect.poll(() => opened.at(-1)?.isClosed() === false, { timeout: 15_000 }).toBe(true);
  const current = opened.at(-1)!;
  const closed = new Promise<void>((resolve) => current.on('close', () => resolve()));
  const before = opened.length;
  await page.getByRole('button', { name: 'Log out' }).click();
  await closed;
  await expect.poll(() => opened.length, { timeout: 15_000 }).toBeGreaterThan(before); // reconnected with the new cookie
  expect(opened.at(-1)?.url()).toContain('/ws?ps=');
  await expect(page.getByTestId('online-count')).toBeVisible({ timeout: 15_000 });
});

test('restarting EdgeFlow does not close the WebSocket (the signaling path does not pass through it)', async ({
  page,
}) => {
  const EDGEFLOW = process.env['JINGLE_EDGEFLOW_CONTAINER'] ?? 'jingle-local-edgeflow-1';
  // Listening starts as the socket appears: `session.ready` can arrive before an awaited event returns.
  const opened = new Promise<{ ws: WebSocket; seen: string[] }>((resolve) =>
    page.once('websocket', (ws) => resolve({ ws, seen: frames(ws) })),
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  const { ws, seen } = await opened;
  await expect.poll(() => seen.some((f) => f.includes('session.ready'))).toBe(true);

  execFileSync('docker', ['restart', EDGEFLOW], { stdio: 'pipe' }); // the local development container, not production
  await expect
    .poll(
      async () => {
        try {
          return (await fetch('http://127.0.0.1:8080/proxy/api/v1/meta')).status;
        } catch {
          return 0;
        }
      },
      { timeout: 60_000 },
    )
    .toBe(200);

  expect(ws.isClosed()).toBe(false);
  const before = seen.filter((f) => f.includes('presence.count')).length;
  await expect
    .poll(() => seen.filter((f) => f.includes('presence.count')).length, { timeout: 20_000 })
    .toBeGreaterThan(before);
});
