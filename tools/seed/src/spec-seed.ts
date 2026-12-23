import { randomUUID } from 'node:crypto';
import { cacheKey, providerLanguageCode } from '@cq/adapters';
import { MARKET_LOCATION_CODES, TRACKING_DEVICE, weeklySlotOf, type Language, type Market } from '@cq/core';
import { computeMetricWeek, projectForExtraction, saveLearnedSites } from '@cq/db/pipeline';
import type postgres from 'postgres';
import { NORTHLIGHT, PEOPLE, type ProjectSpec, type PromptSpec, type WorkspaceSpec } from './data';
import { writeWorkspace, type SeedSummary } from './seed';
import {
  SPEC_CLIENTS,
  SPEC_LEARNED_SITES,
  SPEC_NOISE,
  SPEC_WEEKS,
  specChecks,
  specExtractor,
  type SpecBrandRef,
  type SpecClient,
} from './spec';

/*
 * `pnpm seed:spec` (step 08 section 8, instruction 1; step 11 section 8, instruction 1): writes
 * section 5's fixtures into the workspaces `pnpm seed` made, then computes their weeks with the
 * metric layer, as the metrics job does. Every fixture answer is stored like a collected one (a
 * task, the answer, its link to the check and the project's extraction), so each number opens its
 * answers (F2-17), and a change to a project's brands or ignore list recomputes them (F4-07). Local
 * only.
 */

type Tx = postgres.TransactionSql;

/** Rows for `jsonb_to_recordset`: plain JSON, whatever the TypeScript shapes inside them. */
const asJson = (tx: Tx, rows: readonly object[]) => tx.json(rows as unknown as postgres.JSONValue);

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
/** Marks the fixture's tasks and extractions, so a second run finds and replaces them. */
export const SPEC_TASK_PREFIX = 'spec.';
export const SPEC_EXTRACTOR = 'spec-08';

/** The workspace that holds the fixtures: its name and its Owner, as `pnpm seed` writes them. */
export interface SpecWorkspace {
  readonly name: string;
  readonly ownerEmail: string;
}

export const NORTHLIGHT_WORKSPACE: SpecWorkspace = {
  name: NORTHLIGHT.name,
  ownerEmail: PEOPLE[NORTHLIGHT.owner].email,
};

export interface SpecClientSummary {
  readonly project: string;
  readonly projectId: string;
  readonly checks: number;
  readonly answers: number;
  readonly metricRows: number;
}

/** When a check of this week runs: its project's slot (F2-06), so the fixture looks like tracking. */
export function specScheduledFor(projectId: string, week: string): Date {
  return new Date(Date.parse(`${week}T00:00:00Z`) + weeklySlotOf(projectId) * HOUR_MS);
}

