import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['**/*.int.test.ts', '**/node_modules/**'],
    // Every test answers for Razorpay itself: a real call fails it.
    setupFiles: ['test/no-network.ts'],
  },
});
