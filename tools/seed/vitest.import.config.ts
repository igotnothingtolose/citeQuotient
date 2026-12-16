import { defineConfig } from 'vitest/config';

// `pnpm test:integration` here runs the fixture importer, the metrics recompute and step 08's spec
// fixtures against the local database (`pnpm db:start`) in transactions they roll back; they need
// neither the seed nor the Supabase keys.
export default defineConfig({
  test: {
    include: ['test/import.int.test.ts', 'test/metrics.int.test.ts', 'test/spec.int.test.ts'],
    testTimeout: 180_000,
  },
});
