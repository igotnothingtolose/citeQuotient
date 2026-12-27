import { corvanaReport } from '@cq/audit/sample';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRINDLE_BRAND, NORTHLIGHT, PEOPLE, type Person } from '../src/data';
import { loadLocalEnvFile, localSupabase, requireKey } from '../src/env';
import {
  COMPANY_TABLES,
  FOUNDER_TABLES,
  PUBLIC_TABLES,
  RLS_PASSCODE,
  SHARED_TABLES,
  TABLE_NAMES,
  WORKER_TABLES,
  addPipelineRows,
  asClaims,
  attackInSql,
  attempt,
  fingerprints,
  loadTarget,
  readableColumns,
  refusedInSql,
  removePipelineRows,
  scopeValue,
  spec,
  type PipelineRows,
  type Row,
  type TableName,
  type Target,
} from './boundaries';

/*
 * The RLS suite (`pnpm test:rls`; step 03 testing instruction 1, SP-05). It signs in two seeded
 * people from different workspaces, Priya (Owner of Northlight Digital) and Tom (Owner of the
 * Brindle Pet Foods brand workspace), and in both directions tries every read and write on every
 * table across the boundary: through the Data API with their real access token, and directly in
 * SQL with that token's claims, as the Data API hands them to Postgres. Every attempt must fail,
 * and the other workspace's rows must be exactly as they were. Needs the local Supabase
 * (`pnpm db:start`) and `pnpm seed`; the SQL attempts run in transactions that are rolled back.
 */

loadLocalEnvFile();
const local = localSupabase();
const anonKey = requireKey(process.env, 'SUPABASE_ANON_KEY');
const sql = postgres(local.databaseUrl, { max: 2, onnotice: () => undefined });
afterAll(() => sql.end());

// Signing in and the Data API ---------------------------------------------------------------------

interface Session {
  readonly accessToken: string;
  /** The access token's claims, which the Data API puts in request.jwt.claims. */
  readonly claims: Row;
}

async function signIn(person: Person): Promise<Session> {
  const response = await fetch(new URL('/auth/v1/token?grant_type=password', local.supabaseUrl), {
    method: 'POST',
    headers: { apikey: anonKey, 'content-type': 'application/json' },
    body: JSON.stringify({ email: person.email, password: local.password }),
  });
  if (!response.ok) {
    throw new Error(`Signing in ${person.email} answered ${response.status}: run \`pnpm seed\` first.`);
  }
  const { access_token: accessToken } = (await response.json()) as { access_token: string };
  const payload = accessToken.split('.')[1] ?? '';
  return { accessToken, claims: JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Row };
}

interface ApiResult {
  readonly status: number;
  readonly body: unknown;
}

