import { defineConfig } from 'vitest/config';

// `pnpm test:integration` here runs the fixture importer, the metrics recompute, the false-alarm replay and
// the spec fixtures against the local database (`pnpm db:start`) in transactions they roll back; they need
// neither the seed nor the Supabase keys.
export default defineConfig({
  test: {
    include: [
      'test/import.int.test.ts',
      'test/metrics.int.test.ts',
      'test/replay.int.test.ts',
      'test/spec.int.test.ts',
    ],
    // For a test that hangs. The import of 360 answers takes from 90 to over 180 seconds on CI's runners,
    // beside three other packages' tests.
    testTimeout: 360_000,
  },
});
