import { expect, test } from '@playwright/test';

/**
 * The render-error probe route used by the mock-UI error-boundary test must not exist in a real-mode build (the build that
 * is deployed): there it is an ordinary unknown page.
 */
test('the test-only render-error route does not exist in a real-mode build', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await page.evaluate(() => {
    history.pushState({}, '', '/__test/render-error');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
});
