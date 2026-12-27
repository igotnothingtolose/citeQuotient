import { randomUUID } from 'node:crypto';
import { cacheKey, providerLanguageCode } from '@cq/adapters';
import { MARKET_LOCATION_CODES, suggestsWon, TRACKING_DEVICE, type Language, type Market } from '@cq/core';
import { computeMetricWeek, evidenceFor, metricProject } from '@cq/db/pipeline';
import type postgres from 'postgres';
import type { PersonKey, ProjectSpec, WorkspaceSpec } from './data';
import { emptySummary, writeWorkspace } from './seed';
import { SPEC_NOISE, type SpecBrandRef, type SpecCheck } from './spec';
import type { FixPlan } from './spec-sources';

/*
 * How `pnpm seed:spec` stores a fixture's checks: every answer like a collected one (a task, the
 * answer, its link to the check and the project's extraction), so each number opens its answers
 * (F2-17), and its weeks computed with the metric layer, as the metrics job does. Local only.
 */

export type Tx = postgres.TransactionSql;

/** Rows for `jsonb_to_recordset`: plain JSON, whatever the TypeScript shapes inside them. */
const asJson = (tx: Tx, rows: readonly object[]) => tx.json(rows as unknown as postgres.JSONValue);

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
/** What DataForSEO answers with: a result, or its own error. */
const STATUS_CODES = { ok: 20_000, error: 50_000 } as const;
/** Marks the fixtures' tasks and extractions, so a second run finds and replaces them. */
export const SPEC_TASK_PREFIX = 'spec.';
export const SPEC_EXTRACTOR = 'spec-08';

/** A seeded project as its fixture is written into it. */
export interface FixtureProject {
  readonly id: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly prompts: ReadonlyMap<
    string,
    { readonly id: string; readonly text: string; readonly language: Language; readonly country: Market }
  >;
  /** The client first, then its rivals in the seed's order. */
  readonly brands: readonly SpecBrandRef[];
}

export async function fixtureProject(
  tx: Tx,
  workspaceId: string,
  spec: ProjectSpec,
): Promise<FixtureProject> {
  const name = spec.brandName;
  const [project] = await tx<{ id: string }[]>`
    select id from public.projects
    where workspace_id = ${workspaceId} and brand_name = ${name} and kind = 'tracking'
    order by created_at
    limit 1`;
  if (!project) throw new Error(`No ${name} project in the workspace: run pnpm seed first.`);
  const prompts = await tx<{ id: string; text: string; language: Language; country: Market }[]>`
    select id, text, language, country from public.prompts
    where project_id = ${project.id} and superseded_at is null`;
  const brands = await tx<{ id: string; name: string; role: 'client' | 'rival' }[]>`
    select id, name, role from public.brands where project_id = ${project.id} and parent_brand_id is null`;
  const byName = new Map(brands.map((brand) => [brand.name, brand]));
  const ref = (brand: string, role: 'client' | 'rival', domains: readonly string[]): SpecBrandRef => {
    const row = byName.get(brand);
    if (!row || row.role !== role) throw new Error(`${name}: no ${role} brand ${brand}`);
    return { id: row.id, name: brand, role, domains };
  };
  return {
    id: project.id,
    workspaceId,
    name,
    prompts: new Map(prompts.map((prompt) => [prompt.text, prompt])),
    brands: [
      ref(spec.client.name, 'client', spec.domains),
      ...spec.rivals.map((rival) => ref(rival.name, 'rival', rival.domains ?? [])),
    ],
  };
}

/** The workspaces with a fixture's name that its Owner has. */
const theirs = (tx: Tx, people: Readonly<Record<PersonKey, string>>, { name, owner }: WorkspaceSpec) => tx`
  select w.id from public.workspaces w
  join public.members m on m.workspace_id = w.id and m.role = 'owner' and m.user_id = ${people[owner]}
  where w.name = ${name}`;

/**
 * A fixture's workspace of its own, written anew: the last run's is deleted with everything in it. The owner
 * acts for the rest of the transaction.
 */
export async function freshWorkspace(
  tx: Tx,
  people: Readonly<Record<PersonKey, string>>,
  workspace: WorkspaceSpec,
): Promise<string> {
  await tx`delete from public.workspaces where id in (${theirs(tx, people, workspace)})`;
  await writeWorkspace(tx, people, workspace, emptySummary());
  const [written] = await tx<{ id: string }[]>`${theirs(tx, people, workspace)}`;
  return written!.id;
}

/** One with stored answers, which belong to no workspace. Its project is as old as its first week. */
export async function freshFixture(
  tx: Tx,
  people: Readonly<Record<PersonKey, string>>,
  workspace: WorkspaceSpec,
  weeks: readonly string[],
): Promise<FixtureProject> {
  const old = await tx<{ id: string }[]>`
    select id from public.projects where workspace_id in (${theirs(tx, people, workspace)})`;
  for (const { id } of old) await clearSpecWeeks(tx, id, weeks);
  const workspaceId = await freshWorkspace(tx, people, workspace);
  const project = await fixtureProject(tx, workspaceId, workspace.projects[0]!);
  const since = new Date(Date.parse(`${weeks[0]}T00:00:00Z`) - 3 * DAY_MS);
  await tx`update public.projects set created_at = ${since} where id = ${project.id}`;
  return project;
}

