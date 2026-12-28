import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

/** UI redesign validation: every screen in both themes at every representative viewport, in Chromium, Firefox and WebKit. */
export default defineConfig(base, {
  testMatch: ['ui-redesign.spec.ts'],
  timeout: 90_000,
  fullyParallel: true,
  expect: { timeout: 10_000 },
  reporter: [['list']],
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