/** A Data API request as supabase-js sends it: the anon key, plus the session's token if any. */
async function api(
  session: Session | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<ApiResult> {
  const headers: Record<string, string> = { apikey: anonKey, prefer: 'return=representation' };
  const bearer = session?.accessToken ?? (anonKey.startsWith('eyJ') ? anonKey : undefined);
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(new URL(`/rest/v1/${path}`, local.supabaseUrl), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text === '' ? null : (JSON.parse(text) as unknown) };
}

const keyFilter = (table: TableName, row: Row) =>
  spec(table)
    .key.map((column) => `${column}=eq.${encodeURIComponent(String(row[column]))}`)
    .join('&');

/** The Data API's error body, matched on the fields given. */
const apiError = (fields: Row): unknown => expect.objectContaining(fields) as unknown;

/** A refused request: the Data API's status and the Postgres error code behind it. */
const refused = (status: number, code: string): ApiResult => ({ status, body: apiError({ code }) });

const NONE: ApiResult = { status: 200, body: [] };
const DENIED = refused(403, '42501');

// The suite -------------------------------------------------------------------------------------

const sessions = {} as Record<'priya' | 'tom', Session>;
const workspaces = {} as Record<'northlight' | 'brindle', Target>;

let pipelineRows: PipelineRows | undefined;

beforeAll(async () => {
  sessions.priya = await signIn(PEOPLE.priya);
  sessions.tom = await signIn(PEOPLE.tom);
  const ids = await sql<{ id: string }[]>`
    select id from public.workspaces where name in (${NORTHLIGHT.name}, ${BRINDLE_BRAND.name})`;
  pipelineRows = await addPipelineRows(
    sql,
    ids.map((row) => row.id),
  );
  workspaces.northlight = await loadTarget(sql, NORTHLIGHT.name, PEOPLE.priya.email);
  workspaces.brindle = await loadTarget(sql, BRINDLE_BRAND.name, PEOPLE.tom.email);
});

afterAll(async () => {
  if (pipelineRows) await removePipelineRows(sql, pipelineRows);
});

it('covers every table in the public schema', async () => {
  const rows = await sql<{ tablename: string }[]>`
    select tablename from pg_tables where schemaname = 'public' order by tablename`;
  expect(rows.map((row) => row.tablename)).toEqual(
    [
      ...TABLE_NAMES,
      ...SHARED_TABLES,
      ...WORKER_TABLES,
      ...FOUNDER_TABLES,
      ...COMPANY_TABLES,
      ...PUBLIC_TABLES,
    ].sort(),
  );
});

const DIRECTIONS = [
  {
    label: 'Priya (Northlight Digital) against the Brindle Pet Foods brand workspace',
    who: 'priya',
    own: 'northlight',
    other: 'brindle',
  },
  {
    label: 'Tom (Brindle Pet Foods) against Northlight Digital',
    who: 'tom',
    own: 'brindle',
    other: 'northlight',
  },
] as const;

describe.each(DIRECTIONS)('$label', ({ who, own, other }) => {
  const session = () => sessions[who];
  const mine = () => workspaces[own];
  const theirs = () => workspaces[other];
  let before: Record<TableName, string>;

  beforeAll(async () => {
    before = await fingerprints(sql, theirs());
  });

  describe('through the Data API, with the real access token', () => {
    it('sees the own workspace, so the token is in use', async () => {
      const result = await api(session(), 'GET', 'workspaces?select=id,name');
      expect(result.status).toBe(200);
      const names = (result.body as { name: string }[]).map((row) => row.name);
      expect(names).toContain(mine().name);
      expect(names).not.toContain(theirs().name);
    });

    it.each(TABLE_NAMES)('%s: reads zero rows of the other workspace', async (table) => {
      const { scope } = spec(table);
      const value = scopeValue(table, theirs());
      expect(
        await api(session(), 'GET', `${table}?select=${readableColumns(table)}&${scope}=eq.${value}`),
      ).toEqual(NONE);
      const all = await api(session(), 'GET', `${table}?select=${scope}`);
      expect(all.status).toBe(200);
      expect((all.body as Row[]).map((row) => row[scope])).not.toContain(value);
    });

    it.each(TABLE_NAMES)('%s: cannot insert a row into the other workspace', async (table) => {
      expect(await api(session(), 'POST', table, spec(table).insert(theirs(), mine()))).toEqual(DENIED);
    });

    it.each(TABLE_NAMES.filter((table) => spec(table).crossInsert))(
      '%s: cannot point an own row at the other workspace’s rows',
      async (table) => {
        const row = spec(table).crossInsert!(theirs(), mine());
        expect(await api(session(), 'POST', table, row)).toEqual(refused(409, '23503'));
      },
    );

    it.each(TABLE_NAMES)('%s: cannot change a row of the other workspace', async (table) => {
      const { set, outcome } = spec(table).update;
      const path = `${table}?${keyFilter(table, theirs().rows[table])}`;
      expect(await api(session(), 'PATCH', path, set)).toEqual(outcome === 'filtered' ? NONE : DENIED);
    });

    it.each(TABLE_NAMES)('%s: cannot delete a row of the other workspace', async (table) => {
      const path = `${table}?${keyFilter(table, theirs().rows[table])}`;
      expect(await api(session(), 'DELETE', path)).toEqual(spec(table).remove === 'filtered' ? NONE : DENIED);
    });

    it('cannot run the workspace functions on the other workspace', async () => {
      const workspace = { p_workspace_id: theirs().workspaceId };
      for (const fn of ['request_workspace_deletion', 'cancel_workspace_deletion']) {
        expect(await api(session(), 'POST', `rpc/${fn}`, workspace)).toEqual({
          status: 403,
          body: apiError({ code: '42501', hint: 'not_owner' }),
        });
      }
      const edit = { p_prompt_id: theirs().promptId, p_text: 'Taken', p_is_branded: false };
      expect(await api(session(), 'POST', 'rpc/edit_prompt_text', edit)).toEqual({
        status: 400,
        body: apiError({ hint: 'prompt_not_found' }),
      });
      expect(await api(session(), 'POST', 'rpc/list_workspace_members', workspace)).toEqual({
        status: 403,
        body: apiError({ code: '42501', hint: 'not_admin' }),
      });
      const rival = { p_project_id: theirs().projectId, p_name: 'Intruder' };
      const site = { p_brand_id: theirs().brandId, p_request_id: '00000000-0000-4000-8000-000000000000' };
      for (const [fn, body] of [
        ['workspace_people', workspace],
        ['add_rival', rival],
        ['add_rival_site', site],
      ] as const)
        expect(await api(session(), 'POST', `rpc/${fn}`, body), fn).toEqual({
          status: 403,
          body: apiError({ code: '42501', hint: 'not_member' }),
        });
    });

    it('can still run them on the own workspace', async () => {
      const [prompt] = await sql<{ text: string; is_branded: boolean; version: number }[]>`
        select text, is_branded, version from public.prompts where id = ${mine().promptId}`;
      // The same text changes nothing: edit_prompt_text returns the current version as it is.
      const edit = { p_prompt_id: mine().promptId, p_text: prompt!.text, p_is_branded: prompt!.is_branded };
      const result = await api(session(), 'POST', 'rpc/edit_prompt_text', edit);
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({ id: mine().promptId, version: prompt!.version });
      const team = await api(session(), 'POST', 'rpc/list_workspace_members', {
        p_workspace_id: mine().workspaceId,
      });
      expect(team.status).toBe(200);
      expect(team.body).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'owner' })]));
    });
  });

  describe('directly in SQL, with the same token’s claims', () => {
    it.each(TABLE_NAMES)('%s: zero rows, and every write refused', async (table) => {
      const outcome = await asClaims(sql, session().claims, (tx) => attackInSql(tx, table, theirs(), mine()));
      expect(outcome).toEqual(refusedInSql(table));
    });

    it('cannot run the workspace functions on the other workspace', async () => {
      const b = theirs();
      const outcome = await asClaims(sql, session().claims, async (tx) => ({
        request: await attempt(tx, (sp) => sp`select public.request_workspace_deletion(${b.workspaceId})`),
        cancel: await attempt(tx, (sp) => sp`select public.cancel_workspace_deletion(${b.workspaceId})`),
        edit: await attempt(tx, (sp) => sp`select public.edit_prompt_text(${b.promptId}, 'Taken', false)`),
        team: await attempt(tx, (sp) => sp`select * from public.list_workspace_members(${b.workspaceId})`),
        people: await attempt(tx, (sp) => sp`select * from public.workspace_people(${b.workspaceId})`),
      }));
      expect(outcome).toEqual({
        request: { code: '42501' },
        cancel: { code: '42501' },
        edit: { code: 'P0001' },
        team: { code: '42501' },
        people: { code: '42501' },
      });
    });

    it('sees the own workspace’s rows', async () => {
      const rows = await asClaims(
        sql,
        session().claims,
        (tx) => tx<{ workspace_id: string }[]>`select workspace_id from public.projects`,
      );
      expect(rows.map((row) => row.workspace_id)).toContain(mine().workspaceId);
    });
  });

  it('leaves every row of the other workspace exactly as it was', async () => {
    expect(await fingerprints(sql, theirs())).toEqual(before);
  });
});

