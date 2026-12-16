import {
  ENGINES,
  METRIC_LABELS,
  MIN_PROMPTS_FOR_PRECISION,
  RUNS_PER_CHECK,
  TILE_METRICS,
  changeWithVerdict,
  findMetric,
  formatMetric,
  formatRange,
  mdcWords,
  verdictPill,
  type MetricRow,
  type TileMetric,
  type VerdictPill,
} from '@cq/core';
import { csvLines } from './csv';
import { addWeeks } from './filters';

/*
 * The agency's home (step 08 section 4.7, F2-16): one row per client with this week's four
 * headline numbers, each with its change in words and verdict, the client's non-branded prompts and
 * the change they need to count as real. Rows with a real drop come first. Every number comes from
 * the metric layer's stored rows (SP-34).
 */

export interface ClientMetric {
  readonly metric: TileMetric;
  readonly label: string;
  /** "21.4%", or why there is no number. */
  readonly value: string;
  /** "Runs: 19.8% to 23.1%" (DR-02). */
  readonly range: string | null;
  /** "down 11.9 points: real change". */
  readonly change: string | null;
  readonly pill: VerdictPill | null;
}

export interface ClientRow {
  readonly id: string;
  readonly name: string;
  /** "halvora.com · India". */
  readonly detail: string;
  readonly paused: boolean;
  readonly nonBranded: number;
  /** "10.4 points": the change the client's prompts need to count as real; null with none. */
  readonly mdc: string | null;
  /** The week the numbers are of; null before the first check. */
  readonly week: string | null;
  readonly metrics: readonly ClientMetric[];
  readonly drop: boolean;
  readonly rise: boolean;
  /** Fewer than 25 non-branded prompts: the row warns to add prompts. */
  readonly thin: boolean;
}

/** A client's headline rows: the overall, non-branded numbers of its own brand, week by week. */
function headline(rows: readonly MetricRow[], week: string, metric: TileMetric, brandId: string) {
  return findMetric(rows, {
    week,
    metric,
    brand_id: brandId,
    engine: null,
    intent: null,
    language: null,
    branded: false,
  });
}

/** The latest week with the client's headline mention rate (a number or why there is none). */
export function latestWeek(rows: readonly MetricRow[], brandId: string): string | null {
  let latest: string | null = null;
  for (const row of rows) {
    if (row.grain !== 'week' || row.metric !== 'mention_rate' || row.brand_id !== brandId || row.branded)
      continue;
    if (row.engine !== null || row.intent !== null || row.language !== null || row.model_label !== null)
      continue;
    if (latest === null || row.week > latest) latest = row.week;
  }
  return latest;
}

export function clientRow(
  project: {
    readonly id: string;
    readonly name: string;
    readonly detail: string;
    readonly paused: boolean;
    readonly nonBranded: number;
  },
  brandId: string | null,
  rows: readonly MetricRow[],
): ClientRow {
  const week = brandId ? latestWeek(rows, brandId) : null;
  const metrics: ClientMetric[] =
    week && brandId
      ? TILE_METRICS.map((metric) => {
          const current = headline(rows, week, metric, brandId);
          const previous = headline(rows, addWeeks(week, -1), metric, brandId);
          if (!current)
            return {
              metric,
              label: METRIC_LABELS[metric],
              value: formatMetric(metric, { value: null, state: 'not_checked' }),
              range: null,
              change: null,
              pill: null,
            };
          const range = formatRange(metric, current.result.range);
          return {
            metric,
            label: METRIC_LABELS[metric],
            value: formatMetric(metric, current.result),
            range: range ? `Runs: ${range}` : null,
            change: changeWithVerdict(metric, current.result, previous?.result, 'table'),
            pill: verdictPill(metric, current.result, previous?.result),
          };
        })
      : [];
  return {
    ...project,
    mdc: mdcWords(project.nonBranded),
    week,
    metrics,
    drop: metrics.some((metric) => metric.pill?.tone === 'worse'),
    rise: metrics.some((metric) => metric.pill?.tone === 'better'),
    thin: project.nonBranded < MIN_PROMPTS_FOR_PRECISION,
  };
}

/**
 * Rows with a real drop first (F2-16); clients still waiting for their first check last; then the
 * most non-branded prompts first, and by name.
 */
export function sortClients(rows: readonly ClientRow[]): ClientRow[] {
  return [...rows].sort(
    (a, b) =>
      Number(b.drop) - Number(a.drop) ||
      Number(a.week === null) - Number(b.week === null) ||
      b.nonBranded - a.nonBranded ||
      a.name.localeCompare(b.name, 'en'),
  );
}

/** "How a change counts as real": the change needed for a metric near 35%, by prompt count. */
export const MDC_TABLE_PROMPTS = [10, 20, 25, 30, 50, 100] as const;

export function mdcTable(): { prompts: number; answers: number; change: string }[] {
  return MDC_TABLE_PROMPTS.map((prompts) => ({
    prompts,
    answers: prompts * ENGINES.length * RUNS_PER_CHECK,
    change: mdcWords(prompts) ?? '',
  }));
}

/** The all-clients table as CSV: each client's numbers with their runs and verdicts, never an answer (SP-33). */
export function clientsCsv(rows: readonly ClientRow[]): string {
  return csvLines([
    [
      'Client',
      'Week',
      'Non-branded prompts',
      'Change needed to count as real',
      ...TILE_METRICS.flatMap((metric) => [
        METRIC_LABELS[metric],
        `${METRIC_LABELS[metric]} runs`,
        `${METRIC_LABELS[metric]} change`,
      ]),
    ],
    ...rows.map((row) => [
      row.name,
      row.week ?? 'Not checked yet',
      row.nonBranded,
      row.mdc ?? '',
      ...TILE_METRICS.flatMap((metric) => {
        const cell = row.metrics.find((each) => each.metric === metric);
        return [cell?.value ?? '', cell?.range?.replace(/^Runs: /, '') ?? '', cell?.change ?? ''];
      }),
    ]),
  ]);
}
