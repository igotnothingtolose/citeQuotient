import {
  DAILY_WINDOW_CHECKS,
  DEFAULT_NOISE,
  NOISE_MIN_WEEKS,
  estimatesFrom,
  materialiseWeek,
  metricAnswerOf,
  noiseParamsFrom,
  noisePartsOf,
  storedMetricValue,
  type AnswerStatus,
  type CheckInput,
  type Engine,
  type ExtractionStatus,
  type HistoryRow,
  type MetricAnswer,
  type MetricRow,
  type NoiseAnswer,
  type NoiseEngine,
  type NoiseEstimate,
  type NoiseGroup,
  type NoiseMetric,
  type NoiseParams,
  type NoiseParts,
  type ProjectWeekInput,
  type PromptInfo,
  type PromptPresence,
  type StoredBrand,
  type StoredCitation,
  type StoredNewBrand,
  type StoredReviewItem,
} from '@cq/core';
import { atomic, iso, type Db } from './db';

/*
 * The metric layer's database work (step 06 section 4.6): what the metrics job reads to compute a
 * project's week, the rows it writes, the requests that ask for it, and the noise parameters.
 * Workers and tools only, on the service connection (S03-01). Weeks are Mondays, `YYYY-MM-DD`, in
 * UTC; a check belongs to the week of the time it was scheduled for.
 */

/** How many weeks back the verdicts look: last week for the test, four for the noise band. */
export const HISTORY_WEEKS = 4;

/** The weeks of tracked checks the monthly noise estimate reads (decision S06-15). */
export const NOISE_WINDOW_WEEKS = 12;

/** Rows per insert statement when a week is replaced. */
const INSERT_CHUNK = 500;

const DAY_MS = 86_400_000;

const json = (db: Db, value: unknown) => db.json(value as Parameters<Db['json']>[0]);

/** The Monday `weeks` weeks after (or before, when negative) a Monday. */
export function addWeeks(week: string, weeks: number): string {
  return new Date(Date.parse(`${week}T00:00:00Z`) + weeks * 7 * DAY_MS).toISOString().slice(0, 10);
}

/** The midnight (UTC) that starts a `YYYY-MM-DD` day. */
const startOf = (day: string): string => `${day}T00:00:00Z`;

/** The day `days` days after (or before, when negative) a `YYYY-MM-DD` day. */
const addDays = (day: string, days: number): string =>
  new Date(Date.parse(startOf(day)) + days * DAY_MS).toISOString().slice(0, 10);

// The project's week ------------------------------------------------------------------------------

/** A project as the metrics read it: the client and its rivals (sub-brands count as brands of their own). */
export interface MetricProject {
  readonly projectId: string;
  readonly workspaceId: string;
  /** Null for a project without a client brand yet: there is nothing to compute. */
  readonly clientBrandId: string | null;
  readonly rivalBrandIds: readonly string[];
}

export async function metricProject(db: Db, projectId: string): Promise<MetricProject | null> {
  const [project] = await db<{ id: string; workspace_id: string }[]>`
    select id, workspace_id from public.projects where id = ${projectId}`;
  if (!project) return null;
  const brands = await db<{ id: string; role: 'client' | 'rival' }[]>`
    select id, role from public.brands
    where project_id = ${projectId} and parent_brand_id is null
    order by name, id`;
  return {
    projectId: project.id,
    workspaceId: project.workspace_id,
    clientBrandId: brands.find((brand) => brand.role === 'client')?.id ?? null,
    rivalBrandIds: brands.filter((brand) => brand.role === 'rival').map((brand) => brand.id),
  };
}

interface CheckRow {
  id: string;
  prompt_version_id: string;
  checked_on: string;
  week: string;
  status: 'complete' | 'partial';
  intent: string;
  language: string;
  /** Whether the prompt was branded when the check was opened (step 08, F2-03). */
  is_branded: boolean;
  schedule: 'weekly' | 'daily';
}

interface RunRow {
  check_id: string;
  prompt_version_id: string;
  engine: Engine;
  run_index: number;
  status: AnswerStatus | null;
  model_label: string | null;
  extraction_status: ExtractionStatus | null;
  brands: StoredBrand[] | null;
  citations: StoredCitation[] | null;
  new_brands: StoredNewBrand[] | null;
  review: StoredReviewItem[] | null;
}

