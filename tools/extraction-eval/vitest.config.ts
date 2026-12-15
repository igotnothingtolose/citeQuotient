import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // No test may reach a model provider: every model in these tests is a fake (S05-04).
    setupFiles: ['test/no-network.ts'],
  },
});
