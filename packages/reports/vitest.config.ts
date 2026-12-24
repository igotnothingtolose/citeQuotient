import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
    exclude: ['**/*.int.test.ts', '**/node_modules/**'],
    // Nothing in this package reads the network: any fetch fails the test.
    setupFiles: ['test/no-network.ts'],
    // Many tests compute months of weekly metrics, resampled intervals included: under a second here,
    // but over Vitest's 5-second default on a busy CI runner. Nothing here waits, so a long limit only
    // catches hangs.
    testTimeout: 60_000,
  },
});
