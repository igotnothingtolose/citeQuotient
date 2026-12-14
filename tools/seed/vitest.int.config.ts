import { defineConfig } from 'vitest/config';

// `pnpm test:rls`: needs the local Supabase (`pnpm db:start`), its keys in .env.local, and `pnpm seed`.
export default defineConfig({
  test: {
    include: ['test/**/*.int.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
