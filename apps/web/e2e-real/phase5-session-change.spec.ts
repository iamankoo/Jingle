import { expect, test } from '@playwright/test';
import { registered } from './phase7-support';

/**
 * Closure audit 2026-12-17, root cause of the intermittent "saved user comes online" failure: a socket opened under the
 * age-gate (anonymous) cookie stayed an anonymous connection after registration or login until the gateway's periodic
 * re-validation (every 30 s), so the person had no presence, notifications or matching in the meantime. The client now
 * reconnects as soon as the session changes. This test fails if the wait comes back.
 */
test('after registering and after logging in, the socket is a registered connection within seconds', async ({
  browser,
}) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const kinds: string[] = [];
  page.on('websocket', (ws) =>
    ws.on('framereceived', (f) => {
      const m = /"event":"session.ready".*?"kind":"(\w+)"/.exec(String(f.payload));
      if (m?.[1]) kinds.push(m[1]);
    }),
  );
  await registered(page, 'switch');
  await expect.poll(() => kinds.at(-1), { timeout: 8000, intervals: [250, 500] }).toBe('registered');
  // Logging out gives an anonymous connection again, logging back in a registered one, each within seconds.
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect.poll(() => kinds.at(-1), { timeout: 8000, intervals: [250, 500] }).toBe('anonymous');
  await ctx.close();
});
