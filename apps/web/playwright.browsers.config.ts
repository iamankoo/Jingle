import { defineConfig, devices } from '@playwright/test';
import real from './playwright.real.config';

/**
 * The real-backend specs in the three browser engines (closure step 9). Same prerequisites as
 * `playwright.real.config.ts`. Cameras and microphones are synthetic in every engine, so this says nothing about real
 * devices. Playwright's WebKit is not Safari, and Playwright's Firefox is a patched build.
 */
export default defineConfig(real, {
  use: { launchOptions: {}, permissions: [] },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        permissions: ['camera', 'microphone'],
        launchOptions: {
          args: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            '--autoplay-policy=no-user-gesture-required',
          ],
        },
      },
    },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        launchOptions: {
          firefoxUserPrefs: {
            'media.navigator.streams.fake': true,
            'media.navigator.permission.disabled': true,
            'media.autoplay.default': 0,
            // Both browsers are on one host: allow the loopback path the other engines use.
            'media.peerconnection.ice.loopback': true,
          },
        },
      },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'], permissions: ['camera', 'microphone'] } },
  ],
});
