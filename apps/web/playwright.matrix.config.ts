import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/**
 * Phase 9.8 browser matrix: the mock-mode UI specs in Chromium, Firefox and WebKit. Playwright's WebKit is not Safari and
 * Playwright's Firefox is a patched build; viewports are emulated. This is not physical-device evidence.
 */
export default defineConfig(base, {
  testMatch: ['phase9-8-matrix.spec.ts', 'journey.spec.ts', 'responsive.spec.ts', 'error-boundary.spec.ts'],
  fullyParallel: true,
  // Firefox and WebKit on a shared CI runner render the same pages more slowly than Chromium; the checks are unchanged.
  expect: { timeout: 10_000 },
  reporter: [['list'], ['junit', { outputFile: 'test-results/phase9-8/junit.xml' }]],
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        permissions: ['camera', 'microphone'],
        launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
      },
    },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        launchOptions: {
          firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true },
        },
      },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'], permissions: ['camera', 'microphone'] } },
  ],
});
