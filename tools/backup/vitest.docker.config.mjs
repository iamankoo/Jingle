import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['tools/backup/**/*.docker.itest.mjs'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 240_000,
  },
});
