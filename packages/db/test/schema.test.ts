import { readFileSync } from 'node:fs';
import { LEGAL_DOCUMENTS } from '@cq/config/legal';
import { LANGUAGES, MARKETS } from '@cq/core';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/schema';
import { MIGRATIONS_DIR, migrationFiles } from './paths';

const tables = (Object.values(schema) as unknown[])
  .filter((value): value is PgTable => value instanceof PgTable)
  .map((table) => getTableConfig(table));
const migrations = migrationFiles()
  .map((file) => readFileSync(`${MIGRATIONS_DIR}${file}`, 'utf8'))
  .join('\n');

describe('the step 03 schema (section 4.2)', () => {
  it('has the tables the step lists', () => {
    expect(tables.map((table) => table.name).sort()).toEqual([
      'audit_log',
      'brand_aliases',
      'brands',
      'consents',
      'facts',
      'invites',
      'members',
      'project_domains',
      'projects',
      'prompts',
      'rival_domains',
      'workspaces',
    ]);
  });

  it('puts workspace_id on every table but consents, which belong to a person', () => {
    for (const table of tables) {
      const key = table.name === 'workspaces' ? 'id' : table.name === 'consents' ? 'user_id' : 'workspace_id';
      expect(
        table.columns.map((column) => column.name),
        table.name,
      ).toContain(key);
    }
  });

  it('enables row-level security on every table in a migration (SP-05)', () => {
    for (const table of tables) {
      expect(migrations, table.name).toContain(`alter table public.${table.name} enable row level security;`);
    }
  });

  it('stores consent to exactly the documents the app asks people to agree to (SP-33)', () => {
    expect([...schema.consentDocument.enumValues].sort()).toEqual([...LEGAL_DOCUMENTS].sort());
  });

  it('takes markets and languages from the Phase 1 scope in @cq/core (SC-03)', () => {
    expect(schema.market.enumValues).toEqual([...MARKETS]);
    expect(schema.language.enumValues).toEqual([...LANGUAGES]);
  });

  it('keeps prompt history in the table itself (F2-20)', () => {
    const prompts = getTableConfig(schema.prompts).columns.map((column) => column.name);
    expect(prompts).toEqual(expect.arrayContaining(['version', 'supersedes_id', 'superseded_at']));
  });
});
