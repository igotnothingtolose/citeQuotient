import { defineConfig } from 'vitest/config';

// The sign-in flows against the local Supabase, Auth and its mailbox included: `pnpm db:start`
// locally, the Supabase CLI in CI.
export default defineConfig({
  test: {
    include: ['test/**/*.int.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
  },
});
