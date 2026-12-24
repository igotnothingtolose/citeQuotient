import type { Engine } from '../scope';
import type { MetricGrain, MetricName, MetricRow } from './materialise';
import type { Interval, MetricState, MetricValue, ModelLabel, Verdict } from './value';

/*
 * A metric row as the `metric_values` table stores it and the Data API returns it (step 06
 * section 4.6). The metrics job writes rows through `storedMetricValue`, and screens, reports and
 * alerts read them back through `metricRowOf`, so every reader sees the numbers the metric layer
 * computed, not a re-implementation (SP-34).
 */

export interface StoredMetricValue {
  readonly workspace_id: string;
  readonly project_id: string;
  readonly week: string;
  readonly grain: MetricGrain;
  readonly check_id: string | null;
  readonly checked_on: string | null;
  readonly prompt_version_id: string | null;
  readonly engine: Engine | null;
  readonly intent: string | null;
  readonly language: string | null;
  readonly branded: boolean;
  readonly brand_id: string | null;
  readonly model_label: string | null;
  readonly metric: MetricName;
  readonly value: number | null;
  readonly state: MetricState | null;
  readonly numerator: number | null;
  readonly denominator: number | null;
  readonly range_low: number | null;
  readonly range_high: number | null;
  readonly bootstrap_low: number | null;
  readonly bootstrap_high: number | null;
  readonly interval_low: number | null;
  readonly interval_high: number | null;
  readonly runs: number;
  readonly n_valid: number;
  readonly n_requested: number;
  readonly coverage: number | null;
  readonly model_labels: readonly ModelLabel[];
  readonly llm_failed: number;
  readonly llm_unavailable: number;
  readonly pending: number;
  readonly verdict: Verdict | null;
  readonly noise_band: number | null;
  readonly detail: Readonly<Record<string, unknown>> | null;
}

/** The project a row belongs to. */
export interface MetricScope {
  readonly workspace_id: string;
  readonly project_id: string;
}

const low = (interval: Interval | null): number | null => interval?.[0] ?? null;
const high = (interval: Interval | null): number | null => interval?.[1] ?? null;

/** A computed row in the table's shape. */
export function storedMetricValue(scope: MetricScope, row: MetricRow): StoredMetricValue {
  const result = row.result;
  return {
    workspace_id: scope.workspace_id,
    project_id: scope.project_id,
    week: row.week,
    grain: row.grain,
    check_id: row.check_id,
    checked_on: row.checked_on,
    prompt_version_id: row.prompt_id,
    engine: row.engine,
    intent: row.intent,
    language: row.language,
    branded: row.branded,
    brand_id: row.brand_id,
    model_label: row.model_label,
    metric: row.metric,
    value: result.value,
    state: result.state,
    numerator: result.numerator,
    denominator: result.denominator,
    range_low: low(result.range),
    range_high: high(result.range),
    bootstrap_low: low(result.bootstrap),
    bootstrap_high: high(result.bootstrap),
    interval_low: low(result.interval),
    interval_high: high(result.interval),
    runs: result.runs,
    n_valid: result.n_valid,
    n_requested: result.n_requested,
    coverage: result.coverage,
    model_labels: result.model_labels,
    llm_failed: result.llm_failed,
    llm_unavailable: result.llm_unavailable,
    pending: result.pending,
    verdict: result.verdict ?? null,
    noise_band: row.noise_band,
    detail: row.detail,
  };
}

const pair = (a: number | null, b: number | null): Interval | null =>
  a === null || b === null ? null : [a, b];

/** A stored row as the metric layer's own row, for screens, report snapshots and alert rules. */
export function metricRowOf(stored: Omit<StoredMetricValue, keyof MetricScope>): MetricRow {
  const result: MetricValue = {
    value: stored.value,
    state: stored.state,
    numerator: stored.numerator,
    denominator: stored.denominator,
    range: pair(stored.range_low, stored.range_high),
    bootstrap: pair(stored.bootstrap_low, stored.bootstrap_high),
    interval: pair(stored.interval_low, stored.interval_high),
    runs: stored.runs,
    n_valid: stored.n_valid,
    n_requested: stored.n_requested,
    coverage: stored.coverage,
    model_labels: stored.model_labels,
    llm_failed: stored.llm_failed,
    llm_unavailable: stored.llm_unavailable,
    pending: stored.pending,
    ...(stored.verdict === null ? {} : { verdict: stored.verdict }),
  };
  return {
    grain: stored.grain,
    week: stored.week,
    check_id: stored.check_id,
    checked_on: stored.checked_on,
    prompt_id: stored.prompt_version_id,
    engine: stored.engine,
    intent: stored.intent,
    language: stored.language,
    branded: stored.branded,
    brand_id: stored.brand_id,
    model_label: stored.model_label,
    metric: stored.metric,
    result,
    noise_band: stored.noise_band,
    detail: stored.detail,
  };
}
