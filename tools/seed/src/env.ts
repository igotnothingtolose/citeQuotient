import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '@cq/fixture-tools';

/**
 * The seed writes demo accounts with a known password, so it only ever writes to a local
 * Supabase (decision S03-09): both URLs must point at this machine, and APP_ENV must not be
 * staging or production. Messages name variables, never their values.
 */

/** Password of every seeded account. Local only: the guard below keeps it off real projects. */
export const DEMO_PASSWORD = 'northlight-demo';

export const LOCAL_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
export const LOCAL_SUPABASE_URL = 'http://127.0.0.1:54321';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function isLocalUrl(value: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(value).hostname);
  } catch {
    return false;
  }
}

export interface LocalSupabase {
  readonly databaseUrl: string;
  readonly supabaseUrl: string;
  readonly password: string;
}

/** Locally every tool reads the one .env.local at the repository root; real variables win. */
export function loadLocalEnvFile(root = REPO_ROOT): void {
  const file = join(root, '.env.local');
  if (existsSync(file)) process.loadEnvFile(file);
}

export function localSupabase(env: NodeJS.ProcessEnv = process.env): LocalSupabase {
  const appEnv = env.APP_ENV ?? 'development';
  if (appEnv === 'staging' || appEnv === 'production') {
    throw new Error(`APP_ENV is ${appEnv}: the seed and the RLS suite run only against a local Supabase.`);
  }
  const databaseUrl = env.DATABASE_URL?.trim() || LOCAL_DATABASE_URL;
  const supabaseUrl = env.SUPABASE_URL?.trim() || LOCAL_SUPABASE_URL;
  for (const [name, value] of [
    ['DATABASE_URL', databaseUrl],
    ['SUPABASE_URL', supabaseUrl],
  ] as const) {
    if (!isLocalUrl(value)) {
      throw new Error(
        `${name} does not point at this machine. The seed creates demo accounts with a known password, ` +
          'so it only writes to the local Supabase (`pnpm db:start`).',
      );
    }
  }
  const password = env.SEED_PASSWORD?.trim() || DEMO_PASSWORD;
  if (password.length < 8) throw new Error('SEED_PASSWORD must be at least 8 characters.');
  return { databaseUrl, supabaseUrl, password };
}

/** A key from the environment, or a message that says where `pnpm db:status` shows it. */
export function requireKey(
  env: NodeJS.ProcessEnv,
  name: 'SUPABASE_SERVICE_ROLE_KEY' | 'SUPABASE_ANON_KEY',
): string {
  const value = env[name]?.trim();
  if (!value) {
    const shown = name === 'SUPABASE_SERVICE_ROLE_KEY' ? 'SERVICE_ROLE_KEY' : 'ANON_KEY';
    throw new Error(`Set ${name} in .env.local: \`pnpm db:status\` prints the local value as ${shown}.`);
  }
  return value;
}
