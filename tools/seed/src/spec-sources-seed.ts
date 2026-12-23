import { suggestsWon } from '@cq/core';
import {
  computeSources,
  evidenceFor,
  filePageChecks,
  metricProject,
  projectForExtraction,
  saveLearnedSites,
  type ClaimedSourceRequest,
  type StoredPage,
} from '@cq/db/pipeline';
import { NO_MODELS } from '@cq/worker/extract';
import {
  checkOwnSite,
  checkPage,
  pageKey,
  settledKeys,
  sourceProject,
  writeBrief,
  type PageStore,
  type SourceDeps,
} from '@cq/worker/sources';
import { type PersonKey } from './data';
import { emptySummary, writeWorkspace } from './seed';
import { SPEC_NOISE, specExtractor } from './spec';
import {
  DIRECTORY,
  DIRECTORY_READ,
  FIXES,
  OWN_ROBOTS,
  PAGES_CHECKED,
  QUESTIONS,
  SOURCES_LEARNED,
  SOURCES_NOW,
  SOURCES_PROJECT,
  SOURCES_WEEKS,
  SOURCES_WORKSPACE,
  pageCopy,
  sourceChecks,
  type FixPlan,
} from './spec-sources';
import {
  SPEC_EXTRACTOR,
  clearSpecWeeks,
  computeSpecWeeks,
  fixtureProject,
  storeSpecChecks,
  type FixtureProject,
  type Tx,
} from './spec-store';

/*
 * Step 12's part of `pnpm seed:spec` (section 8, instruction 1): the source-gaps demo in a workspace of
 * its own, replaced on every run. Its answers are counted, its pages read, its site checked, its briefs
 * written and its fixes measured by the workers' own functions, on the days the fixture gives them. The
 * pages come from memory: nothing is fetched, and no model is asked. Local only.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** Its checks run on Monday mornings, whatever hour its project's own slot would be. */
const checkedAt = (week: string): Date => new Date(Date.parse(`${week}T00:00:00Z`) + 6 * HOUR_MS);

export interface SourcesDemoSummary {
  readonly workspace: string;
  readonly workspaceId: string;
  readonly project: string;
  readonly projectId: string;
  readonly checks: number;
  readonly answers: number;
  /** Cited pages read, or tried. */
  readonly pages: number;
  readonly fixes: number;
}

export async function writeSourcesDemo(
  tx: Tx,
  people: Readonly<Record<PersonKey, string>>,
): Promise<SourcesDemoSummary> {
  const owner = people[SOURCES_WORKSPACE.owner];
  const project = await freshProject(tx, people, owner);
  await saveLearnedSites(tx, SOURCES_LEARNED, SPEC_EXTRACTOR, SOURCES_NOW);
  const known = await projectForExtraction(tx, project.id);
  if (!known) throw new Error(`${project.name}: the project cannot be read`);
  const stored = await storeSpecChecks(
    tx,
    project,
    sourceChecks(project.brands, specExtractor(known, SOURCES_LEARNED)),
    checkedAt,
  );
  await computeSpecWeeks(tx, project.id, SOURCES_WEEKS, SOURCES_NOW);

  // As the minute's job counts them, for a project that is tracked.
  await computeSources(tx, project.id, SOURCES_NOW, pageKey, SPEC_NOISE);
  // The directory was a gap until it listed Corvana, which is what its fix asked for.
  const [asked, listed] = DIRECTORY_READ;
  await askForPage(tx, project, DIRECTORY, asked);
  await doWork(tx, project, asked);
  const fromDirectory = (fix: FixPlan) => fix.page === DIRECTORY;
  for (const fix of FIXES.filter(fromDirectory)) await writeFix(tx, project, fix, owner);
  await askForPage(tx, project, DIRECTORY, listed);
  await doWork(tx, project, listed);
  // The schedule's pages, then the rest of the list and the month's check of the client's site.
  const searchedFor = settledKeys((await sourceProject(tx, project.id))!.key, false);
  await filePageChecks(
    tx,
    { projectId: project.id, workspaceId: project.workspaceId },
    searchedFor,
    PAGES_CHECKED,
  );
  await doWork(tx, project, PAGES_CHECKED);
  for (const fix of FIXES.filter((each) => !fromDirectory(each))) await writeFix(tx, project, fix, owner);
  await tx`
    insert into public.source_requests (workspace_id, project_id, kind, created_at)
    values (${project.workspaceId}, ${project.id}, 'site_check', ${PAGES_CHECKED})`;
  await doWork(tx, project, PAGES_CHECKED);
  await measure(tx, project.id);

  // From here on nobody checks it: a local worker leaves its days, its pages and its site as they are.
  await tx`update public.projects set status = 'paused' where id = ${project.id}`;
  const [counts] = await tx<{ pages: number; fixes: number }[]>`
    select (select count(*)::int from public.source_pages
            where project_id = ${project.id} and checked_at is not null) as pages,
           (select count(*)::int from public.fixes where project_id = ${project.id}) as fixes`;
  return {
    workspace: SOURCES_WORKSPACE.name,
    workspaceId: project.workspaceId,
    project: project.name,
    projectId: project.id,
    ...stored,
    pages: counts?.pages ?? 0,
    fixes: counts?.fixes ?? 0,
  };
}

