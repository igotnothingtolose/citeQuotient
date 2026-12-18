import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
    exclude: ['**/*.int.test.ts', '**/node_modules/**'],
    // Nothing in this package reads the network: any fetch fails the test.
    setupFiles: ['test/no-network.ts'],
  },
});
