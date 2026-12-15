import { defineConfig } from 'vitest/config';

// `pnpm test:integration` here runs the fixture importer against the local database (`pnpm db:start`)
// in a transaction it rolls back; it needs neither the seed nor the Supabase keys.
export default defineConfig({
  test: {
    include: ['test/import.int.test.ts'],
    testTimeout: 180_000,
  },
});
