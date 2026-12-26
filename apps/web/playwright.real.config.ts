import { defineConfig } from '@playwright/test';

/**
 * Real-backend browser tests (Phase 3). The browser talks to the PRODUCTION web build served by
 * `vite preview`, which proxies /v1 to EdgeFlow (/proxy/api), which routes to the real HTTP API
 * backed by real PostgreSQL and Valkey. Nothing is mocked for the session and account operations.
 *
 * Prerequisites (Codespaces): `npm run dev:deps`, then the API running and registered with
 * EdgeFlow with PUBLIC_ORIGINS including http://127.0.0.1:4173 (see Phases.md Phase 3 verification).
 */
export default defineConfig({
  testDir: './e2e-real',
  timeout: 45_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list'], ['junit', { outputFile: '../../test-reports/e2e-real-junit.xml' }]],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    // Phase 7: real WebRTC between two browser contexts with Chromium's synthetic camera and microphone. The permission is
    // still requested by the page on an explicit click; the flag only answers the browser prompt.
    launchOptions: {
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
    permissions: ['camera', 'microphone'],
  },
  webServer: [
    {
      command: 'npm run build && npx vite preview --host 127.0.0.1 --port 4173 --strictPort',
      url: 'http://127.0.0.1:4173',
      env: { JINGLE_PUBLIC_API_MODE: 'real' },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      // The Admin Console on its own origin (Phase 8); its preview proxies /admin/v1 to the staff API.
      command: 'npm run build && npx vite preview --host 127.0.0.1 --port 5174 --strictPort',
      cwd: '../admin',
      url: 'http://127.0.0.1:5174',
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
