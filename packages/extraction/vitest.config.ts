import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['**/*.int.test.ts', '**/node_modules/**'],
    // No test may reach an LLM provider or any other host: every call goes through a fake.
    setupFiles: ['test/no-network.ts'],
    // Some tests read all 360 stored answers: under half a second here, but over Vitest's 5-second
    // default on a busy CI runner. Nothing here waits on a network, so a long limit only catches hangs.
    testTimeout: 60_000,
  },
});
