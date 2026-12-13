import { defineConfig } from 'drizzle-kit';

// Drizzle turns changes to src/schema.ts into SQL migrations in supabase/migrations, named the way
// the Supabase CLI expects (prefix "supabase": <timestamp>_<name>.sql). The Supabase CLI applies
// them: locally with `pnpm db:reset`, on staging with the "Database migrations" workflow.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './supabase/migrations',
  migrations: { prefix: 'supabase' },
  // Supabase creates its own roles (anon, authenticated, service_role); Drizzle must never manage them.
  entities: { roles: { provider: 'supabase' } },
  strict: true,
  verbose: true,
});
