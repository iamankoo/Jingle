import AxeBuilder from '@axe-core/playwright';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { expectPlaying, matchedPair, startFinding, unique } from './phase7-support';
import { openChat } from './ui-nav';

/**
 * Phase 8 against the real backend: journeys J9 (report and block) and J12 (staff moderation). The staff account is
 * created by the real bootstrap command, which only works on a database with no staff (dev:reset).
 */
const ADMIN = 'http://127.0.0.1:5174';
const ROOT = resolve(process.cwd(), '../..');
const LOGIN = `boss${unique()}`;
const PASSWORD = 'violet-harbour-quartz-84';
let secret: Buffer;

function fromBase32(text: string): Buffer {
  const bits = [...text]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
}

/** RFC 6238, as an authenticator app computes it. `offset` picks a neighbouring step: each step is accepted once. */
function code(offset: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const at = (mac[mac.length - 1] ?? 0) & 0x0f;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

function bootstrapStaff(): void {
  const dir = mkdtempSync(join(tmpdir(), 'jm-staff-'));
  const file = join(dir, 'people.json');
  writeFileSync(
    file,
    JSON.stringify([{ login: LOGIN, displayName: 'Test Moderator', role: 'super_admin', password: PASSWORD }]),
  );
  const out = execFileSync('npm', ['run', '-s', 'admin:bootstrap', '--', '--file', file], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  rmSync(dir, { recursive: true, force: true });
  const found = /secret=([A-Z2-7]+)/.exec(out);
  if (!found?.[1]) throw new Error('bootstrap printed no authenticator link');
  secret = fromBase32(found[1]);
}

async function reportFromCall(page: Page, category: string) {
  await page.getByRole('button', { name: 'Report user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Report this user' });
  await expect(dialog.getByRole('button', { name: 'Submit report' })).toBeDisabled();
  await dialog.getByRole('radio', { name: category }).check();
  await dialog.getByLabel('Details (optional)').fill('Said something abusive.');
  await dialog.getByRole('button', { name: 'Submit report' }).click();
  await expect(dialog.getByRole('status')).toContainText('Your report was received');
  await dialog.getByRole('button', { name: 'Done' }).click();
}

test('J9: report and block from a call; the pair never meets again and the other person learns nothing', async ({
  browser,
}) => {
  const { ca, cb, a, b, frames } = await matchedPair(browser);
  await expectPlaying(a);
  await a.getByRole('button', { name: 'Report user' }).click();
  const axe = await new AxeBuilder({ page: a }).include('[role="dialog"]').analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await a.keyboard.press('Escape');
  await reportFromCall(a, 'Harassment or bullying');

  await openChat(a); // Block is in the chat header
  await a.getByRole('button', { name: 'Block', exact: true }).click();
  await a.getByRole('button', { name: 'Block user' }).click();
  await expect(b.getByRole('heading', { name: /left the call|Call ended/ })).toBeVisible({ timeout: 15_000 });
  // Their own "Report <name>" button is expected; nothing may say they were blocked or reported.
  const shown = (await b.getByRole('main').innerText()).replace(/Report [^\n]*/g, '');
  expect(shown).not.toMatch(/blocked|reported|block/i);
  expect(frames.join('\n')).not.toMatch(/ARIL\d{8}/);

  const keyword = `again${unique()}`;
  await startFinding(a, keyword);
  await startFinding(b, keyword);
  await a.waitForTimeout(8_000);
  for (const page of [a, b]) {
    await expect(page.getByTestId('tile-remote')).not.toHaveAttribute('data-placement', 'half');
  }
  // Leave no search behind: a lingering searcher would be matched with the next test's users.
  for (const page of [a, b]) {
    await page.getByRole('button', { name: 'Cancel', exact: true }).first().click();
    await expect(page).toHaveURL(/\/find/);
  }
  await ca.close();
  await cb.close();
});

async function signIn(page: Page) {
  await page.goto(ADMIN);
  // The step-up below needs a later time step, so do not start on the edge of one.
  if ((Date.now() / 1000) % 30 > 25) await page.waitForTimeout(6_000);
  await page.getByLabel('Sign-in name').fill(LOGIN);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByLabel(/6-digit code/).fill(code(-1));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('navigation', { name: 'Administration' })).toBeVisible();
}

test('J12: staff review the report, suspend the person during their call, and the audit log records it', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  bootstrapStaff();
  const { ca, cb, a, b, nameB } = await matchedPair(browser);
  // Media is proven by the Phase 7 specs; this journey needs the call to exist, which matchedPair has awaited.
  await reportFromCall(a, 'Threats or abuse');

  const staff = await browser.newContext();
  const admin = await staff.newPage();
  await signIn(admin);
  const nav = admin.getByRole('navigation', { name: 'Administration' });
  await nav.getByRole('link', { name: 'Reports and moderation' }).click();
  await admin
    .getByRole('row')
    .filter({ hasText: nameB })
    .getByRole('button', { name: /Open report/ })
    .click();
  await expect(admin.getByText('Said something abusive.')).toBeVisible();

  const decision = admin.getByRole('form', { name: 'Decision' });
  await decision.getByLabel('Decision').selectOption('temporary_suspension');
  await expect(decision.getByRole('button', { name: 'Record decision' })).toBeDisabled();
  await decision.getByLabel('Duration in hours').fill('24');
  await decision.getByLabel('Notes (required)').fill('Threatening language.');
  await decision.getByRole('button', { name: 'Record decision' }).click();
  const confirm = admin.getByRole('dialog', { name: 'Confirm it is you' });
  const recorded = admin.getByRole('cell', { name: 'temporary suspension' });
  await expect(confirm.or(recorded).first()).toBeVisible();
  if (await confirm.isVisible()) {
    await confirm.getByLabel('Password').fill(PASSWORD);
    await confirm.getByLabel(/6-digit code/).fill(code(0));
    await confirm.getByRole('button', { name: 'Confirm' }).click();
  }
  await expect(recorded).toBeVisible();

  // Enforced on the server, at once: the call is over and the session no longer works.
  await expect(a.getByRole('heading', { name: /left the call|Call ended/ })).toBeVisible({ timeout: 20_000 });
  await expect.poll(async () => (await b.request.get('/v1/profile')).status()).toBeGreaterThanOrEqual(401);

  await nav.getByRole('link', { name: 'Audit logs' }).click();
  await expect(admin.getByRole('cell', { name: 'report.decide' }).first()).toBeVisible();
  await admin.getByRole('button', { name: 'Check integrity' }).click();
  await expect(admin.getByText(/the chain is intact/)).toBeVisible();

  // Every module loads for real, with no accessibility violation and no sideways scrolling on a phone.
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 360, height: 740 },
  ]) {
    await admin.setViewportSize(viewport);
    for (const link of await nav.getByRole('link').all()) {
      const title = (await link.textContent()) ?? '';
      await link.click();
      await expect(admin.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await expect(admin.getByText('Loading…')).toHaveCount(0);
      await expect(admin.getByRole('alert')).toHaveCount(0);
      const overflow = await admin.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${title} at ${viewport.width}`).toBeLessThanOrEqual(0);
      const result = await new AxeBuilder({ page: admin }).analyze();
      expect(
        result.violations.map((v) => v.id),
        `${title} at ${viewport.width}`,
      ).toEqual([]);
    }
  }
  await admin.getByRole('button', { name: 'Sign out' }).click();
  await expect(admin.getByRole('heading', { name: 'Staff sign-in' })).toBeVisible();
  await staff.close();
  await ca.close();
  await cb.close();
});