/** The runs of these checks: every requested run, with its answer and the project's extraction. */
async function runsOf(db: Db, checkIds: readonly string[]): Promise<RunRow[]> {
  if (checkIds.length === 0) return [];
  return db<RunRow[]>`
    select l.check_id, l.prompt_version_id, l.engine, l.run_index, a.status, a.model_label,
           e.status as extraction_status, e.brands, e.citations, e.new_brands, e.review
    from public.answer_links l
    left join public.answers a on a.id = l.answer_id
    left join public.extractions e on e.answer_id = l.answer_id and e.project_id = l.project_id
    where l.check_id = any(${db.array([...checkIds])}::uuid[])
    order by l.check_id, l.engine, l.run_index`;
}

const answerOf = (run: RunRow): MetricAnswer =>
  metricAnswerOf({
    prompt_id: run.prompt_version_id,
    engine: run.engine,
    run: run.run_index,
    status: run.status,
    model_label: run.model_label,
    extraction:
      run.extraction_status === null
        ? null
        : {
            status: run.extraction_status,
            brands: run.brands ?? [],
            citations: run.citations ?? [],
            new_brands: run.new_brands ?? [],
            review: run.review ?? [],
          },
  });

/** A project's closed checks scheduled in [from, to), each with its prompt version. */
async function closedChecks(db: Db, projectId: string, from: string, to: string): Promise<CheckRow[]> {
  return db<CheckRow[]>`
    select c.id, c.prompt_version_id,
           to_char(c.scheduled_for at time zone 'UTC', 'YYYY-MM-DD') as checked_on,
           to_char(date_trunc('week', c.scheduled_for at time zone 'UTC'), 'YYYY-MM-DD') as week,
           c.status, p.intent, p.language, c.is_branded, p.schedule
    from public.checks c
    join public.prompts p on p.id = c.prompt_version_id
    where c.project_id = ${projectId} and c.status <> 'open'
      and c.scheduled_for >= ${startOf(from)}::timestamptz and c.scheduled_for < ${startOf(to)}::timestamptz
    order by c.scheduled_for, c.id`;
}

/**
 * The closed checks of a project's week, each with every requested run, and their prompt versions;
 * with the daily prompts' checks of the days just before the week, so a daily value early in the
 * week still reads its last 3 days (decision S06-06).
 */
export async function checksOfWeek(
  db: Db,
  projectId: string,
  week: string,
): Promise<{
  readonly checks: CheckInput[];
  readonly earlier: CheckInput[];
  readonly prompts: Map<string, PromptInfo>;
}> {
  const lookback = addDays(week, -(DAILY_WINDOW_CHECKS - 1));
  const rows = (await closedChecks(db, projectId, lookback, addWeeks(week, 1))).filter(
    (row) => row.checked_on >= week || row.schedule === 'daily',
  );
  const runs = await runsOf(
    db,
    rows.map((row) => row.id),
  );
  const byCheck = new Map<string, MetricAnswer[]>();
  for (const run of runs) {
    const list = byCheck.get(run.check_id) ?? [];
    list.push(answerOf(run));
    byCheck.set(run.check_id, list);
  }
  const prompts = new Map<string, PromptInfo>();
  const inputOf = (row: CheckRow): CheckInput => ({
    id: row.id,
    prompt_id: row.prompt_version_id,
    checked_on: row.checked_on,
    status: row.status,
    branded: row.is_branded,
    answers: byCheck.get(row.id) ?? [],
  });
  for (const row of rows) {
    prompts.set(row.prompt_version_id, {
      id: row.prompt_version_id,
      intent: row.intent,
      language: row.language,
      branded: row.is_branded,
      schedule: row.schedule,
    });
  }
  return {
    checks: rows.filter((row) => row.checked_on >= week).map(inputOf),
    earlier: rows.filter((row) => row.checked_on < week).map(inputOf),
    prompts,
  };
}

