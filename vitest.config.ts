import { defineConfig } from 'vitest/config';

/**
 * Two projects:
 *  - unit: no external service; runs anywhere.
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
            'apps/*/src/**/*.test.ts',
            'apps/*/test/unit/**/*.test.ts',
            'packages/*/src/**/*.test.ts',
            'tools/**/*.test.mjs',
          ],
          environment: 'node',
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
