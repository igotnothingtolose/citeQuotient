import type postgres from 'postgres';

/*
 * The RLS suite's map of the workspace boundary: for every table step 03 creates, what ties a
 * row to its workspace and how someone from another workspace would try to write to it, with
 * what the database must do. Also the SQL helpers that act as a signed-in person.
 */

export type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;
export type Row = Record<string, unknown>;

/** filtered: the policy hides the row, so nothing changes; denied: the role holds no such right. */
export type Outcome = 'filtered' | 'denied';

/** A seeded workspace, and the rows an attack on it points at. */
export interface Target {
  readonly name: string;
  readonly workspaceId: string;
  readonly ownerId: string;
  readonly projectId: string;
  /** A rival brand that has a domain. */
  readonly brandId: string;
  /** A current prompt. */
  readonly promptId: string;
  /** The key of one of the workspace's rows in each table. */
  readonly rows: Readonly<Record<TableName, Row>>;
}

export interface TableSpec {
  /** What ties a row to its workspace: its own id, workspace_id, or for consents the person. */
  readonly scope: 'id' | 'workspace_id' | 'user_id';
  readonly key: readonly string[];
  /** A new row pointed at workspace B. */
  readonly insert: (b: Target, attacker: Target) => Row;
  /** A new row in the attacker's own workspace that points at one of B's rows. */
  readonly crossInsert?: (b: Target, attacker: Target) => Row;
  readonly update: { readonly set: Row; readonly outcome: Outcome };
  readonly remove: Outcome;
}

const HASH = 'f'.repeat(64);
const INTRUDER_PROMPT = { text: 'Intruder', intent: 'discovery', language: 'en', country: 'IN' } as const;

export const TABLES = {
  workspaces: {
    scope: 'id',
    key: ['id'],
    insert: (b) => ({ id: b.workspaceId, type: 'agency', name: 'Intruder', billing_country: 'IN' }),
    update: { set: { name: 'Taken' }, outcome: 'denied' },
    remove: 'denied',
  },
  members: {
    scope: 'workspace_id',
    key: ['workspace_id', 'user_id'],
    insert: (b, attacker) => ({ workspace_id: b.workspaceId, user_id: attacker.ownerId, role: 'owner' }),
    update: { set: { role: 'admin' }, outcome: 'filtered' },
    remove: 'filtered',
  },
  invites: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      email: 'intruder@example.com',
      role: 'admin',
      token_hash: HASH,
    }),
    update: { set: { token_hash: HASH }, outcome: 'filtered' },
    remove: 'filtered',
  },
  projects: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, brand_name: 'Intruder', market: 'IN', language: 'en' }),
    update: { set: { brand_name: 'Taken' }, outcome: 'filtered' },
    remove: 'denied',
  },
  project_domains: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, project_id: b.projectId, domain: 'intruder.example' }),
    crossInsert: (b, a) => ({
      workspace_id: a.workspaceId,
      project_id: b.projectId,
      domain: 'intruder.example',
    }),
    update: { set: { domain: 'taken.example' }, outcome: 'filtered' },
    remove: 'filtered',
  },
  brands: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      name: 'Intruder',
      role: 'rival',
    }),
    crossInsert: (b, a) => ({
      workspace_id: a.workspaceId,
      project_id: b.projectId,
      name: 'Intruder',
      role: 'rival',
    }),
    update: { set: { name: 'Taken' }, outcome: 'filtered' },
    remove: 'filtered',
  },
  brand_aliases: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, brand_id: b.brandId, alias: 'Intruder', script: 'latin' }),
    crossInsert: (b, a) => ({
      workspace_id: a.workspaceId,
      brand_id: b.brandId,
      alias: 'Intruder',
      script: 'latin',
    }),
    update: { set: { alias: 'Taken' }, outcome: 'filtered' },
    remove: 'filtered',
  },
  rival_domains: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, brand_id: b.brandId, domain: 'intruder.example' }),
    crossInsert: (b, a) => ({ workspace_id: a.workspaceId, brand_id: b.brandId, domain: 'intruder.example' }),
    update: { set: { domain: 'taken.example' }, outcome: 'filtered' },
    remove: 'filtered',
  },
  facts: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({
      workspace_id: b.workspaceId,
      project_id: b.projectId,
      field: 'other',
      value: 'Intruder',
    }),
    crossInsert: (b, a) => ({
      workspace_id: a.workspaceId,
      project_id: b.projectId,
      field: 'other',
      value: 'Intruder',
    }),
    update: { set: { value: 'Taken' }, outcome: 'filtered' },
    remove: 'filtered',
  },
  prompts: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, project_id: b.projectId, ...INTRUDER_PROMPT }),
    crossInsert: (b, a) => ({ workspace_id: a.workspaceId, project_id: b.projectId, ...INTRUDER_PROMPT }),
    update: { set: { status: 'paused' }, outcome: 'filtered' },
    remove: 'denied',
  },
  audit_log: {
    scope: 'workspace_id',
    key: ['id'],
    insert: (b) => ({ workspace_id: b.workspaceId, action: 'workspace.created', entity: 'workspace' }),
    update: { set: { action: 'taken' }, outcome: 'denied' },
    remove: 'denied',
  },
  consents: {
    scope: 'user_id',
    key: ['id'],
    insert: (b) => ({ user_id: b.ownerId, document: 'terms', version: 'intruder' }),
    update: { set: { version: 'taken' }, outcome: 'denied' },
    remove: 'denied',
  },
} satisfies Record<string, TableSpec>;

export type TableName = keyof typeof TABLES;
export const TABLE_NAMES = Object.keys(TABLES) as TableName[];
export const spec = (table: TableName): TableSpec => TABLES[table];

