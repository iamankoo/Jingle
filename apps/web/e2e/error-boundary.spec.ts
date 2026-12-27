import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ageGate } from './helpers';

/**
 * The application error boundary in a real browser. The mock-UI build has a test-only route that throws while rendering
 * (`/__test/render-error`, present only where the mock panel is); it carries a secret-looking value in its error message so
 * the test can prove that nothing from the error reaches the page or the log.
 */
const SECRET = 'hunter2-typed-secret';

async function goClientSide(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

test.describe('error boundary in a browser', () => {
  test('a render error shows an accessible fallback, leaks nothing, does not loop and lets the person leave', async ({
    page,
  }) => {
    const logged: string[] = [];
    const everything: string[] = [];
    page.on('console', (message) => {
      everything.push(message.text());
      if (message.text().startsWith('{"event":"ui_render_error"')) logged.push(message.text());
    });
    page.on('pageerror', (error) => everything.push(error.message));

    await ageGate(page);
    await goClientSide(page, '/__test/render-error');

    // visible, announced, structured
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Something went wrong' })).toBeVisible();
    await expect(page.locator('main')).toHaveCount(1);
    await expect(page.locator('h1')).toHaveCount(1);

    // nothing from the error on the page or in the structured log
    expect(await page.locator('body').innerText()).not.toContain(SECRET);
    expect(await page.locator('body').innerText()).not.toMatch(/TypeError|probe: render failed|\.tsx?:\d+/);
    // React retries a failed render once, so the production build may report it twice; each report is safe on its own.
    expect(logged.length).toBeGreaterThanOrEqual(1);
    expect(logged.length).toBeLessThanOrEqual(2);
    for (const line of logged) {
      expect(line).not.toContain(SECRET);
      const record = JSON.parse(line) as Record<string, string>;
      expect(Object.keys(record).sort()).toEqual(['component', 'error', 'event', 'level', 'route', 'time']);
      expect(record.route).toBe('/__test/render-error');
    }

    // accessibility, including colour contrast
    const results = await new AxeBuilder({ page }).disableRules(['region']).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    await expect(page.getByRole('link', { name: 'Go to the home page' })).toHaveAttribute('href', '/');

    // keyboard: the retry button is reachable by Tab and operable with Enter; it fails again and no retry remains
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(alert).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Go to the home page' })).toBeVisible();

    // navigating to another route is tried afresh, without a reload
    await goClientSide(page, '/about');
    await expect(page.getByRole('heading', { name: 'About Jingle Mingle' })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);

    // the secret is in no console output of the whole run except React's own development message, which a production build does not print
    expect(everything.filter((line) => line.startsWith('{') && line.includes(SECRET))).toEqual([]);
  });
});
