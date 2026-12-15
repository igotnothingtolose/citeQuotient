import { defineConfig } from 'vitest/config';

// Integration tests need Redis (`pnpm redis:start`) and, for the pipeline, the local Supabase database
// (`pnpm db:start`); CI starts both.
export default defineConfig({
  test: {
    include: ['test/**/*.int.test.ts'],
    testTimeout: 20_000,
  },
});
