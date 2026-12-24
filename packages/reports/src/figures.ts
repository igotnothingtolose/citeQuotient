import type { Figure } from '@cq/audit';
import {
  basisWords,
  changeWords,
  formatMetric,
  formatRange,
  METRIC_LABELS,
  verdictPill,
  type MetricValue,
  type TileMetric,
} from '@cq/core';
import type { Compared, MetricLine } from './report';

/*
 * The metric layer's values as a report freezes them (DR-02, SP-34): written once, in the words every
 * screen uses, so that a report that has gone out reads the same whatever changes in the app.
 */

export const figureOf = (metric: string, result: MetricValue, decimals = 1): Figure => ({
  text: formatMetric(metric, result, decimals),
  value: result.value,
  range: formatRange(metric, result.range),
});

/** A value beside the one before it, with its change and verdict in words; `before` null compares nothing. */
export function compared(metric: string, now: MetricValue, before: MetricValue | null): Compared {
  const both = now.value !== null && before !== null && before.value !== null;
  return {
    now: figureOf(metric, now),
    before: before && figureOf(metric, before),
    change: both ? changeWords(metric, now.value, before.value) : null,
    verdict: both ? (now.verdict ?? null) : null,
    pill: before === null ? null : verdictPill(metric, now, before),
  };
}

export const metricLine = (
  metric: TileMetric,
  now: MetricValue,
  before: MetricValue | null,
  client: string,
): MetricLine => ({
  metric,
  label: METRIC_LABELS[metric],
  ...compared(metric, now, before),
  basis: now.value === null ? null : basisWords(metric, now, client),
});