async function workspaceId(tx: Tx, workspace: SpecWorkspace): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    select w.id
    from public.workspaces w
    join public.members m on m.workspace_id = w.id and m.role = 'owner'
    join auth.users u on u.id = m.user_id
    where w.name = ${workspace.name} and lower(u.email) = ${workspace.ownerEmail.toLowerCase()}
    order by w.created_at desc
    limit 1`;
  if (!row)
    throw new Error(
      `No "${workspace.name}" workspace owned by ${workspace.ownerEmail}: run pnpm seed first.`,
    );
  return row.id;
}

/** Removes a project's fixture weeks: their checks, links, answers, tasks, extractions and requests. */
async function clearSpecWeeks(tx: Tx, projectId: string): Promise<void> {
  const from = `${SPEC_WEEKS[0]}T00:00:00Z`;
  const to = new Date(
    Date.parse(`${SPEC_WEEKS[SPEC_WEEKS.length - 1]}T00:00:00Z`) + 7 * 24 * HOUR_MS,
  ).toISOString();
  const linked = await tx<{ answer_id: string | null; task_id: string }[]>`
    select l.answer_id, l.task_id
    from public.answer_links l
    join public.checks c on c.id = l.check_id
    where c.project_id = ${projectId} and c.scheduled_for >= ${from} and c.scheduled_for < ${to}`;
  const answers = linked.flatMap((link) => (link.answer_id ? [link.answer_id] : []));
  const tasks = linked.map((link) => link.task_id);
  await tx`delete from public.extractions where answer_id = any(${tx.array(answers)}::uuid[])`;
  await tx`delete from public.checks
           where project_id = ${projectId} and scheduled_for >= ${from} and scheduled_for < ${to}`;
  await tx`delete from public.answers a
           where a.id = any(${tx.array(answers)}::uuid[])
             and not exists (select 1 from public.answer_links l where l.answer_id = a.id)`;
  await tx`delete from public.tasks t
           where t.id = any(${tx.array(tasks)}::uuid[]) and t.unique_key like ${`${SPEC_TASK_PREFIX}%`}
             and not exists (select 1 from public.answer_links l where l.task_id = t.id)
             and not exists (select 1 from public.answers a where a.task_id = t.id)`;
}

/** Writes one client's fixture and computes its two weeks; returns what was written. */
export async function writeSpecClient(
  tx: Tx,
  workspace: string,
  client: SpecClient,
  now: Date,
): Promise<SpecClientSummary> {
  const spec: ProjectSpec =
    NORTHLIGHT.projects.find((project) => project.brandName === client.project) ??
    ((): never => {
      throw new Error(`No ${client.project} in the seed`);
    })();
  const [project] = await tx<{ id: string; market: Market }[]>`
    select id, market from public.projects
    where workspace_id = ${workspace} and brand_name = ${client.project} and kind = 'tracking'
    order by created_at
    limit 1`;
  if (!project) throw new Error(`No ${client.project} project in the workspace: run pnpm seed first.`);
  const prompts = await tx<{ id: string; text: string; language: Language; country: Market }[]>`
    select id, text, language, country from public.prompts
    where project_id = ${project.id} and superseded_at is null`;
  const brands = await tx<{ id: string; name: string; role: 'client' | 'rival' }[]>`
    select id, name, role from public.brands where project_id = ${project.id} and parent_brand_id is null`;
  const byName = new Map(brands.map((brand) => [brand.name, brand]));
  const ref = (name: string, role: 'client' | 'rival', domains: readonly string[]): SpecBrandRef => {
    const row = byName.get(name);
    if (!row || row.role !== role) throw new Error(`${client.project}: no ${role} brand ${name}`);
    return { id: row.id, name, role, domains };
  };
  const refs = [
    ref(spec.client.name, 'client', spec.domains),
    ...spec.rivals.map((rival) => ref(rival.name, 'rival', rival.domains ?? [])),
  ];
  const promptRows = new Map(prompts.map((prompt) => [prompt.text, prompt]));

  await clearSpecWeeks(tx, project.id);
  // The names its agency took off the queue, then the extractor the workers would build from all this.
  if (client.setAside)
    await tx`
      insert into public.ignored_names (workspace_id, project_id, name, reason)
      select ${workspace}, ${project.id}, name, 'not_tracked'
      from unnest(${tx.array([...client.setAside])}::text[]) as name
      on conflict do nothing`;
  await saveLearnedSites(tx, SPEC_LEARNED_SITES, SPEC_EXTRACTOR, now);
  const known = await projectForExtraction(tx, project.id);
  if (!known) throw new Error(`${client.project}: the project cannot be read`);
  const checks = specChecks(client, spec, refs, specExtractor(known));
  const checkRows = [];
  const taskRows = [];
  const answerRows = [];
  const linkRows = [];
  const extractionRows = [];
  for (const check of checks) {
    const prompt = promptRows.get(check.prompt);
    if (!prompt) throw new Error(`${client.project}: the prompt "${check.prompt}" is not in the database`);
    const scheduled = specScheduledFor(project.id, check.week);
    const checkId = randomUUID();
    checkRows.push({
      id: checkId,
      workspace_id: workspace,
      project_id: project.id,
      prompt_version_id: prompt.id,
      scheduled_for: scheduled.toISOString(),
      closed_at: new Date(scheduled.getTime() + 2 * HOUR_MS).toISOString(),
      runs: check.answers.length,
    });
    for (const answer of check.answers) {
      const request = {
        engine: answer.engine,
        prompt_text: prompt.text,
        location_code: MARKET_LOCATION_CODES[prompt.country],
        language_code: providerLanguageCode(prompt.language),
        device: TRACKING_DEVICE,
      } as const;
      const cache = cacheKey(request, scheduled);
      const taskId = randomUUID();
      const answerId = randomUUID();
      const posted = new Date(scheduled.getTime() + (answer.run - 1) * 20 * MINUTE_MS);
      const captured = new Date(posted.getTime() + 6 * MINUTE_MS).toISOString();
      taskRows.push({
        id: taskId,
        // The project's own task: answers are shared by cache key in tracking (SP-16), but a fixture
        // must not meet another project's in the same hour.
        unique_key: `${SPEC_TASK_PREFIX}${project.id}.${cache}.r${answer.run}`,
        engine: answer.engine,
        run_index: answer.run,
        cache_key: cache,
        prompt_text: prompt.text,
        location_code: request.location_code,
        language_code: request.language_code,
        device: request.device,
        posted_at: posted.toISOString(),
        fetched_at: captured,
      });
      answerRows.push({
        id: answerId,
        task_id: taskId,
        engine: answer.engine,
        model_label: answer.modelLabel,
        location_code: request.location_code,
        language_code: request.language_code,
        device: request.device,
        captured_at: captured,
        prompt_text: prompt.text,
        cache_key: cache,
        run_index: answer.run,
        status: answer.status,
        markdown: answer.markdown,
        citations: answer.citations,
        raw_object_key: `spec/${project.id}/${check.week}/${taskId}.json`,
        raw_bytes: Math.max(1, Buffer.byteLength(answer.markdown)),
      });
      linkRows.push({
        workspace_id: workspace,
        project_id: project.id,
        prompt_version_id: prompt.id,
        check_id: checkId,
        engine: answer.engine,
        run_index: answer.run,
        cache_key: cache,
        task_id: taskId,
        answer_id: answerId,
        answered_at: captured,
      });
      if (answer.extraction)
        extractionRows.push({
          workspace_id: workspace,
          project_id: project.id,
          answer_id: answerId,
          ...answer.extraction,
          extracted_at: captured,
        });
    }
  }

  await tx`
    insert into public.checks (id, workspace_id, project_id, prompt_version_id, scheduled_for, posted_at, closed_at,
                               status, runs_expected, runs_returned)
    select r.id, r.workspace_id, r.project_id, r.prompt_version_id, r.scheduled_for, r.scheduled_for, r.closed_at,
           'complete', r.runs, r.runs
    from jsonb_to_recordset(${asJson(tx, checkRows)}) as r(
      id uuid, workspace_id uuid, project_id uuid, prompt_version_id uuid, scheduled_for timestamptz,
      closed_at timestamptz, runs smallint)`;
  await tx`
    insert into public.tasks (id, unique_key, engine, queue, run_index, attempt, cache_key, prompt_text,
                              location_code, language_code, device, state, posted_at, pingback_at, fetched_at,
                              fetch_count, status_code, status_message)
    select r.id, r.unique_key, r.engine::public.engine, 'standard', r.run_index, 1, r.cache_key, r.prompt_text,
           r.location_code, r.language_code, r.device, 'collected', r.posted_at, r.fetched_at, r.fetched_at,
           1, 20000, 'Ok.'
    from jsonb_to_recordset(${asJson(tx, taskRows)}) as r(
      id uuid, unique_key text, engine text, run_index smallint, cache_key text, prompt_text text,
      location_code integer, language_code text, device text, posted_at timestamptz, fetched_at timestamptz)`;
  await tx`
    insert into public.answers (id, task_id, provider, engine, model_label, location_code, language_code, device,
                                captured_at, prompt_text, cache_key, run_index, status, status_code, markdown,
                                citations, raw_object_key, raw_bytes)
    select r.id, r.task_id, 'dataforseo', r.engine::public.engine, r.model_label, r.location_code, r.language_code,
           r.device, r.captured_at, r.prompt_text, r.cache_key, r.run_index, r.status::public.answer_status, 20000,
           r.markdown, r.citations, r.raw_object_key, r.raw_bytes
    from jsonb_to_recordset(${asJson(tx, answerRows)}) as r(
      id uuid, task_id uuid, engine text, model_label text, location_code integer, language_code text,
      device text, captured_at timestamptz, prompt_text text, cache_key text, run_index smallint, status text,
      markdown text, citations jsonb, raw_object_key text, raw_bytes integer)`;
  await tx`
    insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, engine, run_index,
                                     cache_key, task_id, answer_id, answered_at)
    select r.workspace_id, r.project_id, r.prompt_version_id, r.check_id, r.engine::public.engine, r.run_index,
           r.cache_key, r.task_id, r.answer_id, r.answered_at
    from jsonb_to_recordset(${asJson(tx, linkRows)}) as r(
      workspace_id uuid, project_id uuid, prompt_version_id uuid, check_id uuid, engine text,
      run_index smallint, cache_key text, task_id uuid, answer_id uuid, answered_at timestamptz)`;
  await tx`
    insert into public.extractions (workspace_id, project_id, answer_id, extractor_version, status, brands,
                                    review, new_brands, claims, citations, domains, no_sources, cited_not_named,
                                    named_not_cited, llm, facts_hash, extracted_at)
    select r.workspace_id, r.project_id, r.answer_id, ${SPEC_EXTRACTOR}, 'complete', r.brands, r.review,
           r.new_brands, r.claims, r.citations, r.domains, r.no_sources, r.cited_not_named, r.named_not_cited,
           r.llm, r.facts_hash, r.extracted_at
    from jsonb_to_recordset(${asJson(tx, extractionRows)}) as r(
      workspace_id uuid, project_id uuid, answer_id uuid, brands jsonb, review jsonb, new_brands jsonb,
      claims jsonb, citations jsonb, domains jsonb, no_sources boolean, cited_not_named boolean,
      named_not_cited boolean, llm jsonb, facts_hash text, extracted_at timestamptz)`;

  // The weeks, oldest first so the second one's verdicts read the first, with the fixture's σ.
  let metricRows = 0;
  for (const week of SPEC_WEEKS)
    metricRows += (await computeMetricWeek(tx, project.id, week, now, SPEC_NOISE)).rows;
  // The names and extractions above, and the seed's brands, filed requests to extract these answers
  // again and to compute these weeks. Nothing would change but the verdicts, computed without σ.
  await tx`delete from public.extraction_recomputes where project_id = ${project.id} and started_at is null`;
  await tx`delete from public.metric_requests
           where project_id = ${project.id} and week = any(${tx.array([...SPEC_WEEKS])}::date[])
             and started_at is null`;
  return {
    project: client.project,
    projectId: project.id,
    checks: checkRows.length,
    answers: answerRows.length,
    metricRows,
  };
}

// The Growth-sized project for the cost check (section 7) --------------------------------------------

const SEGMENTS = [
  'small businesses',
  'freelancers',
  'retail shops',
  'restaurants',
  'clinics',
  'startups',
  'manufacturers',
  'exporters',
  'CA firms',
  'schools',
  'NGOs',
  'online sellers',
  'wholesalers',
  'pharmacies',
  'logistics firms',
  'real estate agents',
  'salons',
  'gyms',
  'architects',
  'consultants',
  'travel agencies',
  'hotels',
  'coaching centres',
  'kirana stores',
  'garment makers',
  'IT services firms',
  'event planners',
  'dairy farms',
  'printing presses',
  'car dealers',
] as const;

const PATTERNS: readonly (readonly [(segment: string) => string, PromptSpec['intent']])[] = [
  [(segment) => `best accounting software for ${segment} in India`, 'discovery'],
  [(segment) => `GST billing app for ${segment}`, 'problem'],
  [(segment) => `cheapest invoicing tool for ${segment}`, 'price'],
  [(segment) => `how do ${segment} track their expenses`, 'problem'],
  [(segment) => `accounting software with Tally import for ${segment}`, 'problem'],
  [(segment) => `which payroll tool suits ${segment}`, 'comparison'],
  [(segment) => `inventory and billing software for ${segment}`, 'discovery'],
  [(segment) => `simple bookkeeping app for ${segment}`, 'discovery'],
  [(segment) => `cloud accounting with bank sync for ${segment}`, 'comparison'],
  [(segment) => `tax filing software for ${segment} under ₹500 a month`, 'price'],
];

/**
 * A Growth agency with one Growth-sized project: 300 prompts, 30 of them daily (step 08 section 7's
 * cost check, which the internal console's planned volume shows). Fictional, like the rest.
 */
export function growthSizingWorkspace(): WorkspaceSpec {
  const prompts = PATTERNS.flatMap(([text, intent], pattern) =>
    SEGMENTS.map((segment): PromptSpec => ({
      text: text(segment),
      intent,
      language: 'en',
      schedule: pattern === 0 ? 'daily' : 'weekly',
    })),
  );
  return {
    type: 'agency',
    name: 'Fernhill Growth Partners',
    billingCountry: 'IN',
    plan: 'growth',
    owner: 'priya',
    members: [],
    pendingInvites: [],
    projects: [
      {
        brandName: 'Ledgerline',
        market: 'IN',
        language: 'en',
        domains: ['ledgerline.in'],
        client: { name: 'Ledgerline', aliases: ['Ledgerline'] },
        rivals: [
          { name: 'Bookwise', aliases: ['Bookwise'], domains: ['bookwise.in'] },
          { name: 'Taxly', aliases: ['Taxly'], domains: ['taxly.app'] },
        ],
        facts: [],
        prompts,
        source: 'user',
      },
    ],
  };
}

/** Replaces the Growth sizing workspace: deleted with everything in it, then written again. */
export async function writeGrowthSizing(tx: Tx, ownerId: string): Promise<SeedSummary> {
  const spec = growthSizingWorkspace();
  await tx`
    delete from public.workspaces
    where name = ${spec.name}
      and id in (select workspace_id from public.members where role = 'owner' and user_id = ${ownerId})`;
  const summary: SeedSummary = {
    workspaces: 0,
    projects: 0,
    brands: 0,
    aliases: 0,
    facts: 0,
    prompts: 0,
    people: 0,
    reports: [],
  };
  const people = Object.fromEntries(Object.keys(PEOPLE).map((key) => [key, ownerId])) as Parameters<
    typeof writeWorkspace
  >[1];
  await writeWorkspace(tx, people, spec, summary);
  return summary;
}

export interface SpecSeedSummary {
  readonly clients: readonly SpecClientSummary[];
  readonly growth: SeedSummary;
}

/** `pnpm seed:spec`: every fixture in one transaction. */
export async function writeSpecSeed(sql: postgres.Sql, now: Date): Promise<SpecSeedSummary> {
  return sql.begin(async (tx) => {
    const workspace = await workspaceId(tx, NORTHLIGHT_WORKSPACE);
    const clients: SpecClientSummary[] = [];
    for (const client of SPEC_CLIENTS) clients.push(await writeSpecClient(tx, workspace, client, now));
    const [owner] = await tx<{ id: string }[]>`
      select id from auth.users where lower(email) = ${NORTHLIGHT_WORKSPACE.ownerEmail.toLowerCase()}`;
    if (!owner) throw new Error(`No ${NORTHLIGHT_WORKSPACE.ownerEmail} account: run pnpm seed first.`);
    const growth = await writeGrowthSizing(tx, owner.id);
    return { clients, growth };
  });
}
