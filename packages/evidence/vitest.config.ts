import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
    exclude: ['**/*.int.test.ts', '**/node_modules/**'],
    // Rendering an answer makes no network call: any fetch fails the test.
    setupFiles: ['test/no-network.ts'],
    // Some tests render all 360 stored answers: well under a second here, but a busy CI runner is
    // slower than Vitest's 5-second default. Nothing here waits on a network.
    testTimeout: 60_000,
    // The stored cards' setup extracts all 360 answers once: 8.7 s on CI, near the 10-second default.
    hookTimeout: 60_000,
  },
});
