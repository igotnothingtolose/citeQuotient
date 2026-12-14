import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, migrationFiles, readConfigToml } from './paths';

interface Journal {
  entries: { idx: number; tag: string }[];
}

const journal = JSON.parse(readFileSync(`${MIGRATIONS_DIR}meta/_journal.json`, 'utf8')) as Journal;

describe('supabase/migrations', () => {
  it('holds only migrations the Supabase CLI applies, plus the Drizzle history', () => {
    for (const name of readdirSync(MIGRATIONS_DIR)) {
      if (name === 'meta') continue;
      expect(name).toMatch(/^\d{14}_[a-z0-9_]+\.sql$/);
    }
    expect(migrationFiles().length).toBeGreaterThan(0);
  });

  it('was created through drizzle-kit, so Drizzle knows every migration, in order', () => {
    // `pnpm db:generate` (or `--custom` for hand-written SQL) keeps the two lists in step.
    expect(journal.entries.map((entry) => `${entry.tag}.sql`)).toEqual(migrationFiles());
    expect(journal.entries.map((entry) => entry.idx)).toEqual(journal.entries.map((_, index) => index));
    for (const entry of journal.entries) {
      const timestamp = entry.tag.split('_')[0] ?? '';
      expect(existsSync(`${MIGRATIONS_DIR}meta/${timestamp}_snapshot.json`)).toBe(true);
    }
  });
});

describe('supabase/config.toml', () => {
  const config = readConfigToml();
  const port = (section: string) =>
    new RegExp(`^\\[${section}\\][^[]*?^port = (\\d+)`, 'm').exec(config)?.[1];

  it('serves the local database and API where .env.example points', () => {
    const example = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
    expect(example).toContain(`DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:${port('db')}/postgres`);
    expect(example).toContain(`SUPABASE_URL=http://127.0.0.1:${port('api')}`);
  });

  it('leaves seeding to pnpm seed, which creates the demo accounts through Auth (S03-09)', () => {
    expect(config).toMatch(/^\[db\.seed\][^[]*?^enabled = false/m);
  });
});
