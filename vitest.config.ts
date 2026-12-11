import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * Three projects:
 *  - unit: server and tooling tests; no external service; runs anywhere.
 *  - web: component and logic tests of the Web Client and Admin Console, in jsdom.
 *    Browser journeys, responsive checks and axe run in Playwright (npm run test:e2e).
 *  - integration: needs real PostgreSQL and Valkey (and EdgeFlow for its suite).
 *    It runs in GitHub Codespaces or CI, never against local Docker Desktop
 *    (owner instruction, 2026-12-11). A missing service FAILS the run; nothing
 *    is skipped silently.
 */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: [
            'apps/server/src/**/*.test.ts',
            'apps/server/test/unit/**/*.test.ts',
            'packages/*/src/**/*.test.ts',
            'tools/**/*.test.mjs',
          ],
          environment: 'node',
        },
      },
      {
        plugins: [react()],
        test: {
          name: 'web',
          include: ['apps/web/src/**/*.test.{ts,tsx}', 'apps/admin/src/**/*.test.{ts,tsx}'],
          environment: 'jsdom',
          setupFiles: ['apps/web/test/setup.ts'],
          css: false,
        },
      },
      {
        test: {
          name: 'integration',
          include: ['apps/server/test/integration/**/*.test.ts'],
          environment: 'node',
          fileParallelism: false,
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
