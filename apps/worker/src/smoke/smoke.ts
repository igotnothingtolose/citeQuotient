import { PRICE_MICROS } from '@cq/adapters';
import {
  ANSWER_STATUSES,
  ENGINES,
  MARKET_LOCATION_CODES,
  RUNS_PER_CHECK,
  type AnswerStatus,
  type Engine,
} from '@cq/core';
import { atomic, openCheck, requestRuns, type Db, type RunRequest } from '@cq/db/pipeline';
import type { TransactionSql } from 'postgres';

/*
 * `pnpm pipeline:smoke` (step 04, testing instructions 2 to 4): a small live collection, asked of
 * the running worker and watched to the end. Two workspaces of a founder ask the same 2 prompts in
 * the same hour, on every engine, 3 runs each, on the standard queue: 24 DataForSEO tasks (about
 * $0.03) that serve 48 links, one set of tasks for both (section 4.6). This command never calls
 * DataForSEO: it writes the runs to the database, and the worker posts them on its next submit
 * round, every 30 seconds, then collects them through pingbacks, the sweeper or the error log.
 */

export const SMOKE_WORKSPACES = ['Pipeline smoke A', 'Pipeline smoke B'] as const;
export const SMOKE_PROJECT = 'Pipeline smoke';
export const SMOKE_MARKET = 'IN';

/** Two of the stored prompts (A01, B01), so the live answers can be set beside the 4 December ones. */
export const SMOKE_PROMPTS = [
  'best marketing agency in noida',
  'best crm software for small business in india',
] as const;

/** DataForSEO tasks one smoke posts: the two workspaces share them. */
export const SMOKE_TASKS = SMOKE_PROMPTS.length * ENGINES.length * RUNS_PER_CHECK;

/** What those tasks cost at the standard queue's list price: $0.0288. */
export const SMOKE_COST_MICROS =
  SMOKE_PROMPTS.length *
  RUNS_PER_CHECK *
  ENGINES.reduce((sum, engine) => sum + PRICE_MICROS.standard[engine], 0);

export interface SmokePrompt {
  readonly promptVersionId: string;
  readonly text: string;
}

export interface SmokeProject {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly prompts: readonly SmokePrompt[];
}

/** The founder whose address is given: the smoke workspaces belong to a founder, never a customer. */
export async function founderId(db: Db, email: string): Promise<string | null> {
  const [row] = await db<{ id: string }[]>`
    select u.id from auth.users u join public.platform_admins a on a.user_id = u.id
    where lower(u.email) = ${email.trim().toLowerCase()}`;
  return row?.id ?? null;
}

/**
 * Works as the founder, as the seed writes its workspaces: a workspace gets its Owner, and the audit log
 * names them. Only for this transaction.
 */
export async function asFounder<T>(
  db: Db,
  ownerId: string,
  work: (tx: TransactionSql) => Promise<T>,
): Promise<T> {
  return atomic(db, async (tx) => {
    const claims = JSON.stringify({ sub: ownerId, role: 'authenticated' });
    await tx`select set_config('request.jwt.claims', ${claims}, true)`;
    const result = await work(tx);
    await tx`select set_config('request.jwt.claims', '', true)`;
    return result;
  });
}

