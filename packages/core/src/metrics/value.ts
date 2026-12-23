import type { Engine } from '../scope';

/*
 * The shape of every number the product shows (step 06 section 4.1; SP-34, SP-35, DR-02): a value
 * with what it is based on, or a named state when there is nothing honest to show. Rates are
 * fractions from 0 to 1; screens turn them into percentages and changes into points.
 */

/** Why a metric has no value. Each one is shown in words, never as a zero (SP-35). */
export const METRIC_STATES = [
  'not_checked',
  'no_answer',
  'no_ai_overview',
  'not_enough_runs',
  'not_mentioned',
  'not_enough_mentions',
  'no_non_branded_prompts',
] as const;
export type MetricState = (typeof METRIC_STATES)[number];

export const METRIC_STATE_LABELS: Readonly<Record<MetricState, string>> = {
  not_checked: 'Not checked',
  no_answer: 'No answer',
  no_ai_overview: 'No AI Overview',
  not_enough_runs: 'Not enough runs',
  not_mentioned: 'Not mentioned',
  not_enough_mentions: 'Not enough mentions',
  no_non_branded_prompts: 'No non-branded prompts',
};

/** A change in words (F2-11, DR-02): never a bare arrow. */
export const VERDICTS = ['real_change', 'within_normal_swing', 'too_early_to_tell', 'baseline'] as const;
export type Verdict = (typeof VERDICTS)[number];

export const VERDICT_LABELS: Readonly<Record<Verdict, string>> = {
  real_change: 'real change',
  within_normal_swing: 'within normal swing',
  too_early_to_tell: 'too early to tell',
  baseline: 'baseline',
};

/** [low, high], in the metric's own unit. */
export type Interval = readonly [low: number, high: number];

/** One engine's model label; null where the engine does not disclose it (AI Overviews, AI Mode; S04-01). */
export interface ModelLabel {
  readonly engine: Engine;
  readonly label: string | null;
}

/**
 * Every metric function returns this. Exactly one of `value` and `state` is set. `numerator` and
 * `denominator` are the counts behind a rate ("112 of 294"), or for an average the sum and the
 * count. `n_valid` and `n_requested` say what it is based on ("294 valid answers of 300"), and
 * `runs` how many of the 3 runs gave a valid answer.
 */
export interface MetricValue {
  readonly value: number | null;
  readonly state: MetricState | null;
  readonly numerator: number | null;
  readonly denominator: number | null;
  /** The lowest and highest value across the runs, on every number (F2-19). */
  readonly range: Interval | null;
  /**
   * The prompt-level bootstrap interval, on totals over 20 or more prompts (F2-19): the trend's
   * band. Null otherwise.
   */
  readonly bootstrap: Interval | null;
  /** The Wilson interval with the design effect, for rates (section 4.3). */
  readonly interval: Interval | null;
  readonly runs: number;
  readonly n_valid: number;
  readonly n_requested: number;
  /** Answers returned ÷ answers requested; null when nothing was requested. */
  readonly coverage: number | null;
  readonly model_labels: readonly ModelLabel[];
  /** Answers counted while their extraction ran without the LLM (step 05): shown as a note, not hidden. */
  readonly llm_failed: number;
  readonly llm_unavailable: number;
  /** Answers returned but not yet extracted (waiting for a batch): left out until they are. */
  readonly pending: number;
  readonly verdict?: Verdict;
}

/** What a value is based on, shared by every metric of one set of answers. */
export interface MetricBasis {
  readonly runs: number;
  readonly n_valid: number;
  readonly n_requested: number;
  readonly coverage: number | null;
  readonly model_labels: readonly ModelLabel[];
  readonly llm_failed: number;
  readonly llm_unavailable: number;
  readonly pending: number;
}

export const EMPTY_BASIS: MetricBasis = {
  runs: 0,
  n_valid: 0,
  n_requested: 0,
  coverage: null,
  model_labels: [],
  llm_failed: 0,
  llm_unavailable: 0,
  pending: 0,
};

/** What a value is based on, without the value. */
export const basisOfValue = ({
  runs,
  n_valid,
  n_requested,
  coverage,
  model_labels,
  llm_failed,
  llm_unavailable,
  pending,
}: MetricBasis): MetricBasis => ({
  runs,
  n_valid,
  n_requested,
  coverage,
  model_labels,
  llm_failed,
  llm_unavailable,
  pending,
});

/** A metric with nothing honest to show. */
export function stateValue(state: MetricState, basis: MetricBasis = EMPTY_BASIS): MetricValue {
  return {
    value: null,
    state,
    numerator: null,
    denominator: null,
    range: null,
    bootstrap: null,
    interval: null,
    ...basis,
  };
}

export interface ValueParts {
  readonly value: number;
  readonly numerator?: number | null;
  readonly denominator?: number | null;
  readonly range?: Interval | null;
  readonly bootstrap?: Interval | null;
  readonly interval?: Interval | null;
}

/**
 * A metric with a value. The run range and the bootstrap interval are widened to include the
 * value, so they always do (a percentile interval can, rarely, miss its own estimate).
 */
export function numberValue(parts: ValueParts, basis: MetricBasis = EMPTY_BASIS): MetricValue {
  if (!Number.isFinite(parts.value)) throw new RangeError('a metric value must be a finite number');
  return {
    value: parts.value,
    state: null,
    numerator: parts.numerator ?? null,
    denominator: parts.denominator ?? null,
    range: parts.range ? widen(parts.range, parts.value) : null,
    bootstrap: parts.bootstrap ? widen(parts.bootstrap, parts.value) : null,
    interval: parts.interval ?? null,
    ...basis,
  };
}

/** The smallest interval holding both the interval and the value. */
export function widen(interval: Interval, value: number): Interval {
  return [Math.min(interval[0], value), Math.max(interval[1], value)];
}

export const hasValue = (metric: MetricValue): metric is MetricValue & { readonly value: number } =>
  metric.value !== null;

/** Adds a verdict to a value; a state never gets one. */
export function withVerdict(metric: MetricValue, verdict: Verdict | null): MetricValue {
  if (verdict === null || metric.value === null) return metric;
  return { ...metric, verdict };
}
