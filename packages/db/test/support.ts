import { createHash, randomUUID } from 'node:crypto';
import type postgres from 'postgres';

export const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

export type Tx = postgres.TransactionSql;

export interface TestUser {
  readonly id: string;
  readonly email: string;
}

export const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

class Rollback extends Error {}

/** Runs `work` in a transaction that is always rolled back, so a test leaves nothing behind. */
export async function inRolledBackTransaction(
  sql: postgres.Sql,
  work: (tx: Tx) => Promise<void>,
): Promise<void> {
  await sql
    .begin(async (tx) => {
      await work(tx);
      throw new Rollback();
    })
    .catch((error: unknown) => {
      if (!(error instanceof Rollback)) throw error;
    });
}

/** Adds a person to Supabase Auth's users table (enough for foreign keys and auth.uid()). */
export async function createUser(tx: Tx, name: string): Promise<TestUser> {
  const user = { id: randomUUID(), email: `${name}.${randomUUID().slice(0, 8)}@example.com` };
  await tx`insert into auth.users (id, email, aud, role) values (${user.id}, ${user.email}, 'authenticated', 'authenticated')`;
  return user;
}

/**
 * Runs `work` exactly as the Data API runs a signed-in person's request: as the `authenticated`
 * role, with their JWT claims. Inside a savepoint, so an expected error leaves the outer
 * transaction usable; on success the role and claims are reset.
 */
export async function asUser<T>(tx: Tx, user: TestUser, work: (sql: Tx) => Promise<T>): Promise<T> {
  return (await tx.savepoint(async (sp) => {
    const claims = JSON.stringify({
      sub: user.id,
      email: user.email,
      role: 'authenticated',
      aud: 'authenticated',
    });
    await sp`select set_config('request.jwt.claims', ${claims}, true)`;
    await sp`set local role authenticated`;
    const result = await work(sp);
    await sp`reset role`;
    await sp`select set_config('request.jwt.claims', '', true)`;
    return result;
  })) as T;
}

/** The same, for a request with no session (the anonymous key). */
export async function asAnon<T>(tx: Tx, work: (sql: Tx) => Promise<T>): Promise<T> {
  return (await tx.savepoint(async (sp) => {
    await sp`select set_config('request.jwt.claims', ${JSON.stringify({ role: 'anon' })}, true)`;
    await sp`set local role anon`;
    const result = await work(sp);
    await sp`reset role`;
    return result;
  })) as T;
}

export interface Workspace {
  readonly id: string;
  readonly type: 'agency' | 'brand';
}

export async function createWorkspace(
  tx: Tx,
  owner: TestUser,
  type: 'agency' | 'brand',
  name: string,
): Promise<Workspace> {
  const [row] = await asUser(
    tx,
    owner,
    (sql) => sql<Workspace[]>`select id, type from public.create_workspace(${type}, ${name}, 'IN')`,
  );
  if (!row) throw new Error('create_workspace returned nothing');
  return row;
}

/** A project with one row in every project table, so every table has something to protect. */
export async function fillWorkspace(tx: Tx, user: TestUser, workspaceId: string, { invite = true } = {}) {
  return asUser(tx, user, async (sql) => {
    const [project] = await sql<{ id: string }[]>`
      insert into public.projects (workspace_id, brand_name, market, language)
      values (${workspaceId}, 'Corvana CRM', 'IN', 'en') returning id`;
    const projectId = project!.id;
    const [client] = await sql<{ id: string }[]>`
      insert into public.brands (workspace_id, project_id, name, role)
      values (${workspaceId}, ${projectId}, 'Corvana', 'client') returning id`;
    const [rival] = await sql<{ id: string }[]>`
      insert into public.brands (workspace_id, project_id, name, role)
      values (${workspaceId}, ${projectId}, 'PipeLoop', 'rival') returning id`;
    await sql`insert into public.brand_aliases (workspace_id, brand_id, alias, script)
      values (${workspaceId}, ${client!.id}, 'कोर्वाना', 'devanagari')`;
    await sql`insert into public.project_domains (workspace_id, project_id, domain, is_primary)
      values (${workspaceId}, ${projectId}, 'corvana.com', true)`;
    await sql`insert into public.rival_domains (workspace_id, brand_id, domain)
      values (${workspaceId}, ${rival!.id}, 'pipeloop.com')`;
    await sql`insert into public.facts (workspace_id, project_id, field, value)
      values (${workspaceId}, ${projectId}, 'price', 'Starter plan ₹799/month')`;
    const [prompt] = await sql<{ id: string }[]>`
      insert into public.prompts (workspace_id, project_id, text, intent, language, country)
      values (${workspaceId}, ${projectId}, 'best crm for small business in india', 'discovery', 'en', 'IN')
      returning id`;
    if (invite) {
      await sql`insert into public.invites (workspace_id, email, role, token_hash)
        values (${workspaceId}, ${`invitee.${randomUUID().slice(0, 8)}@example.com`}, 'member', ${sha256Hex(randomUUID())})`;
    }
    await sql`insert into public.consents (document, version) values ('terms', 'test')`;
    return { projectId, clientBrandId: client!.id, rivalBrandId: rival!.id, promptId: prompt!.id };
  });
}