/** The demo's workspace written anew, the last run's deleted with everything in it. */
async function freshProject(
  tx: Tx,
  people: Readonly<Record<PersonKey, string>>,
  owner: string,
): Promise<FixtureProject> {
  const { name } = SOURCES_WORKSPACE;
  const mine = () => tx`
    select w.id from public.workspaces w
    join public.members m on m.workspace_id = w.id and m.role = 'owner' and m.user_id = ${owner}
    where w.name = ${name}`;
  // Answers belong to no workspace, so they go first.
  const old = await tx<{ id: string }[]>`select id from public.projects where workspace_id in (${mine()})`;
  for (const { id } of old) await clearSpecWeeks(tx, id, SOURCES_WEEKS);
  await tx`delete from public.workspaces where id in (${mine()})`;
  await writeWorkspace(tx, people, SOURCES_WORKSPACE, emptySummary());
  const [workspace] = await tx<{ id: string }[]>`select id from public.workspaces where id in (${mine()})`;
  const project = await fixtureProject(tx, workspace!.id, SOURCES_PROJECT);
  const since = new Date(Date.parse(`${SOURCES_WEEKS[0]}T00:00:00Z`) - 3 * DAY_MS);
  await tx`update public.projects set created_at = ${since} where id = ${project.id}`;
  return project;
}

// What was asked of the worker, done on its day --------------------------------------------------------

async function askForPage(tx: Tx, project: FixtureProject, at: string, now: Date): Promise<void> {
  await tx`
    insert into public.source_requests (workspace_id, project_id, kind, page_id, created_at)
    values (${project.workspaceId}, ${project.id}, 'page_check', ${await pageId(tx, project.id, at)}, ${now})`;
}

async function pageId(tx: Tx, projectId: string, at: string): Promise<string> {
  const [page] = await tx<{ id: string }[]>`
    select id from public.source_pages where project_id = ${projectId} and page_key = ${pageKey(`https://${at}`)}`;
  if (!page) throw new Error(`${at} is not among the pages the demo's answers cite`);
  return page.id;
}

const WORK = { page_check: checkPage, site_check: checkOwnSite, brief: writeBrief } as const;

/** Does what this project asked for as the worker does, until nothing is left: a new fix asks for its brief. */
async function doWork(tx: Tx, { id: projectId }: FixtureProject, now: Date): Promise<void> {
  const deps = demoDeps(tx, now);
  const project = (await sourceProject(tx, projectId))!;
  for (;;) {
    const requests = await tx<
      Pick<ClaimedSourceRequest, 'id' | 'workspaceId' | 'kind' | 'pageId' | 'fixId' | 'createdAt'>[]
    >`
      with taken as (
        update public.source_requests set state = 'running', started_at = ${now}, attempts = 1
        where project_id = ${projectId} and state = 'pending'
        returning id, workspace_id, kind, page_id, fix_id, created_at)
      select id, workspace_id as "workspaceId", kind, page_id as "pageId", fix_id as "fixId",
             created_at as "createdAt"
      from taken order by created_at, id`;
    if (requests.length === 0) return;
    for (const request of requests)
      await WORK[request.kind](
        deps,
        { ...request, projectId, site: null, fresh: false, attempts: 1 },
        project,
        [],
      );
  }
}

