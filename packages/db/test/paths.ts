import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SUPABASE_DIR = fileURLToPath(new URL('../supabase/', import.meta.url));
export const MIGRATIONS_DIR = fileURLToPath(new URL('../supabase/migrations/', import.meta.url));

export const readConfigToml = (): string => readFileSync(`${SUPABASE_DIR}config.toml`, 'utf8');

/** Migration files in apply order, as the Supabase CLI sees them: `<timestamp>_<name>.sql`. */
export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort();
}
