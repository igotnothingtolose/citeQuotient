import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['**/*.int.test.ts', '**/node_modules/**'],
    // No test may reach DataForSEO: every call goes through a fake fetch the test passes in.
    setupFiles: ['test/no-network.ts'],
  },
});
