import { defineConfig } from 'vitest/config';

// Integration tests need Redis (`pnpm redis:start`) and, for the pipeline, the local Supabase database
// (`pnpm db:start`); CI starts both.
export default defineConfig({
  test: {
    include: ['test/**/*.int.test.ts'],
    // For a test that hangs: CI's runner takes ten to twenty times as long as a laptop, and a slow one
    // twice that again, with four packages' tests on one database. The slowest here has taken 120 s there.
    testTimeout: 360_000,
    hookTimeout: 60_000,
  },
});