/**
 * Where each prompt version's closed checks of the week before counted, so a re-marked prompt
 * restarts the series (F2-03).
 */
export async function lastWeekPresence(
  db: Db,
  projectId: string,
  week: string,
): Promise<Map<string, PromptPresence>> {
  const rows = await db<{ prompt_version_id: string; headline: boolean; branded: boolean }[]>`
    select prompt_version_id, bool_or(not is_branded) as headline, bool_or(is_branded) as branded
    from public.checks
    where project_id = ${projectId} and status <> 'open'
      and scheduled_for >= ${startOf(addWeeks(week, -1))}::timestamptz
      and scheduled_for < ${startOf(week)}::timestamptz
    group by prompt_version_id`;
  return new Map(
    rows.map((row) => [row.prompt_version_id, { headline: row.headline, branded: row.branded }]),
  );
}

/** The week-grain rows of the weeks before, as the verdicts read them. */
export async function metricHistory(db: Db, projectId: string, week: string): Promise<HistoryRow[]> {
  return db<HistoryRow[]>`
    select to_char(week, 'YYYY-MM-DD') as week, engine, intent, language, branded, brand_id, model_label,
           metric, value, numerator, denominator, detail
    from public.metric_values
    where project_id = ${projectId} and grain = 'week'
      and week >= ${addWeeks(week, -HISTORY_WEEKS)}::date and week < ${week}::date
    order by week`;
}

/** The latest estimate of every engine and metric; the defaults (DEFF 2.2, no σ) before any. */
export async function currentNoiseParams(db: Db): Promise<NoiseParams> {
  const rows = await db<
    { engine: NoiseEngine; metric: NoiseMetric; rho: number | null; sigma: number | null }[]
  >`
    select distinct on (engine, metric) engine, metric, rho, sigma
    from public.noise_params
    order by engine, metric, estimated_at desc, id desc`;
  return rows.length === 0 ? DEFAULT_NOISE : noiseParamsFrom(rows);
}

/** Everything `materialiseWeek` needs for a project's week; null when the project has no client yet. */
export async function projectWeekInput(
  db: Db,
  project: MetricProject,
  week: string,
  noise?: NoiseParams,
): Promise<ProjectWeekInput | null> {
  if (project.clientBrandId === null) return null;
  const { checks, earlier, prompts } = await checksOfWeek(db, project.projectId, week);
  return {
    week,
    clientBrandId: project.clientBrandId,
    rivalBrandIds: project.rivalBrandIds,
    prompts,
    checks,
    earlier,
    history: await metricHistory(db, project.projectId, week),
    lastWeek: await lastWeekPresence(db, project.projectId, week),
    noise: noise ?? (await currentNoiseParams(db)),
  };
}

/** Replaces a project's week with these rows, in one transaction; returns how many were written. */
export async function replaceMetricWeek(
  db: Db,
  project: Pick<MetricProject, 'projectId' | 'workspaceId'>,
  week: string,
  rows: readonly MetricRow[],
  now: Date,
): Promise<number> {
  const scope = { workspace_id: project.workspaceId, project_id: project.projectId };
  return atomic(db, async (tx) => {
    await tx`delete from public.metric_values where project_id = ${project.projectId} and week = ${week}::date`;
    for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
      const chunk = rows.slice(start, start + INSERT_CHUNK).map((row) => {
        if (row.week !== week) throw new RangeError(`a row of week ${row.week} cannot replace week ${week}`);
        return { ...storedMetricValue(scope, row), computed_at: iso(now) };
      });
      await tx`
        insert into public.metric_values (
          workspace_id, project_id, week, grain, check_id, checked_on, prompt_version_id, engine, intent, language,
          branded, brand_id, model_label, metric, value, state, numerator, denominator, range_low, range_high,
          bootstrap_low, bootstrap_high, interval_low, interval_high, runs, n_valid, n_requested, coverage,
          model_labels, llm_failed, llm_unavailable, pending, verdict, noise_band, detail, computed_at)
        select workspace_id, project_id, week, grain, check_id, checked_on, prompt_version_id, engine, intent,
               language, branded, brand_id, model_label, metric, value, state, numerator, denominator, range_low,
               range_high, bootstrap_low, bootstrap_high, interval_low, interval_high, runs, n_valid, n_requested,
               coverage, model_labels, llm_failed, llm_unavailable, pending, verdict, noise_band, detail, computed_at
        from jsonb_populate_recordset(null::public.metric_values, ${json(tx, chunk)})`;
    }
    return rows.length;
  });
}

