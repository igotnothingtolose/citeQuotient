import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ENGINES,
  METRIC_STATE_LABELS,
  VERDICT_LABELS,
  isEngine,
  metricRowOf,
  weekKey,
  type Engine,
  type MetricRow,
  type MetricValue,
  type NoiseEstimate,
  type StoredMetricValue,
} from '@cq/core';
import {
  computeMetricWeek,
  currentNoiseParams,
  projectMetricWeeks,
  type ComputedWeek,
  type Db,
} from '@cq/db/pipeline';
import { parseCsvRecords } from '@cq/fixture-tools';
import { REAL_DATA_CLIENTS, type RealDataCategory } from './data';
import { REAL_DATA_DEMO, parseLogTime, type DemoWorkspace } from './import';
import { REAL_DATA_DIR } from './real-data';

/*
 * `pnpm metrics:recompute` and `pnpm noise:estimate` (step 06 section 8): the metric layer over the
 * local Supabase. The recompute stores a project's weeks as the metrics job does, then sets the
 * stored answers' values beside run_test.py's counts in summary.csv, so they can be checked by
 * hand. The estimate measures ρ and σ from the tracked weekly checks in the database, such as the
 * stored answers and the weeks of the 4-week repeat after `pnpm import:fixtures --run <folder>`.
 */

/** The real-data demo projects by the names the step's instructions use. */
export const DEMO_PROJECT_NAMES = {
  'demo-agency-noida': 'agency_noida',
  'demo-crm-india': 'crm_india',
  'demo-skincare-india': 'skincare_india',
} as const satisfies Record<string, RealDataCategory>;