/** Finds the founder's own workspace and project of these names, or makes them. */
export async function ownProject(
  tx: Db,
  ownerId: string,
  names: { readonly workspace: string; readonly project: string },
): Promise<{ readonly workspaceId: string; readonly projectId: string; readonly isNew: boolean }> {
  const [found] = await tx<{ id: string }[]>`
    select w.id from public.workspaces w
    join public.members m on m.workspace_id = w.id and m.role = 'owner' and m.user_id = ${ownerId}
    where w.name = ${names.workspace} and w.status = 'active'
    order by w.created_at limit 1`;
  let workspaceId = found?.id;
  if (!workspaceId) {
    const [created] = await tx<{ id: string }[]>`
      select id from public.create_workspace('agency', ${names.workspace}, ${SMOKE_MARKET})`;
    workspaceId = created!.id;
  }
  // Plans bind every new project and prompt (step 07); the smoke's workspaces are the founders' own.
  await tx`update public.workspaces set plan_id = 'starter', plan_started_at = now()
           where id = ${workspaceId} and plan_id is null`;
  const [project] = await tx<{ id: string }[]>`
    select id from public.projects
    where workspace_id = ${workspaceId} and brand_name = ${names.project} and status = 'active'
    order by created_at limit 1`;
  if (project) return { workspaceId, projectId: project.id, isNew: false };
  const [added] = await tx<{ id: string }[]>`
    insert into public.projects (workspace_id, brand_name, market, language)
    values (${workspaceId}, ${names.project}, ${SMOKE_MARKET}, 'en')
    returning id`;
  return { workspaceId, projectId: added!.id, isNew: true };
}

/** Finds the founder's two smoke workspaces, or makes them: one project and the 2 prompts each. */
export async function prepareSmoke(db: Db, ownerId: string): Promise<SmokeProject[]> {
  return asFounder(db, ownerId, async (tx) => {
    const projects: SmokeProject[] = [];
    for (const name of SMOKE_WORKSPACES) {
      const { workspaceId, projectId } = await ownProject(tx, ownerId, {
        workspace: name,
        project: SMOKE_PROJECT,
      });
      const prompts: SmokePrompt[] = [];
      for (const text of SMOKE_PROMPTS) {
        const [prompt] = await tx<{ id: string }[]>`
          select id from public.prompts
          where project_id = ${projectId} and text = ${text} and superseded_at is null
          order by created_at limit 1`;
        const promptVersionId =
          prompt?.id ??
          (
            await tx<{ id: string }[]>`
              insert into public.prompts (workspace_id, project_id, text, intent, language, country)
              values (${workspaceId}, ${projectId}, ${text}, 'discovery', 'en', ${SMOKE_MARKET})
              returning id`
          )[0]!.id;
        prompts.push({ promptVersionId, text });
      }
      projects.push({ workspaceId, projectId, prompts });
    }
    return projects;
  });
}

export interface SmokeRun {
  readonly startedAt: Date;
  readonly checkIds: readonly string[];
  readonly taskIds: readonly string[];
  /** Tasks this smoke created; the rest were asked for earlier in the hour, and are shared. */
  readonly newTasks: number;
  readonly links: number;
}

/** Opens a check per workspace and prompt, and asks for every run: 4 engines x 3 runs each. */
export async function startSmoke(db: Db, projects: readonly SmokeProject[], now: Date): Promise<SmokeRun> {
  return atomic(db, async (tx) => {
    const checkIds: string[] = [];
    const taskIds = new Set<string>();
    let newTasks = 0;
    let links = 0;
    for (const project of projects) {
      for (const prompt of project.prompts) {
        const checkId = await openCheck(tx, {
          workspaceId: project.workspaceId,
          projectId: project.projectId,
          promptVersionId: prompt.promptVersionId,
          scheduledFor: now,
          runsExpected: ENGINES.length * RUNS_PER_CHECK,
        });
        checkIds.push(checkId);
        const runs: RunRequest[] = ENGINES.flatMap((engine) =>
          Array.from({ length: RUNS_PER_CHECK }, (_, index) => ({
            workspaceId: project.workspaceId,
            projectId: project.projectId,
            promptVersionId: prompt.promptVersionId,
            checkId,
            runIndex: index + 1,
            queue: 'standard' as const,
            request: {
              engine,
              prompt_text: prompt.text,
              location_code: MARKET_LOCATION_CODES[SMOKE_MARKET],
              language_code: 'en',
              device: 'desktop' as const,
            },
            at: now,
          })),
        );
        for (const linked of await requestRuns(tx, runs, now)) {
          taskIds.add(linked.taskId);
          if (linked.newTask) newTasks += 1;
          links += 1;
        }
      }
    }
    return { startedAt: now, checkIds, taskIds: [...taskIds], newTasks, links };
  });
}

