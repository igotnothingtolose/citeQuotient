import { defineConfig } from 'vitest/config';

// `pnpm test:integration` here runs the fixture importer and the metrics recompute against the local
// database (`pnpm db:start`) in transactions they roll back; they need neither the seed nor the
// Supabase keys.
export default defineConfig({
  test: {
    include: ['test/import.int.test.ts', 'test/metrics.int.test.ts'],
    testTimeout: 180_000,
  },
});
