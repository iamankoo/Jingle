import { defineConfig } from '@playwright/test';

/**
 * UI tests run against PRODUCTION builds served by `vite preview`, so the strict CSP and the
 * production online-count rule are exercised for real. The mock-scenario panel is enabled
 * through JINGLE_PUBLIC_MOCK_PANEL so a match can be simulated. Chromium is a local browser
 * download, not a container.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: true,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:4173', trace: 'retain-on-failure' },
  webServer: [
    {
      command: 'npm run build && npx vite preview --host 127.0.0.1 --port 4173 --strictPort',
      url: 'http://127.0.0.1:4173',
      env: { JINGLE_PUBLIC_MOCK_PANEL: 'true' },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'npm run build -w @jingle/admin && npm run preview -w @jingle/admin',
      cwd: '../..',
      url: 'http://127.0.0.1:5174',
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