describe('step 04: tables outside any workspace', () => {
  const people = ['priya', 'tom'] as const;

  it.each(people)('%s reads answers only through the own workspace’s links', async (who) => {
    const own = who === 'priya' ? workspaces.northlight : workspaces.brindle;
    const other = who === 'priya' ? workspaces.brindle : workspaces.northlight;
    const linked = async (workspaceId: string) => {
      const [row] = await sql<{ answer_id: string }[]>`
        select answer_id from public.answer_links where workspace_id = ${workspaceId} and answer_id is not null limit 1`;
      return row!.answer_id;
    };
    const theirs = await linked(other.workspaceId);
    const mine = await linked(own.workspaceId);
    expect(await api(sessions[who], 'GET', `answers?select=id&id=eq.${theirs}`)).toEqual(NONE);
    const all = await api(sessions[who], 'GET', 'answers?select=id');
    const ids = (all.body as Row[]).map((row) => row.id);
    expect(ids).toContain(mine);
    expect(ids).not.toContain(theirs);
    // The task behind an answer, its raw file and its cost are not the reader's to see.
    expect(
      await api(sessions[who], 'GET', `answers?select=task_id,raw_object_key,cost_micros&id=eq.${mine}`),
    ).toEqual(DENIED);
    expect(await api(sessions[who], 'PATCH', `answers?id=eq.${mine}`, { markdown: 'Taken' })).toEqual(DENIED);
  });

  it.each(people.flatMap((who) => WORKER_TABLES.map((table) => [who, table] as const)))(
    '%s cannot read %s at all',
    async (who, table) => {
      expect(await api(sessions[who], 'GET', `${table}?select=*`)).toEqual(DENIED);
    },
  );

  it.each(people.flatMap((who) => FOUNDER_TABLES.map((table) => [who, table] as const)))(
    '%s sees no rows of %s, which only the founders read',
    async (who, table) => {
      const [{ rows } = { rows: 0 }] = await sql<{ rows: number }[]>`
        select count(*)::int as rows from ${sql(`public.${table}`)}`;
      expect(rows, `${table} holds rows`).toBeGreaterThan(0);
      expect(await api(sessions[who], 'GET', `${table}?select=*`)).toEqual(NONE);
    },
  );

  it.each(people)('%s cannot act as a founder', async (who) => {
    expect(await api(sessions[who], 'POST', 'rpc/resume_submissions', {})).toEqual(DENIED);
    const action = { p_id: '00000000-0000-4000-8000-000000000000', p_action: 'retry' };
    expect(await api(sessions[who], 'POST', 'rpc/request_dead_letter_action', action)).toEqual(DENIED);
    expect(await api(sessions[who], 'POST', 'rpc/resolve_ops_alert', { p_id: action.p_id })).toEqual(DENIED);
    // Nor change the global ignore list, which decides about names in every project (step 11, F4-08).
    expect(
      await api(sessions[who], 'POST', 'global_ignored_names', { name: 'Intruder', kind: 'generic' }),
    ).toEqual(DENIED);
    expect(await api(sessions[who], 'DELETE', 'global_ignored_names?name=eq.G2')).toEqual(NONE);
    expect(await sql`select name from public.global_ignored_names where name in ('G2', 'Intruder')`).toEqual([
      { name: 'G2' },
    ]);
    const paused = await api(sessions[who], 'POST', 'rpc/collection_paused', {});
    expect(paused.status).toBe(200);
    expect(typeof paused.body).toBe('boolean');
  });
});

describe('step 08: the answers behind a number (F2-17)', () => {
  const people = ['priya', 'tom'] as const;
  /** The suite's own check of a workspace (addPipelineRows), with its project. */
  const suiteCheck = async (workspaceId: string) => {
    const [row] = await sql<{ id: string; project_id: string }[]>`
      select id, project_id from public.checks
      where workspace_id = ${workspaceId} and scheduled_for = '2000-01-01T00:00:00Z' limit 1`;
    return row!;
  };

  it.each(people)('%s lists only the own workspace’s answers', async (who) => {
    const own = who === 'priya' ? workspaces.northlight : workspaces.brindle;
    const other = who === 'priya' ? workspaces.brindle : workspaces.northlight;
    const mine = await suiteCheck(own.workspaceId);
    const theirs = await suiteCheck(other.workspaceId);
    const ask = (projectId: string, checkId: string) => ({ p_project_id: projectId, p_check_ids: [checkId] });
    expect(await api(sessions[who], 'POST', 'rpc/answers_behind', ask(theirs.project_id, theirs.id))).toEqual(
      NONE,
    );
    expect(await api(sessions[who], 'POST', 'rpc/answers_behind', ask(mine.project_id, theirs.id))).toEqual(
      NONE,
    );
    const result = await api(sessions[who], 'POST', 'rpc/answers_behind', ask(mine.project_id, mine.id));
    expect(result.status).toBe(200);
    expect(result.body).toEqual([
      expect.objectContaining({
        check_id: mine.id,
        engine: 'chatgpt',
        run_index: 1,
        status: 'error',
        total: 1,
      }),
    ]);
  });

  it('refuses the list without a session', async () => {
    const check = await suiteCheck(workspaces.northlight.workspaceId);
    expect(
      await api(null, 'POST', 'rpc/answers_behind', {
        p_project_id: check.project_id,
        p_check_ids: [check.id],
      }),
    ).toEqual(refused(401, '42501'));
  });
});

describe('step 09: the evidence card and the cited domains (F3-10, F3-14)', () => {
  const people = ['priya', 'tom'] as const;
  /** The suite's own answer link of a workspace (addPipelineRows), with its project. */
  const suiteLink = async (workspaceId: string) => {
    const [row] = await sql<{ id: string; project_id: string; check_id: string }[]>`
      select l.id, l.project_id, l.check_id from public.answer_links l
      join public.checks c on c.id = l.check_id
      where l.workspace_id = ${workspaceId} and c.scheduled_for = '2000-01-01T00:00:00Z' limit 1`;
    return row!;
  };
  const own = (who: 'priya' | 'tom') => (who === 'priya' ? workspaces.northlight : workspaces.brindle);
  const other = (who: 'priya' | 'tom') => (who === 'priya' ? workspaces.brindle : workspaces.northlight);

  it.each(people)('%s opens only the own workspace’s evidence cards', async (who) => {
    const mine = await suiteLink(own(who).workspaceId);
    const theirs = await suiteLink(other(who).workspaceId);
    const card = (projectId: string, linkId: string) =>
      api(sessions[who], 'POST', 'rpc/evidence_answer', { p_project_id: projectId, p_link_id: linkId });
    expect(await card(theirs.project_id, theirs.id)).toEqual({ status: 200, body: null });
    expect(await card(mine.project_id, theirs.id)).toEqual({ status: 200, body: null });
    const result = await card(mine.project_id, mine.id);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ link: { id: mine.id, project_id: mine.project_id } });
  });

  it.each(people)('%s lists only the own projects’ cited domains', async (who) => {
    const mine = await suiteLink(own(who).workspaceId);
    const theirs = await suiteLink(other(who).workspaceId);
    const domains = (projectId: string) =>
      api(sessions[who], 'POST', 'rpc/cited_domains', { p_project_id: projectId });
    expect(await domains(theirs.project_id)).toEqual(NONE);
    const result = await domains(mine.project_id);
    expect(result.status).toBe(200);
    expect(result.body).toContainEqual(
      expect.objectContaining({ site: 'rls-suite.example', class: 'community', classified_by: 'default' }),
    );
  });

  it('refuses both without a session', async () => {
    const link = await suiteLink(workspaces.northlight.workspaceId);
    const card = { p_project_id: link.project_id, p_link_id: link.id };
    expect(await api(null, 'POST', 'rpc/evidence_answer', card)).toEqual(refused(401, '42501'));
    expect(await api(null, 'POST', 'rpc/cited_domains', { p_project_id: link.project_id })).toEqual(
      refused(401, '42501'),
    );
    const csv = { p_project_id: link.project_id, p_check_ids: [link.check_id] };
    expect(await api(null, 'POST', 'rpc/answers_export', csv)).toEqual(refused(401, '42501'));
  });

  it.each(people)(
    '%s exports only the own workspace’s answers to the processed CSV (section 4.7)',
    async (who) => {
      const mine = await suiteLink(own(who).workspaceId);
      const theirs = await suiteLink(other(who).workspaceId);
      const csv = (projectId: string, checkId: string) =>
        api(sessions[who], 'POST', 'rpc/answers_export', { p_project_id: projectId, p_check_ids: [checkId] });
      expect(await csv(theirs.project_id, theirs.check_id)).toEqual(NONE);
      expect(await csv(mine.project_id, theirs.check_id)).toEqual(NONE);
      const exported = await csv(mine.project_id, mine.check_id);
      expect(exported.status).toBe(200);
      expect((exported.body as Row[]).map((row) => row.link_id)).toEqual([mine.id]);
    },
  );

  it('opens one answer a client’s report cites without a session, and nothing else', async () => {
    const mine = await suiteLink(workspaces.northlight.workspaceId);
    const theirs = await suiteLink(workspaces.brindle.workspaceId);
    const { token, viewToken } = pipelineRows!.reports[workspaces.northlight.workspaceId]!;
    const shared = (sharedToken: string, linkId: string) =>
      api(null, 'POST', 'rpc/shared_evidence', { p_token: sharedToken, p_link_id: linkId });

    const result = await shared(token, mine.id);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      state: 'answer',
      agency: { name: NORTHLIGHT.name },
      card: { link: { id: mine.id, project_id: mine.project_id } },
    });
    // The card as stored for it, never the raw file, cache key, costs or the link's hash (SP-33).
    expect(JSON.stringify(result.body)).not.toMatch(/raw_object_key|cache_key|cost_micros|token_hash/);
    // Another workspace's answer under this link, or any under the live view's: the agency, and no answer.
    for (const [opened, linkId] of [
      [token, theirs.id],
      [viewToken, mine.id],
    ] as const) {
      const { status, body } = await shared(opened, linkId);
      expect(status).toBe(200);
      expect(body).toMatchObject({ state: 'missing', agency: { name: NORTHLIGHT.name } });
      expect(body).not.toHaveProperty('card');
    }
    // A token nobody issued, or not a token at all: nothing, not even a name.
    expect(await shared('A'.repeat(43), mine.id)).toEqual({ status: 200, body: null });
    expect(await shared(`${token}x`, mine.id)).toEqual({ status: 200, body: null });
    // Signed in to another workspace changes nothing: the link decides.
    expect(
      (await api(sessions.tom, 'POST', 'rpc/shared_evidence', { p_token: token, p_link_id: mine.id })).body,
    ).toMatchObject({ state: 'answer', card: { link: { id: mine.id } } });
  });
});

