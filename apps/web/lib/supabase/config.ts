/**
 * The Supabase project the web app talks to. Only the web app's server reads these (decision
 * S03-13): the browser never receives a Supabase URL or key, so every sign-in request passes the
 * app's own rate limits and every query runs on the server as the signed-in person (SP-05).
 */
export interface SupabaseConfig {
  readonly url: string;
  readonly anonKey: string;
}

/** The project's URL and anon key, or null when they are not set (possible only locally). */
export function readSupabaseConfig(env: NodeJS.ProcessEnv = process.env): SupabaseConfig | null {
  const url = env.SUPABASE_URL?.trim();
  const anonKey = env.SUPABASE_ANON_KEY?.trim();
  return url && anonKey ? { url, anonKey } : null;
}

export const SUPABASE_NOT_CONFIGURED =
  'SUPABASE_URL and SUPABASE_ANON_KEY are not set. Locally, start Supabase with `pnpm db:start` and copy ' +
  'the values `pnpm db:status` prints into .env.local (docs/runbooks/local-development.md).';

export function supabaseConfig(env: NodeJS.ProcessEnv = process.env): SupabaseConfig {
  const config = readSupabaseConfig(env);
  if (!config) throw new Error(SUPABASE_NOT_CONFIGURED);
  return config;
}