/** Removes a project's fixture weeks: their checks, links, answers, tasks, extractions and requests. */
export async function clearSpecWeeks(tx: Tx, projectId: string, weeks: readonly string[]): Promise<void> {
  const from = `${weeks[0]}T00:00:00Z`;
  const to = new Date(Date.parse(`${weeks.at(-1)}T00:00:00Z`) + 7 * 24 * HOUR_MS).toISOString();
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

/** Stores the checks of a fixture, each complete, at the hour `scheduledFor` gives its week. */
export async function storeSpecChecks(
  tx: Tx,
  project: FixtureProject,
  checks: readonly SpecCheck[],
  scheduledFor: (week: string) => Date,
): Promise<{ readonly checks: number; readonly answers: number }> {
  const checkRows = [];
  const taskRows = [];
  const answerRows = [];
  const linkRows = [];
  const extractionRows = [];
  for (const check of checks) {
    const prompt = project.prompts.get(check.prompt);
    if (!prompt) throw new Error(`${project.name}: the prompt "${check.prompt}" is not in the database`);
    const scheduled = scheduledFor(check.week);
    const checkId = randomUUID();
    checkRows.push({
      id: checkId,
      workspace_id: project.workspaceId,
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
        status_code: STATUS_CODES[answer.status === 'error' ? 'error' : 'ok'],
        markdown: answer.markdown,
        citations: answer.citations,
        raw_object_key: `spec/${project.id}/${check.week}/${taskId}.json`,
        raw_bytes: Math.max(1, Buffer.byteLength(answer.markdown)),
      });
      linkRows.push({
        workspace_id: project.workspaceId,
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
          workspace_id: project.workspaceId,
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
           r.device, r.captured_at, r.prompt_text, r.cache_key, r.run_index, r.status::public.answer_status,
           r.status_code, r.markdown, r.citations, r.raw_object_key, r.raw_bytes
    from jsonb_to_recordset(${asJson(tx, answerRows)}) as r(
      id uuid, task_id uuid, engine text, model_label text, location_code integer, language_code text,
      device text, captured_at timestamptz, prompt_text text, cache_key text, run_index smallint, status text,
      status_code integer, markdown text, citations jsonb, raw_object_key text, raw_bytes integer)`;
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
  return { checks: checkRows.length, answers: answerRows.length };
}

/**
 * Computes a fixture's weeks, oldest first so each one's verdicts read those before, with the fixture's
 * σ. Returns the rows stored.
 */
export async function computeSpecWeeks(
  tx: Tx,
  projectId: string,
  weeks: readonly string[],
  now: Date,
): Promise<number> {
  let rows = 0;
  for (const week of weeks) rows += (await computeMetricWeek(tx, projectId, week, now, SPEC_NOISE)).rows;
  // The brands, names and extractions written filed requests to extract these answers again and to
  // compute these weeks. Nothing would change but the verdicts, computed without σ.
  await tx`delete from public.extraction_recomputes where project_id = ${projectId} and started_at is null`;
  await tx`delete from public.metric_requests
           where project_id = ${projectId} and week = any(${tx.array([...weeks])}::date[])
             and started_at is null`;
  return rows;
}

/** A fix of a fixture: the texts of its questions, and the cited page it is about. */
export interface StoredFix extends Omit<FixPlan, 'questions'> {
  readonly questions: readonly string[];
  readonly citedPage: string | null;
}

/** A fix as people and the site check leave it in the list, with its questions; returns its id. */
export async function storeFix(
  tx: Tx,
  project: FixtureProject,
  fix: StoredFix,
  owner: string,
): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    insert into public.fixes (workspace_id, project_id, type, title, page_url, source_page_id, finding,
                              finding_note, status, owner_role, due_on, created_by, created_at, done_at,
                              won_at, won_by, won_note)
    values (${project.workspaceId}, ${project.id}, ${fix.type}, ${fix.title},
            ${fix.page === null ? null : `https://${fix.page}`}, ${fix.citedPage},
            ${fix.finding?.[0] ?? null}, ${fix.finding?.[1] ?? null}, ${fix.status}, ${fix.ownerRole},
            ${fix.dueOn}, ${fix.finding === null ? owner : null}, ${fix.createdAt}, ${fix.doneAt},
            ${fix.won?.at ?? null}, ${fix.won ? owner : null}, ${fix.won?.note ?? null})
    returning id`;
  const targets = fix.questions.map((question) => project.prompts.get(question)!.id);
  await tx`
    insert into public.fix_targets (fix_id, prompt_id, project_id, workspace_id)
    select ${row!.id}, x.id, ${project.id}, ${project.workspaceId}
    from unnest(${tx.array(targets)}::uuid[]) as x(id)`;
  return row!.id;
}

/** The before and after of the fixes that were done, as the minute's job stores it for every project. */
export async function measureFixes(tx: Tx, projectId: string, now: Date): Promise<void> {
  const client = (await metricProject(tx, projectId))!.clientBrandId!;
  const done = await tx<{ id: string; done_at: Date; targets: { prompt_id: string; engines: null }[] }[]>`
    select f.id, f.done_at,
           (select jsonb_agg(jsonb_build_object('prompt_id', t.prompt_id, 'engines', t.engines))
            from public.fix_targets t where t.fix_id = f.id) as targets
    from public.fixes f where f.project_id = ${projectId} and f.done_at is not null`;
  for (const fix of done) {
    const evidence = await evidenceFor(tx, {
      projectId,
      clientBrandId: client,
      done: fix.done_at,
      targets: fix.targets,
      rho: SPEC_NOISE.rho,
    });
    await tx`
      update public.fixes set evidence = ${tx.json(evidence as unknown as postgres.JSONValue)},
                              evidence_at = ${now}, won_supported = ${suggestsWon(evidence)}
      where id = ${fix.id}`;
  }
}