export interface ComputedWeek {
  readonly week: string;
  /** Rows written; 0 when the week has no closed check (its old rows are removed). */
  readonly rows: number;
  /** The project has no client brand yet, so nothing was computed. */
  readonly skipped: boolean;
}

/**
 * Computes a project's week with the metric layer and stores it (section 4.6): per prompt, engine
 * and check, the roll-ups, the F4 cells and the verdicts against the weeks before.
 */
export async function computeMetricWeek(
  db: Db,
  projectId: string,
  week: string,
  now: Date,
  noise?: NoiseParams,
): Promise<ComputedWeek> {
  const project = await metricProject(db, projectId);
  if (!project) return { week, rows: 0, skipped: true };
  const input = await projectWeekInput(db, project, week, noise);
  if (!input) return { week, rows: 0, skipped: true };
  const rows = materialiseWeek(input);
  return { week, rows: await replaceMetricWeek(db, project, week, rows, now), skipped: false };
}

/** The weeks of a project that have a closed check, oldest first. */
export async function projectMetricWeeks(db: Db, projectId: string): Promise<string[]> {
  const rows = await db<{ week: string }[]>`
    select distinct to_char(date_trunc('week', scheduled_for at time zone 'UTC'), 'YYYY-MM-DD') as week
    from public.checks
    where project_id = ${projectId} and status <> 'open'
    order by week`;
  return rows.map((row) => row.week);
}

/** The weeks after this one, up to four, whose stored verdicts read it: they are computed again. */
export async function weeksReading(db: Db, projectId: string, week: string): Promise<string[]> {
  const rows = await db<{ week: string }[]>`
    select distinct to_char(week, 'YYYY-MM-DD') as week
    from public.metric_values
    where project_id = ${projectId} and week > ${week}::date and week <= ${addWeeks(week, HISTORY_WEEKS)}::date
    order by week`;
  return rows.map((row) => row.week);
}

// Requests ----------------------------------------------------------------------------------------

export interface ClaimedMetricRequest {
  readonly id: number;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly week: string;
}

/**
 * Takes the oldest request that has been quiet since `quietBefore` (so a burst of extractions is
 * computed once), or one a worker started before `staleBefore` and never finished.
 */
export async function claimMetricRequest(
  db: Db,
  options: { readonly quietBefore: Date; readonly staleBefore: Date; readonly now: Date },
): Promise<ClaimedMetricRequest | null> {
  const [row] = await db<{ id: string; workspace_id: string; project_id: string; week: string }[]>`
    update public.metric_requests set started_at = ${iso(options.now)}
    where id = (
      select id from public.metric_requests
      where finished_at is null
        and ((started_at is null and requested_at <= ${iso(options.quietBefore)})
             or started_at <= ${iso(options.staleBefore)})
      order by week, requested_at, id
      limit 1
      for update skip locked)
    returning id::text, workspace_id, project_id, to_char(week, 'YYYY-MM-DD') as week`;
  return row
    ? { id: Number(row.id), workspaceId: row.workspace_id, projectId: row.project_id, week: row.week }
    : null;
}

export async function finishMetricRequest(
  db: Db,
  id: number,
  result: { readonly rows: number; readonly error: string | null },
  now: Date,
): Promise<void> {
  await db`
    update public.metric_requests
    set finished_at = ${iso(now)}, rows_written = ${result.rows}, error = ${result.error}
    where id = ${id}`;
}

/** Files (or joins) an open request for each week of a project. */
export async function requestMetricWeeks(
  db: Db,
  project: Pick<MetricProject, 'projectId' | 'workspaceId'>,
  weeks: readonly string[],
  reason: string,
): Promise<void> {
  for (const week of weeks) {
    await db`
      insert into public.metric_requests as r (workspace_id, project_id, week, reasons)
      values (${project.workspaceId}, ${project.projectId}, ${week}::date, ${db.array([reason])}::text[])
      on conflict (project_id, week) where started_at is null
      do update set
        reasons = case when ${reason} = any(r.reasons) then r.reasons else r.reasons || excluded.reasons end,
        requested_at = now()`;
  }
}