describe('step 10: audits and their public link (F1-13, F1-17)', () => {
  const people = ['priya', 'tom'] as const;
  const auditOf = (target: Target) => pipelineRows!.audits[target.workspaceId]!;
  const own = (who: 'priya' | 'tom') => (who === 'priya' ? workspaces.northlight : workspaces.brindle);
  const other = (who: 'priya' | 'tom') => (who === 'priya' ? workspaces.brindle : workspaces.northlight);
  const intake = {
    domains: [{ request_id: '00000000-0000-4000-8000-000000000000' }],
    brand_name: 'Corvana CRM',
    category: 'CRM software',
    market: 'IN',
    language: 'en',
  };

  it.each(people)(
    '%s cannot start, follow, change or delete an audit of the other workspace',
    async (who) => {
      const theirs = { p_audit_id: auditOf(other(who)).id };
      const refusals = {
        create_audit: [{ p_workspace_id: other(who).workspaceId, p_intake: intake }, 'not_member'],
        run_audit: [{ ...theirs, p_questions: [] }, 'audit_not_found'],
        extend_audit_link: [theirs, 'audit_not_found'],
        request_audit_pdf: [theirs, 'audit_not_found'],
        track_audit: [{ ...theirs, p_project_id: own(who).projectId }, 'audit_not_found'],
        delete_audit: [theirs, 'audit_not_found'],
      } as const;
      for (const [fn, [body, hint]] of Object.entries(refusals))
        expect(await api(sessions[who], 'POST', `rpc/${fn}`, body), fn).toEqual({
          status: 403,
          body: apiError({ code: '42501', hint }),
        });
      expect(await api(sessions[who], 'POST', 'rpc/audit_progress', theirs)).toEqual({
        status: 200,
        body: null,
      });
      const mine = await api(sessions[who], 'POST', 'rpc/audit_progress', {
        p_audit_id: auditOf(own(who)).id,
      });
      expect(mine.body).toMatchObject({ state: 'published', questions: 20 });
    },
  );

  it('never shows what an audit cost, nor the founders’ list of audits', async () => {
    const id = auditOf(workspaces.northlight).id;
    expect(await api(sessions.priya, 'GET', `audits?select=cost_micros&id=eq.${id}`)).toEqual(DENIED);
    expect(await api(sessions.priya, 'POST', 'rpc/admin_audits', {})).toEqual({
      status: 403,
      body: apiError({ code: '42501', hint: 'not_founder' }),
    });
  });

  it('refuses everything but the link itself without a session', async () => {
    const mine = { p_audit_id: auditOf(workspaces.northlight).id };
    const calls = {
      create_audit: { p_workspace_id: workspaces.northlight.workspaceId, p_intake: intake },
      run_audit: { ...mine, p_questions: [] },
      audit_progress: mine,
      extend_audit_link: mine,
      request_audit_pdf: mine,
      track_audit: { ...mine, p_project_id: workspaces.northlight.projectId },
      delete_audit: mine,
      admin_audits: {},
    };
    for (const [fn, body] of Object.entries(calls))
      expect(await api(null, 'POST', `rpc/${fn}`, body), fn).toEqual(refused(401, '42501'));
  });

  it('opens a report by its link alone, and says nothing about a link nobody issued', async () => {
    const { id, token } = auditOf(workspaces.northlight);
    const open = (p_token: string) => api(null, 'POST', 'rpc/shared_audit', { p_token });
    const result = await open(token);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ state: 'live', report: { headline: 'RLS suite' } });
    // The report and its branding, never the workspace, the audit's id, its cost or the PDF's place.
    expect(JSON.stringify(result.body)).not.toMatch(/cost|workspace|project|link_hash|pdf_key/);
    expect(JSON.stringify(result.body)).not.toContain(id);
    expect(await open('A'.repeat(43))).toEqual({ status: 200, body: null });
    expect(await open(`${token}x`)).toEqual({ status: 200, body: null });
    const count = await api(null, 'POST', 'rpc/count_audit_view', { p_token: token });
    expect(count.status).toBeLessThan(300);
  });

  it('opens the seeded Corvana audit whole, in the agency’s name (section 5)', async () => {
    const [demo] = await sql<{ link_token: string }[]>`
      select link_token from public.audits
      where workspace_id = ${workspaces.northlight.workspaceId} and brand_name = 'Corvana CRM'`;
    const { body } = await api(null, 'POST', 'rpc/shared_audit', { p_token: demo!.link_token });
    expect(body).toMatchObject({ state: 'live', branding: { owner: 'agency', name: 'Northlight Digital' } });
    // What the page draws is the report as it was computed: storing it changed nothing.
    expect((body as { report: unknown }).report).toEqual(JSON.parse(JSON.stringify(corvanaReport)));
  });
});

