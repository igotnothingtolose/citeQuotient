import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Blocks the network in every test: the step 02 tools must never reach DataForSEO from a test.
    setupFiles: ['test/no-network.ts'],
  },
});
