import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // No test may reach a model provider: every model in these tests is a fake (S05-04).
    setupFiles: ['test/no-network.ts'],
    // The tests and their set-up hooks run fake models over all 360 stored answers: seconds here, many
    // more on a busy CI runner. Nothing here waits on a network, so a long limit only catches hangs.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