describe('step 13: client reports, their readers and the live view (F6-06, F6-10 to F6-12)', () => {
  const people = ['priya', 'tom'] as const;
  const reportOf = (target: Target) => pipelineRows!.reports[target.workspaceId]!;
  const other = (who: 'priya' | 'tom') => (who === 'priya' ? workspaces.brindle : workspaces.northlight);
  /** Every function a member changes reports with, called on this workspace's rows. */
  const changes = (target: Target): [string, Row][] => {
    const project = { p_project_id: target.projectId };
    const { id, recipientId, viewId } = reportOf(target);
    return [
      [
        'set_report_schedule',
        { ...project, p_kind: 'weekly', p_enabled: true, p_send_on: 'monday', p_hold: true },
      ],
      ['add_report_recipient', { ...project, p_email: 'intruder@example.com', p_time_zone: 'UTC' }],
      [
        'update_report_recipient',
        { p_recipient_id: recipientId, p_name: 'Intruder', p_note: null, p_time_zone: 'UTC' },
      ],
      ['remove_report_recipient', { p_recipient_id: recipientId }],
      ['resume_report_recipient', { p_recipient_id: recipientId }],
      ['request_report', { ...project, p_kind: 'monthly', p_from: '2026-12-01' }],
      ['approve_report', { p_report_id: id }],
      ['discard_report', { p_report_id: id }],
      ['comment_report', { p_report_id: id, p_place: 'report', p_comment: 'Intruder' }],
      ['resend_report', { p_report_id: id }],
      ['request_report_pdf', { p_report_id: id }],
      ['issue_view_link', { ...project, p_agency_path: 'intruder' }],
      ['set_view_sections', { p_link_id: viewId, p_sections: ['fixes'] }],
      ['set_view_passcode', { p_link_id: viewId, p_passcode: null }],
    ];
  };

  it.each(people)('%s cannot change a report, a reader or a link of the other workspace', async (who) => {
    for (const [fn, body] of changes(other(who)))
      expect(await api(sessions[who], 'POST', `rpc/${fn}`, body), fn).toEqual({
        status: 403,
        body: apiError({ code: '42501', hint: 'not_member' }),
      });
  });

  it('refuses everything but the links themselves without a session', async () => {
    for (const [fn, body] of changes(workspaces.northlight))
      expect(await api(null, 'POST', `rpc/${fn}`, body), fn).toEqual(refused(401, '42501'));
  });

  it('never shows a member what stops a reader’s emails, a passcode or the worker’s bookkeeping', async () => {
    for (const path of [
      'report_recipients?select=unsubscribe_token',
      'client_links?select=token_hash',
      'client_links?select=passcode_hash',
      'client_reports?select=pdf_key',
      'client_reports?select=attempts',
      'report_deliveries?select=provider_id',
    ])
      expect(await api(sessions.priya, 'GET', path), path).toEqual(DENIED);
  });

  it('opens a report by its link alone, and says nothing about a link nobody issued', async () => {
    const { id, token, viewToken } = reportOf(workspaces.northlight);
    const open = (p_token: string) => api(null, 'POST', 'rpc/shared_report', { p_token });
    const result = await open(token);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      state: 'live',
      path: 'rls-suite',
      report: { headline: 'RLS suite' },
    });
    // The report and its branding, never the workspace, the row's id, its readers or the PDF's place.
    expect(JSON.stringify(result.body)).not.toMatch(/workspace|project|recipient|token|pdf_key/);
    expect(JSON.stringify(result.body)).not.toContain(id);
    for (const wrong of ['A'.repeat(43), `${token}x`, viewToken])
      expect(await open(wrong)).toEqual({ status: 200, body: null });
    const count = await api(null, 'POST', 'rpc/count_link_view', { p_token: token });
    expect(count.status).toBeLessThan(300);
  });

  it('unlocks a live view with its passcode, and tells a reader’s own token only', async () => {
    const { viewToken, unsubscribeToken } = reportOf(workspaces.northlight);
    const unlock = (p_passcode: string) =>
      api(null, 'POST', 'rpc/unlock_view', { p_token: viewToken, p_passcode });
    expect(await unlock('0000')).toEqual({ status: 200, body: { state: 'wrong' } });
    expect((await unlock(RLS_PASSCODE)).body).toMatchObject({ state: 'open' });
    const reader = (p_token: string) => api(null, 'POST', 'rpc/report_emails', { p_token });
    expect((await reader(unsubscribeToken)).body).toMatchObject({ on: true });
    expect(await reader('A'.repeat(43))).toEqual({ status: 200, body: null });
  });
});

describe('step 14: how a project is watched, and Slack (F7-05 to F7-07, SP-30)', () => {
  const people = ['priya', 'tom'] as const;
  const other = (who: 'priya' | 'tom') => (who === 'priya' ? workspaces.brindle : workspaces.northlight);
  /** Every function a member changes alerts with, called on this workspace's project. */
  const changes = (target: Target): [string, Row][] => {
    const project = { p_project_id: target.projectId };
    return [
      ['set_alert_rule', { ...project, p_rule: 'wrong_fact', p_on: false }],
      ['set_alert_quiet_hours', { ...project, p_from: null }],
      ['set_alert_recipient', { ...project, p_user_id: target.ownerId, p_on: false }],
      ['set_alert_channel', { ...project, p_channel_id: 'C0INTRUDER', p_channel_name: 'intruder' }],
      ['mute_alerts', { ...project, p_on: true }],
      ['set_alert_time_zone', { p_workspace_id: target.workspaceId, p_time_zone: 'UTC' }],
    ];
  };
  /** The workspace's Slack, which is its Owner's and its Admins' alone. */
  const slack = ({ workspaceId: p_workspace_id }: Target): [string, Row][] => [
    [
      'save_slack_connection',
      {
        p_workspace_id,
        p_team_id: 'T0INTRUDER',
        p_team_name: 'Intruder',
        p_bot_user_id: 'U0BOT',
        p_token_box: 'a box from somebody else',
      },
    ],
    ['slack_token_box', { p_workspace_id }],
    ['remove_slack_connection', { p_workspace_id }],
  ];

  it.each(people)('%s cannot change how the other workspace is watched, or touch its Slack', async (who) => {
    for (const [hint, calls] of [
      ['not_member', changes(other(who))],
      ['not_admin', slack(other(who))],
    ] as const)
      for (const [fn, body] of calls)
        expect(await api(sessions[who], 'POST', `rpc/${fn}`, body), fn).toEqual({
          status: 403,
          body: apiError({ code: '42501', hint }),
        });
  });

  it('refuses all of it without a session', async () => {
    const target = workspaces.northlight;
    for (const [fn, body] of [...changes(target), ...slack(target), ['client_alerts_on', {}] as const])
      expect(await api(null, 'POST', `rpc/${fn}`, body), fn).toEqual(refused(401, '42501'));
  });

  it('never shows anybody the Slack token, or the worker’s bookkeeping', async () => {
    for (const path of [
      'slack_connections?select=token_box',
      'slack_connections?select=*',
      'alert_notices?select=provider_id',
      'alert_notices?select=claimed_at',
    ])
      expect(await api(sessions.priya, 'GET', path), path).toEqual(DENIED);
  });

  it.each(people)('%s cannot switch alerts on or off for everybody', async (who) => {
    for (const p_on of [true, false])
      expect(await api(sessions[who], 'POST', 'rpc/set_client_alerts', { p_on })).toEqual(DENIED);
    const on = await api(sessions[who], 'POST', 'rpc/client_alerts_on', {});
    expect(on.status).toBe(200);
    expect(typeof on.body).toBe('boolean');
  });
});

