import { defineConfig } from 'vitest/config';

// Integration tests need the local Supabase database: `pnpm db:start` locally, the Supabase CLI in CI.
export default defineConfig({
  test: {
    include: ['test/**/*.int.test.ts'],
    testTimeout: 20_000,
  },
});
