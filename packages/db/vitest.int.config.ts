import { defineConfig } from 'vitest/config';

// Integration tests need the local Supabase database: `pnpm db:start` locally, the Supabase CLI in CI.
export default defineConfig({
  test: {
    include: ['test/**/*.int.test.ts'],
    // For a test that hangs. CI's runner has five suites on one database and takes ten to twenty times as
    // long as a laptop, so a test that is only slow must not meet it.
    testTimeout: 180_000,
    hookTimeout: 60_000,
  },
});