describe('step 07: the plans', () => {
  const PUBLIC_PLANS = ['brand', 'free', 'growth', 'scale', 'starter', 'trial'];
  const ids = (result: ApiResult) => (result.body as Row[]).map((row) => String(row.id)).sort();

  it('shows the public plans to anyone, for /pricing', async () => {
    const result = await api(null, 'GET', 'plans?select=id');
    expect(result.status).toBe(200);
    expect(ids(result)).toEqual(PUBLIC_PLANS);
  });

  it.each(['priya', 'tom'] as const)('shows %s every plan, the pilot included', async (who) => {
    const result = await api(sessions[who], 'GET', 'plans?select=id');
    expect(result.status).toBe(200);
    expect(ids(result)).toEqual([...PUBLIC_PLANS, 'pilot'].sort());
  });

  it('lets no one change a plan or add one', async () => {
    const plan = { id: 'intruder', name: 'Intruder', kind: 'paid', audience: 'any', sort: 1, tracking: true };
    expect(await api(null, 'POST', 'plans', { ...plan, white_label: true, blurb: 'x' })).toEqual(
      refused(401, '42501'),
    );
    expect(await api(null, 'PATCH', 'plans?id=eq.starter', { projects_limit: 999 })).toEqual(
      refused(401, '42501'),
    );
    expect(await api(sessions.priya, 'POST', 'plans', { ...plan, white_label: true, blurb: 'x' })).toEqual(
      DENIED,
    );
    expect(await api(sessions.priya, 'PATCH', 'plans?id=eq.starter', { projects_limit: 999 })).toEqual(
      DENIED,
    );
    expect(await api(sessions.priya, 'DELETE', 'plans?id=eq.starter')).toEqual(DENIED);
    const [starter] = await sql<
      { projects_limit: number }[]
    >`select projects_limit from public.plans where id = 'starter'`;
    expect(starter!.projects_limit).toBe(5);
  });

  it('shows the annual and founding prices to anyone, and lets no one change them (step 15)', async () => {
    const starter = 'plan_prices?select=amount_minor&plan_id=eq.starter&currency=eq.INR&founding=eq.true';
    expect(await api(null, 'GET', `${starter}&interval=eq.month`)).toEqual({
      status: 200,
      body: [{ amount_minor: 599_900 }],
    });
    const price = { plan_id: 'brand', currency: 'GBP', interval: 'year', founding: false, amount_minor: 1 };
    for (const session of [null, sessions.priya]) {
      const no = session ? DENIED : refused(401, '42501');
      expect(await api(session, 'POST', 'plan_prices', price)).toEqual(no);
      expect(await api(session, 'PATCH', 'plan_prices?plan_id=eq.starter', { amount_minor: 1 })).toEqual(no);
      expect(await api(session, 'DELETE', 'plan_prices?plan_id=eq.starter')).toEqual(no);
    }
  });

  it('keeps each workspace’s plan and usage to its own members', async () => {
    const brindle = { p_workspace_id: workspaces.brindle.workspaceId };
    expect(await api(sessions.priya, 'POST', 'rpc/plan_usage', brindle)).toEqual({
      status: 403,
      body: apiError({ code: '42501', hint: 'not_member' }),
    });
    expect(await api(sessions.priya, 'POST', 'rpc/choose_plan', { ...brindle, p_plan_id: 'trial' })).toEqual({
      status: 403,
      body: apiError({ code: '42501', hint: 'not_owner' }),
    });
    const own = await api(sessions.tom, 'POST', 'rpc/plan_usage', brindle);
    expect(own.status).toBe(200);
    expect(own.body).toEqual([expect.objectContaining({ plan_id: 'brand', projects_used: 1 })]);
  });

  it('refuses the plan functions without a session', async () => {
    expect(
      await api(null, 'POST', 'rpc/plan_usage', { p_workspace_id: workspaces.brindle.workspaceId }),
    ).toEqual(refused(401, '42501'));
  });

  it('keeps the founders’ workspace tools to the founders, even for a workspace’s own Owner (section 4.6)', async () => {
    const own = workspaces.northlight.workspaceId;
    const calls: [string, Record<string, unknown>][] = [
      ['rpc/admin_workspaces', {}],
      ['rpc/admin_tracking_volume', {}],
      ['rpc/admin_set_plan', { p_workspace_id: own, p_plan_id: 'scale', p_limits: { prompts: 100000 } }],
      ['rpc/admin_extend_plan', { p_workspace_id: own, p_days: 365 }],
      [
        'rpc/admin_create_pilot_workspace',
        { p_owner_email: PEOPLE.priya.email, p_name: 'Intruder', p_billing_country: 'IN' },
      ],
    ];
    for (const [path, body] of calls) {
      expect(await api(sessions.priya, 'POST', path, body)).toEqual({
        status: 403,
        body: apiError({ code: '42501', hint: 'not_founder' }),
      });
      expect(await api(null, 'POST', path, body)).toEqual(refused(401, '42501'));
    }
    const [row] = await sql<{ plan_id: string | null; custom_limits: unknown }[]>`
      select plan_id, custom_limits from public.workspaces where id = ${own}`;
    expect(row!.custom_limits).toBeNull();
    expect(row!.plan_id).not.toBe('scale');
    expect(await sql`select id from public.workspaces where name = 'Intruder'`).toEqual([]);
  });
});