type TaskState = 'pending' | 'posting' | 'posted' | 'collected' | 'failed';

export interface EngineResult {
  readonly answers: number;
  readonly statuses: Readonly<Record<AnswerStatus, number>>;
  /** Model labels and how many answers carry each (SP-36). */
  readonly models: Readonly<Record<string, number>>;
}

export interface SmokeStatus {
  readonly checks: { readonly complete: number; readonly partial: number; readonly open: number };
  readonly tasks: Readonly<Record<TaskState, number>>;
  /** Collected tasks whose pingback arrived; the others were fetched by the sweeper or the error log. */
  readonly pingbacks: number;
  readonly costMicros: number;
  readonly links: { readonly total: number; readonly answered: number };
  readonly engines: Readonly<Record<Engine, EngineResult>>;
  /** Two raw files to open in R2, each with the time its answer row was written. */
  readonly samples: readonly { readonly key: string; readonly answerStoredAt: Date }[];
}

export async function smokeStatus(db: Db, run: SmokeRun): Promise<SmokeStatus> {
  const checkIds = db.array([...run.checkIds]);
  const taskIds = db.array([...run.taskIds]);
  const checkRows = await db<{ status: 'open' | 'complete' | 'partial'; n: number }[]>`
    select status, count(*)::int as n from public.checks where id = any(${checkIds}::uuid[]) group by status`;
  const taskRows = await db<{ state: TaskState; n: number; pingbacks: number; cost: number }[]>`
    select state, count(*)::int as n, count(pingback_at) filter (where state = 'collected')::int as pingbacks,
           coalesce(sum(cost_micros), 0)::float8 as cost
    from public.tasks where id = any(${taskIds}::uuid[]) group by state`;
  const [linkRow] = await db<{ total: number; answered: number }[]>`
    select count(*)::int as total, count(answer_id)::int as answered
    from public.answer_links where check_id = any(${checkIds}::uuid[])`;
  const answerRows = await db<{ engine: Engine; status: AnswerStatus; model: string | null; n: number }[]>`
    select engine, status, model_label as model, count(*)::int as n
    from public.answers where task_id = any(${taskIds}::uuid[]) group by engine, status, model_label`;
  const samples = await db<{ key: string; answerStoredAt: Date }[]>`
    select raw_object_key as key, created_at as "answerStoredAt"
    from public.answers where task_id = any(${taskIds}::uuid[]) order by created_at, id limit 2`;

  const checks = { complete: 0, partial: 0, open: 0 };
  for (const row of checkRows) checks[row.status] = row.n;
  const tasks: Record<TaskState, number> = { pending: 0, posting: 0, posted: 0, collected: 0, failed: 0 };
  let pingbacks = 0;
  let costMicros = 0;
  for (const row of taskRows) {
    tasks[row.state] = row.n;
    pingbacks += row.pingbacks;
    costMicros += row.cost;
  }
  const engines = Object.fromEntries(
    ENGINES.map((engine) => {
      const rows = answerRows.filter((row) => row.engine === engine);
      const statuses = Object.fromEntries(ANSWER_STATUSES.map((status) => [status, 0])) as Record<
        AnswerStatus,
        number
      >;
      const models: Record<string, number> = {};
      for (const row of rows) {
        statuses[row.status] += row.n;
        const model = row.model ?? 'no label';
        models[model] = (models[model] ?? 0) + row.n;
      }
      return [engine, { answers: rows.reduce((sum, row) => sum + row.n, 0), statuses, models }];
    }),
  ) as Record<Engine, EngineResult>;
  return {
    checks,
    tasks,
    pingbacks,
    costMicros,
    links: { total: linkRow?.total ?? 0, answered: linkRow?.answered ?? 0 },
    engines,
    samples: [...samples],
  };
}

