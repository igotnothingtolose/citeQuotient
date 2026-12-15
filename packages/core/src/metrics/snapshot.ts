import type { Engine } from '../scope';
import type { Tally } from './reports';
import { seriesKey, type MetricName, type MetricRow } from './materialise';

/*
 * One way to read stored metrics (step 06 section 4.1): screens, report snapshots and alert rules
 * all find their numbers with these functions over the same stored rows, so none of them computes
 * or rounds a number of its own (SP-34). The contract test holds them to identical values.
 */

export interface MetricQuery {
  readonly week: string;
  readonly metric: MetricName;
  readonly brand_id?: string | null;
  readonly engine?: Engine | null;
  readonly intent?: string | null;
  readonly language?: string | null;
  readonly branded?: boolean;
  readonly model_label?: string | null;
}

/** The week-grain row a query names: by default the headline, every engine, not split by label. */
export function findMetric(rows: readonly MetricRow[], query: MetricQuery): MetricRow | undefined {
  const key = seriesKey({
    engine: query.engine ?? null,
    intent: query.intent ?? null,
    language: query.language ?? null,
    branded: query.branded ?? false,
    brand_id: query.brand_id ?? null,
    model_label: query.model_label ?? null,
    metric: query.metric,
  });
  return rows.find((row) => row.grain === 'week' && row.week === query.week && seriesKey(row) === key);
}

/** A report's frozen copy of the rows it shows (F6-07, SP-27): later checks never change it. */
export interface MetricSnapshot {
  readonly version: 1;
  readonly taken_at: string;
  readonly rows: readonly MetricRow[];
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Copies and freezes the rows, so a snapshot shares nothing with the live values. */
export function freezeSnapshot(rows: readonly MetricRow[], takenAt: Date): MetricSnapshot {
  return deepFreeze({
    version: 1 as const,
    taken_at: takenAt.toISOString(),
    rows: structuredClone(rows) as MetricRow[],
  });
}

/**
 * The share-of-voice tallies an alert rule reads (F7): one per week, oldest first, from the
 * stored rows of a brand's series (trials are brand mentions). Weeks without a value are left out.
 */
export function sovTallies(
  rows: readonly MetricRow[],
  brandId: string,
  engine: Engine | null = null,
): { readonly week: string; readonly tally: Tally }[] {
  return rows
    .filter(
      (row) =>
        row.grain === 'week' &&
        row.metric === 'share_of_voice' &&
        row.brand_id === brandId &&
        row.engine === engine &&
        row.intent === null &&
        row.language === null &&
        !row.branded &&
        row.model_label === null &&
        row.result.value !== null,
    )
    .sort((a, b) => a.week.localeCompare(b.week))
    .map((row) => ({
      week: row.week,
      tally: { x: row.result.numerator ?? 0, n: row.result.denominator ?? 0 },
    }));
}