describe('step 07: guided setup’s site checks', () => {
  it('lets a member file a check for the own workspace and read it, but never write its result', async () => {
    const own = workspaces.northlight.workspaceId;
    const filed = await api(sessions.priya, 'POST', 'setup_requests', {
      workspace_id: own,
      kind: 'rival',
      input: 'rivalco.com/crm',
    });
    try {
      expect(filed.status).toBe(201);
      const [row] = filed.body as Row[];
      expect(row).toMatchObject({ workspace_id: own, kind: 'rival', state: 'pending', result: null });
      const read = await api(
        sessions.priya,
        'GET',
        `setup_requests?select=id,input&id=eq.${String(row!.id)}`,
      );
      expect(read).toEqual({ status: 200, body: [{ id: row!.id, input: 'rivalco.com/crm' }] });
      // The state and result are the worker's, and so is who filed it.
      expect(
        await api(sessions.priya, 'PATCH', `setup_requests?id=eq.${String(row!.id)}`, {
          state: 'done',
          result: {},
        }),
      ).toEqual(DENIED);
      expect(
        await api(sessions.priya, 'POST', 'setup_requests', {
          workspace_id: own,
          kind: 'domain',
          input: 'corvana.com',
          state: 'done',
          result: { verdict: 'ok' },
        }),
      ).toEqual(DENIED);
      expect(await api(sessions.tom, 'GET', `setup_requests?select=id&id=eq.${String(row!.id)}`)).toEqual(
        NONE,
      );
    } finally {
      await sql`delete from public.setup_requests where workspace_id = ${own} and input = 'rivalco.com/crm'`;
    }
  });

  it('lets a member ask for alias and facts suggestions with what they are about (F8-04, F8-05)', async () => {
    const own = workspaces.northlight.workspaceId;
    try {
      const names = await api(sessions.priya, 'POST', 'setup_requests', {
        workspace_id: own,
        kind: 'aliases',
        input: 'Corvana CRM',
        params: { names: ['Corvana', 'Corvana CRM'], category: 'CRM software' },
      });
      expect(names.status).toBe(201);
      expect((names.body as Row[])[0]).toMatchObject({
        kind: 'aliases',
        params: { names: ['Corvana', 'Corvana CRM'], category: 'CRM software' },
        state: 'pending',
      });
      const facts = await api(sessions.priya, 'POST', 'setup_requests', {
        workspace_id: own,
        kind: 'facts',
        input: 'corvana.com',
        params: { site: 'corvana.com' },
      });
      expect(facts.status).toBe(201);
      // Brindle's owner files nothing for Northlight.
      expect(
        await api(sessions.tom, 'POST', 'setup_requests', {
          workspace_id: own,
          kind: 'facts',
          input: 'corvana.com',
          params: { site: 'corvana.com' },
        }),
      ).toEqual(DENIED);
    } finally {
      await sql`delete from public.setup_requests where workspace_id = ${own} and kind in ('aliases', 'facts')`;
    }
  });

  it('saves a setup only in the own workspace, from its own checked sites (create_project_setup)', async () => {
    const own = workspaces.northlight.workspaceId;
    const brindle = workspaces.brindle.workspaceId;
    // A check Brindle's owner filed and the worker answered.
    const check = {
      version: 1,
      kind: 'domain',
      input: 'brindle.in',
      host: 'brindle.in',
      finalHost: 'brindle.in',
      status: 'live',
      verdict: 'ok',
      checkedAt: '2026-12-16T10:00:00.000Z',
    };
    const [theirs] = await sql<{ id: string }[]>`
      insert into public.setup_requests (workspace_id, kind, input, requested_by, state, result, started_at,
                                         finished_at)
      values (${brindle}, 'domain', 'brindle.in', ${String(sessions.tom.claims.sub)}, 'done', ${sql.json(check)},
              now(), now())
      returning id`;
    try {
      const setup = {
        brand_name: 'Intruder',
        market: 'IN',
        language: 'en',
        domains: [{ request_id: theirs!.id }],
      };
      expect(
        await api(sessions.priya, 'POST', 'rpc/create_project_setup', {
          p_workspace_id: brindle,
          p_setup: setup,
        }),
      ).toEqual({ status: 403, body: apiError({ code: '42501', hint: 'not_member' }) });
      // Nor can Brindle's check stand in for one of Northlight's.
      expect(
        await api(sessions.priya, 'POST', 'rpc/create_project_setup', {
          p_workspace_id: own,
          p_setup: setup,
        }),
      ).toEqual({ status: 400, body: apiError({ code: '22023', hint: 'setup_unchecked' }) });
      expect(
        await api(null, 'POST', 'rpc/create_project_setup', { p_workspace_id: own, p_setup: setup }),
      ).toEqual(refused(401, '42501'));
      expect(await sql`select id from public.projects where brand_name = 'Intruder'`).toEqual([]);
    } finally {
      await sql`delete from public.setup_requests where id = ${theirs!.id}`;
    }
  });
});

describe('step 12: the fix list, the cited pages and what the worker is asked for (F5-05, F5-09, F5-11)', () => {
  /** Every function of step 12 on one workspace's own project, page and fix. */
  const calls = (target: Target): (readonly [string, Row])[] => [
    [
      'create_fix',
      { p_project_id: target.projectId, p_type: 'community', p_title: 'Intruder', p_targets: [] },
    ],
    [
      'update_fix',
      {
        p_fix_id: target.rows.fixes.id,
        p_title: 'Taken',
        p_page_url: null,
        p_due_on: null,
        p_notes: 'Taken',
      },
    ],
    ['set_fix_status', { p_fix_id: target.rows.fixes.id, p_status: 'won', p_note: 'Taken' }],
    ['dismiss_fix_suggestion', { p_fix_id: target.rows.fixes.id }],
    ['request_fix_brief', { p_fix_id: target.rows.fixes.id }],
    ['mark_page_names_us', { p_page_id: target.rows.source_pages.id, p_names: true }],
    ['request_page_check', { p_page_id: target.rows.source_pages.id }],
    ['request_site_check', { p_project_id: target.projectId }],
  ];

  it.each(DIRECTIONS)('refuses every function on the other workspace: $label', async ({ who, other }) => {
    const before = await fingerprints(sql, workspaces[other]);
    for (const [name, body] of calls(workspaces[other]))
      expect(await api(sessions[who], 'POST', `rpc/${name}`, body), name).toEqual({
        status: 403,
        body: apiError({ code: '42501', hint: 'not_member' }),
      });
    expect(await fingerprints(sql, workspaces[other])).toEqual(before);
  });

  it('refuses them all without a session', async () => {
    for (const [name, body] of calls(workspaces.northlight))
      expect(await api(null, 'POST', `rpc/${name}`, body), name).toEqual(refused(401, '42501'));
  });

  it('links a fix only to a member of its own workspace', async () => {
    const fix = String(workspaces.northlight.rows.fixes.id);
    const assign = (owner: unknown) =>
      api(sessions.priya, 'PATCH', `fixes?id=eq.${fix}&select=owner_id`, { owner_id: owner });
    try {
      expect(await assign(sessions.priya.claims.sub)).toEqual({
        status: 200,
        body: [{ owner_id: sessions.priya.claims.sub }],
      });
      expect(await assign(sessions.tom.claims.sub)).toEqual(refused(409, '23503'));
    } finally {
      await sql`update public.fixes set owner_id = null where id = ${fix}`;
    }
  });
});