/** The value of the table's scope column that marks a row as the target's. */
export const scopeValue = (table: TableName, target: Target): string =>
  spec(table).scope === 'user_id' ? target.ownerId : target.workspaceId;

// Acting as a signed-in person in SQL -------------------------------------------------------------

class Rollback extends Error {}

/**
 * Runs `work` the way the Data API runs a request: as the `authenticated` role with the token's
 * claims in request.jwt.claims. Always in a transaction that is rolled back.
 */
export async function asClaims<T>(sql: Sql, claims: Row, work: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  await sql
    .begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
      await tx`set local role authenticated`;
      result = await work(tx);
      throw new Rollback();
    })
    .catch((failure: unknown) => {
      if (!(failure instanceof Rollback)) throw failure;
    });
  return result as T;
}

export type Attempt = { readonly rows: number } | { readonly code: string };

/** One statement inside a savepoint: how many rows it touched, or the error code it raised. */
export async function attempt(
  tx: Tx,
  statement: (sp: Tx) => Promise<postgres.RowList<Row[]>>,
): Promise<Attempt> {
  try {
    const result = await tx.savepoint((sp) => statement(sp));
    return { rows: result.count };
  } catch (failure) {
    return { code: String((failure as { code?: unknown }).code) };
  }
}

export const expectedAttempt = (outcome: Outcome): Attempt =>
  outcome === 'filtered' ? { rows: 0 } : { code: '42501' };

const table$ = (tx: Tx, table: TableName) => tx(`public.${table}`);

const whereKey = (tx: Tx, table: TableName, row: Row) => {
  const [first, second] = spec(table).key as [string, string?];
  return second === undefined
    ? tx`${tx(first)} = ${row[first] as string}`
    : tx`${tx(first)} = ${row[first] as string} and ${tx(second)} = ${row[second] as string}`;
};

/** Everything a person from `attacker` tries on one table of `b`, directly in SQL. */
export async function attackInSql(tx: Tx, table: TableName, b: Target, attacker: Target) {
  const { insert, crossInsert, update, scope } = spec(table);
  const visible = await tx`select * from ${table$(tx, table)} where ${tx(scope)} = ${scopeValue(table, b)}`;
  return {
    rows: visible.length,
    insert: await attempt(tx, (sp) => sp`insert into ${table$(sp, table)} ${sp(insert(b, attacker))}`),
    cross: crossInsert
      ? await attempt(tx, (sp) => sp`insert into ${table$(sp, table)} ${sp(crossInsert(b, attacker))}`)
      : undefined,
    update: await attempt(
      tx,
      (sp) =>
        sp`update ${table$(sp, table)} set ${sp(update.set)} where ${whereKey(sp, table, b.rows[table])}`,
    ),
    remove: await attempt(
      tx,
      (sp) => sp`delete from ${table$(sp, table)} where ${whereKey(sp, table, b.rows[table])}`,
    ),
  };
}

/** What `attackInSql` must find: nothing visible, every write refused. */
export function refusedInSql(table: TableName) {
  return {
    rows: 0,
    insert: { code: '42501' },
    cross: spec(table).crossInsert ? { code: '23503' } : undefined,
    update: expectedAttempt(spec(table).update.outcome),
    remove: expectedAttempt(spec(table).remove),
  };
}

// The seeded workspaces ---------------------------------------------------------------------------

export async function loadTarget(sql: Sql, name: string, ownerEmail: string): Promise<Target> {
  const [workspace] = await sql<{ id: string; owner_id: string }[]>`
    select w.id, m.user_id as owner_id
    from public.workspaces w
    join public.members m on m.workspace_id = w.id and m.role = 'owner'
    join auth.users u on u.id = m.user_id
    where w.name = ${name} and lower(u.email) = ${ownerEmail}`;
  if (!workspace) throw new Error(`No "${name}" workspace owned by ${ownerEmail}: run \`pnpm seed\` first.`);
  const target = { name, workspaceId: workspace.id, ownerId: workspace.owner_id };
  const [project] = await sql<{ id: string }[]>`
    select id from public.projects where workspace_id = ${target.workspaceId} order by created_at, id limit 1`;
  const [rival] = await sql<{ brand_id: string }[]>`
    select brand_id from public.rival_domains where workspace_id = ${target.workspaceId} limit 1`;
  const [prompt] = await sql<{ id: string }[]>`
    select id from public.prompts
    where workspace_id = ${target.workspaceId} and superseded_at is null order by created_at, id limit 1`;
  if (!project || !rival || !prompt) throw new Error(`"${name}" is missing seeded data: run \`pnpm seed\`.`);
  const rows = {} as Record<TableName, Row>;
  for (const table of TABLE_NAMES) {
    const value = spec(table).scope === 'user_id' ? target.ownerId : target.workspaceId;
    const [row] = await sql<Row[]>`
      select ${sql(spec(table).key as string[])} from ${sql(`public.${table}`)}
      where ${sql(spec(table).scope)} = ${value} limit 1`;
    if (!row)
      throw new Error(`"${name}" has no ${table} row, so the suite would prove nothing: run \`pnpm seed\`.`);
    rows[table] = row;
  }
  return { ...target, projectId: project.id, brandId: rival.brand_id, promptId: prompt.id, rows };
}

/** A digest of every row the target workspace (or its Owner, for consents) has in each table. */
export async function fingerprints(sql: Sql, target: Target): Promise<Record<TableName, string>> {
  const result = {} as Record<TableName, string>;
  for (const table of TABLE_NAMES) {
    const [row] = await sql<{ rows: number; digest: string }[]>`
      select count(*)::int as rows, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest
      from ${sql(`public.${table}`)} t
      where t.${sql(spec(table).scope)} = ${scopeValue(table, target)}`;
    result[table] = `${row!.rows} rows, ${row!.digest}`;
  }
  return result;
}
