import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['**/*.int.test.ts', '**/node_modules/**'],
    // Nothing in this package reads the network: any fetch fails the test.
    setupFiles: ['test/no-network.ts'],
    // The rules read months of rows from the real metric layer, and a CI runner shares its cores.
    testTimeout: 60_000,
  },
});
