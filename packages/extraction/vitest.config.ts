import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['**/*.int.test.ts', '**/node_modules/**'],
    // No test may reach an LLM provider or any other host: every call goes through a fake.
    setupFiles: ['test/no-network.ts'],
  },
});