/** The worker's own reach, cut down to the demo's pages. */
function demoDeps(tx: Tx, now: Date): SourceDeps {
  const log = { info: () => undefined, warn: (message: string) => fail(message) };
  return {
    db: tx,
    fetcher: {
      store: demoPages,
      userAgent: 'CiteQuotient demo data',
      contentParsing: null,
      contentParsingPaused: () => Promise.resolve(true),
      now: () => now,
      log,
      allowAddress: () => false,
    },
    resolve: () => Promise.resolve('resolves'),
    models: NO_MODELS,
    now: () => now,
    log,
  };
}

function fail(message: string): never {
  throw new Error(`the demo's pages: ${message}`);
}

/**
 * The page fetcher's store with a copy of every address: the demo's page, or "not found". So the
 * fetcher never has anything to fetch, and says so if it tries.
 */
const demoPages: PageStore = {
  cachedPage: (url, now) => Promise.resolve(storedCopy(url, now)),
  cachedRobots: () => Promise.resolve({ body: OWN_ROBOTS, http_status: 200 }),
  recordPageUsage: () => Promise.resolve(),
  savePage: ({ url }) => fail(`${url} was fetched`),
  logFetch: ({ url }) => fail(`${url} was fetched`),
  saveRobots: (origin) => fail(`${origin}/robots.txt was fetched`),
};

function storedCopy(url: string, now: Date): StoredPage {
  const copy = pageCopy(url, now);
  return {
    id: url,
    normalized_url: url,
    url,
    final_url: url,
    method: 'own',
    status: copy?.status ?? 'not_checked',
    reason: copy ? copy.reason : 'not_found',
    http_status: copy ? 200 : 404,
    content_type: 'text/html',
    title: copy?.title ?? null,
    text: copy?.text ?? null,
    other_text: copy?.otherText ?? null,
    last_modified: copy?.lastModified ?? null,
    json_ld: copy?.jsonLd ?? [],
    truncated: false,
    bytes: 0,
    elapsed_ms: 0,
    cost_micros: 0,
    fetched_at: now.toISOString(),
    expires_at: new Date(now.getTime() + DAY_MS).toISOString(),
  };
}

// The fix list ----------------------------------------------------------------------------------------

/** A fix as people and the site check leave it in the list, with its questions and its brief. */
async function writeFix(tx: Tx, project: FixtureProject, fix: FixPlan, owner: string): Promise<void> {
  const cited = fix.finding === null && fix.type === 'get_listed' ? fix.page : null;
  const [row] = await tx<{ id: string }[]>`
    insert into public.fixes (workspace_id, project_id, type, title, page_url, source_page_id, finding,
                              finding_note, status, owner_role, due_on, created_by, created_at, done_at,
                              won_at, won_by, won_note)
    values (${project.workspaceId}, ${project.id}, ${fix.type}, ${fix.title},
            ${fix.page === null ? null : `https://${fix.page}`},
            ${cited === null ? null : await pageId(tx, project.id, cited)},
            ${fix.finding?.[0] ?? null}, ${fix.finding?.[1] ?? null}, ${fix.status}, ${fix.ownerRole},
            ${fix.dueOn}, ${fix.finding === null ? owner : null}, ${fix.createdAt}, ${fix.doneAt},
            ${fix.won?.at ?? null}, ${fix.won ? owner : null}, ${fix.won?.note ?? null})
    returning id`;
  const targets = fix.questions.map((question) => project.prompts.get(QUESTIONS[question]!.text)!.id);
  await tx`
    insert into public.fix_targets (fix_id, prompt_id, project_id, workspace_id)
    select ${row!.id}, x.id, ${project.id}, ${project.workspaceId}
    from unnest(${tx.array(targets)}::uuid[]) as x(id)`;
  await tx`
    insert into public.source_requests (workspace_id, project_id, kind, fix_id, created_at)
    values (${project.workspaceId}, ${project.id}, 'brief', ${row!.id}, ${fix.createdAt})`;
  await doWork(tx, project, new Date(fix.createdAt));
}

/** The before and after of the fixes that were done, as the minute's job stores it for every project. */
async function measure(tx: Tx, projectId: string): Promise<void> {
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
      update public.fixes set evidence = ${tx.json(evidence as unknown as Parameters<Tx['json']>[0])},
                              evidence_at = ${SOURCES_NOW}, won_supported = ${suggestsWon(evidence)}
      where id = ${fix.id}`;
  }
}
