import { defineConfig } from 'vitest/config';

// Prints the real report page: needs the built web app (`pnpm --filter @cq/web build`) and a browser,
// Playwright's own Chromium as in CI or the Chrome that is installed.
export default defineConfig({
  test: {
    include: ['test/**/*.print.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