// Noise parameters ---------------------------------------------------------------------------------

export interface NoiseEstimateResult {
  readonly estimates: NoiseEstimate[];
  /** Weeks with at least one closed weekly check in the window. */
  readonly weeks: readonly string[];
  readonly projects: number;
}

/**
 * Estimates ρ and σ from the closed weekly checks of every project in the `windowWeeks` weeks
 * before `until` (a Monday), one project at a time (section 4.4; F7-10). Daily prompts are left
 * out: their week-to-week noise is not what a weekly verdict reads.
 */
export async function estimateNoiseFromChecks(
  db: Db,
  options: { readonly until: string; readonly windowWeeks?: number },
): Promise<NoiseEstimateResult> {
  const from = addWeeks(options.until, -(options.windowWeeks ?? NOISE_WINDOW_WEEKS));
  const weekRows = await db<{ project_id: string; week: string }[]>`
    select distinct c.project_id,
           to_char(date_trunc('week', c.scheduled_for at time zone 'UTC'), 'YYYY-MM-DD') as week
    from public.checks c
    join public.prompts p on p.id = c.prompt_version_id
    where c.status <> 'open' and p.schedule = 'weekly'
      and c.scheduled_for >= ${startOf(from)}::timestamptz and c.scheduled_for < ${startOf(options.until)}::timestamptz`;
  const weeks = [...new Set(weekRows.map((row) => row.week))].sort();
  const projectIds = [...new Set(weekRows.map((row) => row.project_id))].sort();
  const parts: NoiseParts[] = [];
  for (const projectId of projectIds) {
    const project = await metricProject(db, projectId);
    if (!project || project.clientBrandId === null) continue;
    const group: NoiseGroup = {
      id: projectId,
      clientKey: project.clientBrandId,
      brandKeys: [project.clientBrandId, ...project.rivalBrandIds],
    };
    const checks = (await closedChecks(db, projectId, from, options.until)).filter(
      (check) => check.schedule === 'weekly',
    );
    const byId = new Map(checks.map((check) => [check.id, check]));
    const answers: NoiseAnswer[] = [];
    for (const run of await runsOf(db, [...byId.keys()])) {
      const check = byId.get(run.check_id);
      if (!check) continue;
      answers.push({ group: projectId, week: check.week, branded: check.is_branded, answer: answerOf(run) });
    }
    parts.push(noisePartsOf(answers, group, weeks));
  }
  return { estimates: estimatesFrom(parts, weeks.length), weeks, projects: parts.length };
}

/**
 * Stores a set of estimates as the current noise parameters. Refused before NOISE_MIN_WEEKS weeks
 * of data (section 4.4: first estimated after week 4); until then the defaults stay in use.
 */
export async function storeNoiseEstimates(
  db: Db,
  estimates: readonly NoiseEstimate[],
  source: 'repeat' | 'tracking',
  now: Date,
): Promise<number> {
  if (estimates.length === 0) return 0;
  const weeks = Math.min(...estimates.map((estimate) => estimate.weeks));
  if (weeks < NOISE_MIN_WEEKS)
    throw new RangeError(`noise parameters need ${NOISE_MIN_WEEKS} weeks of data; these have ${weeks}`);
  const rows = estimates.map((estimate) => ({
    engine: estimate.engine,
    metric: estimate.metric,
    rho: estimate.rho,
    sigma: estimate.sigma,
    rho_clusters: estimate.rho_clusters,
    sigma_changes: estimate.sigma_changes,
    weeks: estimate.weeks,
    source,
    estimated_at: iso(now),
  }));
  await db`
    insert into public.noise_params ${db(rows, 'engine', 'metric', 'rho', 'sigma', 'rho_clusters', 'sigma_changes', 'weeks', 'source', 'estimated_at')}`;
  return rows.length;
}
