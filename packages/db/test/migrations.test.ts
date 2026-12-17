import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, SUPABASE_DIR, migrationFiles, readConfigToml } from './paths';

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

  it('keeps every port below 32768, where Linux never takes one for an outgoing connection (S01-26)', () => {
    // Linux hands out 32768 to 60999 for outgoing connections: on GitHub's runners such a
    // connection held 54324 (#17) and 54322 (#32) when `supabase start` came to bind them.
    const settings = [...config.matchAll(/^\w*port = (\d+)$/gm)];
    expect(settings.length).toBeGreaterThan(0);
    for (const [setting, value] of settings) expect(Number(value), setting).toBeLessThan(32768);
  });

  it('serves the local database, API and mailbox where .env.example and CI point', () => {
    const example = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
    const ci = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${port('db')}/postgres`;
    expect(example).toContain(`DATABASE_URL=${databaseUrl}`);
    expect(example).toContain(`SUPABASE_URL=http://127.0.0.1:${port('api')}`);
    expect(example).toContain(`(Mailpit, http://127.0.0.1:${port('local_smtp')})`);
    expect(ci).toContain(`DATABASE_URL: ${databaseUrl}`);
  });

  it('leaves seeding to pnpm seed, which creates the demo accounts through Auth (S03-09)', () => {
    expect(config).toMatch(/^\[db\.seed\][^[]*?^enabled = false/m);
  });

  it('confirms email first, with 8-character passwords and 15-minute links (S03-16)', () => {
    expect(config).toMatch(/^site_url = "http:\/\/localhost:3000"$/m);
    expect(config).toMatch(/^minimum_password_length = 8$/m);
    expect(config).toMatch(/^\[auth\.email\][^[]*?^enable_confirmations = true/m);
    expect(config).toMatch(/^\[auth\.email\][^[]*?^otp_expiry = 900$/m);
  });

  it('sends our email templates, which link to /auth/confirm with a token hash (S03-16)', () => {
    const templates = { confirmation: 'email', magic_link: 'email', recovery: 'recovery' } as const;
    for (const [template, type] of Object.entries(templates)) {
      const path = new RegExp(
        `^\\[auth\\.email\\.template\\.${template}\\][^[]*?^content_path = "\\./supabase/(templates/[a-z_]+\\.html)"`,
        'm',
      ).exec(config)?.[1];
      expect(path, template).toBe(`templates/${template}.html`);
      const html = readFileSync(`${SUPABASE_DIR}${path}`, 'utf8');
      expect(html).toContain(`{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=${type}`);
      expect(html).not.toContain('{{ .ConfirmationURL }}');
    }
  });
});
