import { defineConfig } from 'vitest/config';

// Integration tests need a Redis: `pnpm redis:start` locally, a service container in CI.
export default defineConfig({
  test: {
    include: ['test/**/*.int.test.ts'],
    testTimeout: 20_000,
  },
});