/** The smoke is over when no check is still open. */
export const smokeDone = (status: SmokeStatus): boolean => status.checks.open === 0;

/** One line of progress, written whenever it changes. */
export function progressLine(status: SmokeStatus): string {
  const { tasks, checks } = status;
  const waiting = tasks.pending + tasks.posting;
  const closed = checks.complete + checks.partial;
  return (
    `Tasks: ${waiting} waiting to post, ${tasks.posted} posted, ${tasks.collected} collected ` +
    `(${status.pingbacks} after a pingback), ${tasks.failed} failed. ` +
    `Checks: ${closed} of ${closed + checks.open} closed. Links answered: ${status.links.answered} of ${status.links.total}.`
  );
}

const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`;

/** The final report: what the founders check against acceptance criteria 3, 4 and 7. */
export function smokeReport(status: SmokeStatus, run: SmokeRun, finishedAt: Date): string[] {
  const minutes = Math.round((finishedAt.getTime() - run.startedAt.getTime()) / 60_000);
  const lines = [
    smokeDone(status)
      ? `Every check closed in about ${minutes} min: ${status.checks.complete} complete, ${status.checks.partial} partial.`
      : `Stopped watching after about ${minutes} min with ${status.checks.open} checks still open; the worker carries on.`,
    `${run.taskIds.length} DataForSEO tasks served ${run.links} links (${run.newTasks} created by this smoke). ` +
      `Cost recorded: ${dollars(status.costMicros)}.`,
    status.tasks.collected === 0
      ? 'No task collected yet.'
      : `Collected after a pingback: ${status.pingbacks} of ${status.tasks.collected}; the rest by the sweeper or the error log.`,
  ];
  for (const engine of ENGINES) {
    const result = status.engines[engine];
    const statuses = ANSWER_STATUSES.filter((s) => result.statuses[s] > 0)
      .map((s) => `${result.statuses[s]} ${s.replaceAll('_', ' ')}`)
      .join(', ');
    const models = Object.entries(result.models)
      .map(([model, n]) => `${model} (${n})`)
      .join(', ');
    lines.push(
      result.answers === 0
        ? `  ${engine}: no answer stored yet.`
        : `  ${engine}: ${result.answers} answers${statuses ? ` (${statuses})` : ''}${models ? `; model ${models}` : ''}.`,
    );
  }
  if (status.samples.length > 0) {
    lines.push('Open these raw files in R2; each must have been written before its answer row:');
    for (const sample of status.samples)
      lines.push(`  ${sample.key}  (answer row ${sample.answerStoredAt.toISOString()})`);
  }
  return lines;
}

export interface WatchOptions {
  readonly timeoutMs: number;
  readonly everyMs: number;
  readonly now: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
  readonly log: (line: string) => void;
}

/** Reads something's state until it is done or the wait runs out, writing a line when that changes. */
export async function watchUntil<Status>(
  of: {
    readonly read: () => Promise<Status>;
    readonly line: (status: Status) => string;
    readonly done: (status: Status) => boolean;
  },
  options: WatchOptions,
): Promise<Status> {
  const deadline = options.now().getTime() + options.timeoutMs;
  let last = '';
  for (;;) {
    const status = await of.read();
    const line = of.line(status);
    if (line !== last) options.log(`${options.now().toISOString().slice(11, 19)} UTC  ${line}`);
    last = line;
    if (of.done(status) || options.now().getTime() >= deadline) return status;
    await options.sleep(options.everyMs);
  }
}

/** Watches the smoke until every check has closed or the wait runs out. */
export const watchSmoke = (db: Db, run: SmokeRun, options: WatchOptions): Promise<SmokeStatus> =>
  watchUntil({ read: () => smokeStatus(db, run), line: progressLine, done: smokeDone }, options);
