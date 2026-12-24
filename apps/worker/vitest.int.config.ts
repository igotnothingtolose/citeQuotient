import { defineConfig } from 'vitest/config';

// Integration tests need Redis (`pnpm redis:start`) and, for the pipeline, the local Supabase database
// (`pnpm db:start`); CI starts both.
export default defineConfig({
  test: {
    include: ['test/**/*.int.test.ts'],
    // For a test that hangs: CI's runner takes ten to twenty times as long as a laptop.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