export interface FoundProject {
  readonly id: string;
  readonly brandName: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A project by its id, or a real-data demo project by its name, such as `demo-crm-india`. */
export async function findProject(
  db: Db,
  name: string,
  workspace: DemoWorkspace = REAL_DATA_DEMO,
): Promise<FoundProject | null> {
  if (UUID.test(name)) {
    const [row] = await db<FoundProject[]>`
      select id, brand_name as "brandName" from public.projects where id = ${name}`;
    return row ?? null;
  }
  if (!Object.hasOwn(DEMO_PROJECT_NAMES, name)) return null;
  const category = DEMO_PROJECT_NAMES[name as keyof typeof DEMO_PROJECT_NAMES];
  const [row] = await db<FoundProject[]>`
    select p.id, p.brand_name as "brandName"
    from public.projects p
    join public.workspaces w on w.id = p.workspace_id
    join public.members m on m.workspace_id = w.id and m.role = 'owner'
    join auth.users u on u.id = m.user_id
    where w.name = ${workspace.name} and lower(u.email) = ${workspace.ownerEmail.toLowerCase()}
      and p.brand_name = ${REAL_DATA_CLIENTS[category]} and p.kind = 'tracking'
    order by p.id
    limit 1`;
  return row ?? null;
}

/** Computes and stores every week of the project that has a closed check, oldest first. */
export async function recomputeProject(db: Db, projectId: string, now: Date): Promise<ComputedWeek[]> {
  const noise = await currentNoiseParams(db);
  const computed: ComputedWeek[] = [];
  for (const week of await projectMetricWeeks(db, projectId))
    computed.push(await computeMetricWeek(db, projectId, week, now, noise));
  return computed;
}

/** A stored metric row of a project, with the text of its prompt for prompt rows. */
export interface ProjectRow {
  readonly row: MetricRow;
  readonly prompt: string | null;
}

/** The project's stored rows of a week, read back as the app reads them. */
export async function storedWeek(db: Db, projectId: string, week: string): Promise<ProjectRow[]> {
  const rows = await db<{ row: StoredMetricValue; prompt: string | null }[]>`
    select to_jsonb(m) - 'id' - 'computed_at' as row, p.text as prompt
    from public.metric_values m
    left join public.prompts p on p.id = m.prompt_version_id
    where m.project_id = ${projectId} and m.week = ${week}::date`;
  return rows.map(({ row, prompt }) => ({ row: metricRowOf(row), prompt: prompt?.trim() ?? null }));
}

/** One prompt on one engine: its valid runs and the runs that name each brand. */
export interface BrandCounts {
  readonly prompt: string;
  readonly engine: Engine;
  readonly runs: number;
  readonly brands: ReadonlyMap<string, number>;
}

/** A summary.csv row, with run_test.py's id for the prompt. */
export interface SummaryCell extends BrandCounts {
  readonly promptId: string;
  /** Names its answers mark as brands and brands.csv does not hold, up to 10 (`names_to_review`). */
  readonly toReview: readonly string[];
}

const FREQUENCY = /^(.+) \((\d+)\/(\d+)\)$/;

/**
 * run_test.py's summary.csv: per prompt and surface, the answers present (n) and, per brand, the
 * answers that name it, written "Brand (c/n)"; the names it left for review are written the same way.
 */
export function readSummary(text: string): SummaryCell[] {
  return parseCsvRecords(text).map((row) => {
    const promptId = row.prompt_id ?? '';
    const engine = row.surface ?? '';
    if (!isEngine(engine)) throw new Error(`summary.csv: unknown surface "${engine}" for ${promptId}`);
    const counts = (column: string | undefined) => {
      const found = new Map<string, number>();
      for (const part of (column ?? '').split('; ')) {
        if (part.trim() === '') continue;
        const match = FREQUENCY.exec(part.trim());
        if (!match) throw new Error(`summary.csv: cannot read "${part}" for ${promptId} ${engine}`);
        found.set(match[1]!, Number(match[2]));
      }
      return found;
    };
    const runs = Number((row.answers_present ?? '').split('/')[0]);
    if (!Number.isInteger(runs)) throw new Error(`summary.csv: no answers_present for ${promptId} ${engine}`);
    return {
      promptId,
      prompt: (row.prompt ?? '').trim(),
      engine,
      runs,
      brands: counts(row.brands_by_frequency),
      toReview: [...counts(row.names_to_review).keys()],
    };
  });
}

/** The stored answers' summary, next to their raw files. */
export const readStoredSummary = (dir = REAL_DATA_DIR): SummaryCell[] =>
  readSummary(readFileSync(join(dir, 'summary.csv'), 'utf8'));

/** The week the stored answers were captured in, from their task log. */
export function storedAnswersWeek(dir = REAL_DATA_DIR): string {
  const log = JSON.parse(readFileSync(join(dir, 'tasks.json'), 'utf8')) as { posted_at?: unknown }[];
  const times = log.map((entry) => parseLogTime(entry.posted_at)?.getTime() ?? Number.POSITIVE_INFINITY);
  const first = Math.min(...times);
  if (!Number.isFinite(first)) throw new Error('tasks.json gives no posting time');
  return weekKey(new Date(first));
}

/** The F4 cells of a week's stored rows: the latest check of each prompt on each engine. */
export function cellCounts(rows: readonly ProjectRow[]): BrandCounts[] {
  const latest = new Map<string, { checkedOn: string; counts: BrandCounts }>();
  for (const { row, prompt } of rows) {
    if (row.grain !== 'prompt' || row.metric !== 'cell' || row.engine === null || prompt === null) continue;
    const detail = row.detail as { runs?: number; brands?: { name: string; k: number }[] } | null;
    const counts: BrandCounts = {
      prompt,
      engine: row.engine,
      runs: detail?.runs ?? 0,
      brands: new Map((detail?.brands ?? []).map((brand) => [brand.name, brand.k])),
    };
    const key = `${prompt}\0${row.engine}`;
    const known = latest.get(key);
    if (!known || known.checkedOn < (row.checked_on ?? ''))
      latest.set(key, { checkedOn: row.checked_on ?? '', counts });
  }
  return [...latest.values()].map((entry) => entry.counts);
}

export interface BrandComparison {
  readonly name: string;
  readonly ours: number;
  readonly summary: number;
}

/** One summary.csv row against the stored cell of the same prompt and engine. */
export interface CellComparison {
  readonly promptId: string;
  readonly prompt: string;
  readonly engine: Engine;
  /** Valid runs: ours (null when the project has no such cell), and summary.csv's answers present. */
  readonly runs: { readonly ours: number | null; readonly summary: number };
  /** Every brand either side names, with the runs naming it in each. */
  readonly brands: readonly BrandComparison[];
  readonly agrees: boolean;
}

/** Sets summary.csv's rows for the project's prompts beside the project's cells. */
export function compareWithSummary(
  ours: readonly BrandCounts[],
  summary: readonly SummaryCell[],
): CellComparison[] {
  const prompts = new Set(ours.map((cell) => cell.prompt));
  const byKey = new Map(ours.map((cell) => [`${cell.prompt}\0${cell.engine}`, cell]));
  return summary
    .filter((row) => prompts.has(row.prompt))
    .map((row) => {
      const cell = byKey.get(`${row.prompt}\0${row.engine}`);
      const names = [...new Set([...row.brands.keys(), ...(cell?.brands.keys() ?? [])])].sort();
      const brands = names.map((name) => ({
        name,
        ours: cell?.brands.get(name) ?? 0,
        summary: row.brands.get(name) ?? 0,
      }));
      const runs = { ours: cell?.runs ?? null, summary: row.runs };
      const agrees = runs.ours === runs.summary && brands.every((brand) => brand.ours === brand.summary);
      return { promptId: row.promptId, prompt: row.prompt, engine: row.engine, runs, brands, agrees };
    });
}

const percent = (value: number): string => `${Math.round(value * 1000) / 10}%`;

/** A rate as the app shows it (DR-02): value, run range, valid runs, coverage, verdict; or its state. */
export function describeRate(result: MetricValue): string {
  const basis = `${result.n_valid} of ${result.n_requested} runs valid${
    result.coverage === null ? '' : `, coverage ${percent(result.coverage)}`
  }`;
  if (result.value === null)
    return `${result.state ? METRIC_STATE_LABELS[result.state] : 'no value'} (${basis})`;
  const range = result.range
    ? `, lowest–highest run ${percent(result.range[0])}–${percent(result.range[1])}`
    : '';
  const verdict = result.verdict ? `; ${VERDICT_LABELS[result.verdict]}` : '';
  return `${percent(result.value)} (${basis}${range})${verdict}`;
}

/** The headline row of a week: a brand on non-branded prompts, every engine, intent and language. */
export function headlineRow(
  rows: readonly ProjectRow[],
  metric: MetricRow['metric'],
  brandId: string,
): MetricRow | null {
  return (
    rows
      .map(({ row }) => row)
      .find(
        (row) =>
          row.grain === 'week' &&
          row.metric === metric &&
          !row.branded &&
          row.engine === null &&
          row.intent === null &&
          row.language === null &&
          row.model_label === null &&
          row.brand_id === brandId,
      ) ?? null
  );
}

/** The week's model-label annotations (SP-36), in words. */
export function modelAnnotations(rows: readonly ProjectRow[]): string[] {
  return rows
    .map(({ row }) => row)
    .filter((row) => row.metric === 'model_two_labels' || row.metric === 'model_label_changed')
    .map((row) => {
      const detail = row.detail as { labels?: string[]; previous?: string[] } | null;
      const labels = (detail?.labels ?? []).join(', ');
      return row.metric === 'model_two_labels'
        ? `${row.engine} answered with two model labels this week (${labels}): its numbers are also kept per label.`
        : `${row.engine}'s model label changed from ${(detail?.previous ?? []).join(', ')} to ${labels}.`;
    });
}

/** σ in the metric's unit as a reader takes it: rates in percentage points, position in places. */
export function describeSigma(estimate: NoiseEstimate): string {
  if (estimate.sigma === null) return 'not enough changes';
  return estimate.metric === 'average_position'
    ? `${estimate.sigma.toFixed(2)} places`
    : `${(estimate.sigma * 100).toFixed(1)} points`;
}

/** The engines in the order the app lists them, then every engine together. */
export const NOISE_ENGINE_ORDER = [...ENGINES, 'all'] as const;
