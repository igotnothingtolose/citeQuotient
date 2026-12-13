import type { ISql } from 'postgres';

/** A relation that callers of the Supabase Data API could read without row-level security. */
export interface RlsGap {
  readonly schema: string;
  readonly name: string;
  readonly kind: 'table' | 'view' | 'materialized view' | 'foreign table';
  readonly problem: string;
}

/**
 * Finds every relation in `schemas` that bypasses row-level security (SP-32; review checklist
 * section 4): a table without RLS enabled, a view that runs with its owner's rights instead of
 * the caller's, and a materialized view or foreign table, which cannot have RLS at all. The Data
 * API serves these schemas to signed-in users and to the anonymous key alike, so any of them
 * would expose other workspaces' rows. Objects owned by an extension are left to the extension.
 */
export async function findRlsGaps(sql: ISql, schemas: readonly string[]): Promise<RlsGap[]> {
  const rows = await sql<RlsGap[]>`
    select
      n.nspname::text as schema,
      c.relname::text as name,
      case c.relkind
        when 'r' then 'table'
        when 'p' then 'table'
        when 'v' then 'view'
        when 'm' then 'materialized view'
        else 'foreign table'
      end as kind,
      case
        when c.relkind in ('r', 'p') then 'row-level security is not enabled'
        when c.relkind = 'v' then 'the view runs with its owner''s rights: create it with (security_invoker = true)'
        else 'it cannot have row-level security: keep it out of the API schemas'
      end as problem
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname::text = any(${sql.array([...schemas])}::text[])
      and (
        (c.relkind in ('r', 'p') and not c.relrowsecurity)
        or (
          c.relkind = 'v'
          and not exists (
            select 1
            from unnest(coalesce(c.reloptions, '{}'::text[])) as option
            where option ~* '^security_invoker=(true|on|yes|1)$'
          )
        )
        or c.relkind in ('m', 'f')
      )
      and not exists (
        select 1
        from pg_depend d
        where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e'
      )
    order by 1, 2`;
  return [...rows];
}

/**
 * The schemas the Data API serves, read from the `schemas` list in the `[api]` section of
 * supabase/config.toml, so the RLS check follows the configuration instead of a copy of it.
 */
export function exposedSchemas(configToml: string): string[] {
  let inApi = false;
  for (const raw of configToml.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      inApi = line === '[api]';
      continue;
    }
    if (!inApi) continue;
    const list = /^schemas\s*=\s*\[(.*)\]$/.exec(line)?.[1];
    if (list !== undefined) {
      return [...list.matchAll(/"([^"]+)"/g)].flatMap((match) => (match[1] ? [match[1]] : []));
    }
  }
  throw new Error('supabase/config.toml has no schemas list in its [api] section');
}
