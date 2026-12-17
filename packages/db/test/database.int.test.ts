import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { exposedSchemas, findRlsGaps, type RlsGap } from '../src';
import { migrationFiles, readConfigToml } from './paths';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:24322/postgres';
const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });

afterAll(() => sql.end());

class Rollback extends Error {}

/** Runs `work` in a transaction that is always rolled back, so probes leave nothing behind. */
async function inRolledBackTransaction(
  work: (tx: postgres.TransactionSql) => Promise<RlsGap[]>,
): Promise<RlsGap[]> {
  let result: RlsGap[] = [];
  await sql
    .begin(async (tx) => {
      result = await work(tx);
      throw new Rollback();
    })
    .catch((error: unknown) => {
      if (!(error instanceof Rollback)) throw error;
    });
  return result;
}

describe('local database (needs `pnpm db:start`)', () => {
  it('has applied every migration in supabase/migrations, in order', async () => {
    const rows = await sql<{ version: string }[]>`
      select version from supabase_migrations.schema_migrations order by version`;
    expect(rows.map((row) => row.version)).toEqual(migrationFiles().map((file) => file.split('_')[0]));
  });

  it('leaves nothing in the API schemas without row-level security', async () => {
    expect(await findRlsGaps(sql, exposedSchemas(readConfigToml()))).toEqual([]);
  });

  it('catches every way a relation can bypass row-level security', async () => {
    const gaps = await inRolledBackTransaction(async (tx) => {
      await tx`create table public.rls_probe_open (id int)`;
      await tx`create table public.rls_probe_safe (id int)`;
      await tx`alter table public.rls_probe_safe enable row level security`;
      await tx`create view public.rls_probe_owner_view as select 1 as one`;
      await tx`create view public.rls_probe_invoker_view with (security_invoker = true) as select 1 as one`;
      await tx`create materialized view public.rls_probe_matview as select 1 as one`;
      await tx`create schema rls_probe_private`;
      await tx`create table rls_probe_private.not_exposed (id int)`;
      return findRlsGaps(tx, ['public']);
    });
    expect(gaps.map((gap) => `${gap.kind} ${gap.schema}.${gap.name}`)).toEqual([
      'materialized view public.rls_probe_matview',
      'table public.rls_probe_open',
      'view public.rls_probe_owner_view',
    ]);
  });
});