describe('step 15: billing is the Owner’s (F8-09, F8-13, FD-15)', () => {
  const people = ['priya', 'tom'] as const;
  const other = (who: 'priya' | 'tom') => (who === 'priya' ? workspaces.brindle : workspaces.northlight);
  const NOT_OWNER = { status: 403, body: apiError({ code: '42501', hint: 'not_owner' }) };

  it.each(people)('%s cannot see, pay for, change or cancel the other workspace’s plan', async (who) => {
    const workspace = { p_workspace_id: other(who).workspaceId };
    const calls: [string, Record<string, unknown>][] = [
      ['billing_offer', {}],
      ['save_billing_details', { p_legal_name: 'Intruder', p_address: 'x', p_state: '27', p_gstin: null }],
      ['request_checkout', { p_kind: 'subscribe', p_plan_id: 'starter', p_interval: 'month' }],
      ['change_plan_at_renewal', { p_plan_id: 'starter', p_interval: 'month' }],
      ['cancel_subscription', { p_reason: null }],
      ['keep_subscription', {}],
      ['request_data_export', {}],
    ];
    for (const [fn, body] of calls)
      expect(await api(sessions[who], 'POST', `rpc/${fn}`, { ...workspace, ...body }), fn).toEqual(NOT_OWNER);
  });

  it('shows an Owner the own billing, without the payment provider’s ids and fees', async () => {
    const own = workspaces.northlight.workspaceId;
    const offer = await api(sessions.priya, 'POST', 'rpc/billing_offer', { p_workspace_id: own });
    expect(offer).toEqual({ status: 200, body: [expect.objectContaining({ currency: 'INR' })] });
    const paid = await api(sessions.priya, 'GET', `payments?select=total_minor&workspace_id=eq.${own}`);
    expect(paid.status).toBe(200);
    expect(paid.body).toContainEqual({ total_minor: 118 });
    for (const path of [
      'payments?select=provider_payment_id',
      'payments?select=fee_minor',
      'checkouts?select=mandate_id',
      'checkouts?select=error',
      'subscriptions?select=provider_subscription_id',
      'billing_details?select=updated_by',
      'invoices?select=print_token',
      'credit_notes?select=refund_id',
    ])
      expect(await api(sessions.priya, 'GET', path), path).toEqual(DENIED);
  });

  it('lets signed-in people read our own company’s details, and only founders change them', async () => {
    const details = 'seller_details?select=legal_name,address,state,gstin,sac,email';
    for (const who of people) {
      const read = await api(sessions[who], 'GET', details);
      expect(read.status).toBe(200);
      expect(read.body).toHaveLength(1);
      expect(await api(sessions[who], 'GET', 'seller_luts?select=arn&financial_year=eq.2000-01')).toEqual({
        status: 200,
        body: [{ arn: 'RLSSUITE0000000' }],
      });
      for (const [table, set] of [
        ['seller_details', { legal_name: 'Taken' }],
        ['seller_luts', { arn: 'TAKEN0000000000' }],
      ] as const) {
        expect(await api(sessions[who], 'POST', table, set)).toEqual(DENIED);
        expect(await api(sessions[who], 'PATCH', `${table}?${Object.keys(set)[0]}=neq.x`, set)).toEqual(
          DENIED,
        );
        expect(await api(sessions[who], 'DELETE', `${table}?${Object.keys(set)[0]}=neq.x`)).toEqual(DENIED);
      }
      const founders: [string, Record<string, unknown>][] = [
        ['set_payments_open', { p_on: true }],
        ['save_seller_lut', { p_financial_year: '2026-27', p_arn: 'TAKEN0000000000' }],
        ['admin_payments', {}],
        [
          'admin_refund_payment',
          { p_payment_id: crypto.randomUUID(), p_amount_minor: 100, p_reason: 'x', p_end_plan: true },
        ],
        ['admin_billing_accounts', {}],
        [
          'admin_set_gstin_status',
          { p_workspace_id: crypto.randomUUID(), p_gstin: '09AAAAA0000A1Z5', p_status: 'inactive' },
        ],
        ['admin_set_currency', { p_workspace_id: crypto.randomUUID(), p_currency: 'USD' }],
        ['admin_business', { p_month: '2026-12-01T00:00:00Z' }],
        ['admin_income', { p_from: '2026-12-01T00:00:00Z', p_to: '2026-12-08T00:00:00Z' }],
        ['admin_fees', { p_since: '2026-12-01T00:00:00Z' }],
        ['admin_account_costs', { p_since: '2026-12-01T00:00:00Z' }],
        ['admin_status_codes', { p_since: '2026-12-01T00:00:00Z' }],
        ['admin_books', {}],
        [
          'save_seller_details',
          {
            p_legal_name: 'Taken',
            p_address: 'x',
            p_gstin: '09AAAAA0000A1Z5',
            p_sac: '998314',
            p_email: 'x@example.com',
          },
        ],
      ];
      for (const [fn, body] of founders)
        expect(await api(sessions[who], 'POST', `rpc/${fn}`, body), fn).toEqual({
          status: 403,
          body: apiError({ code: '42501', hint: 'not_founder' }),
        });
    }
  });

  it('opens an invoice to nobody who only guesses at the address of its print', async () => {
    const body = { p_token: 'x'.repeat(43) };
    expect(await api(null, 'POST', 'rpc/printable_invoice', body)).toEqual({ status: 200, body: null });
  });

  it('tells anybody how many founding places are left, for /pricing', async () => {
    const left = await api(null, 'POST', 'rpc/founding_places_left', {});
    expect(left.status).toBe(200);
    expect(typeof left.body).toBe('number');
  });
});

describe('with no session (the anon key alone)', () => {
  it.each([...TABLE_NAMES, ...SHARED_TABLES, ...WORKER_TABLES, ...FOUNDER_TABLES, ...COMPANY_TABLES])(
    '%s: refused',
    async (table) => {
      expect(await api(null, 'GET', `${table}?select=*`)).toEqual(refused(401, '42501'));
    },
  );

  it('cannot create a workspace', async () => {
    const body = { p_type: 'agency', p_name: 'Intruder', p_billing_country: 'IN' };
    expect(await api(null, 'POST', 'rpc/create_workspace', body)).toEqual(refused(401, '42501'));
  });

  it('cannot add a rival or its website', async () => {
    const { projectId, brandId } = workspaces.northlight;
    expect(await api(null, 'POST', 'rpc/add_rival', { p_project_id: projectId, p_name: 'Intruder' })).toEqual(
      refused(401, '42501'),
    );
    expect(await api(null, 'POST', 'rpc/add_rival_site', { p_brand_id: brandId, p_request_id: 'x' })).toEqual(
      refused(401, '42501'),
    );
  });
});
