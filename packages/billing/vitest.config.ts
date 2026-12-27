import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    exclude: ['**/*.int.test.ts', '**/node_modules/**'],
    // Nothing in this package reaches a payment provider: any fetch fails the test.
    setupFiles: ['test/no-network.ts'],
  },
});
