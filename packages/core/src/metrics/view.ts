import { ENGINE_LABELS, type Engine } from '../scope';
import {
  METRIC_LABELS,
  TILE_METRICS,
  basisWords,
  changeWords,
  formatMetric,
  formatRange,
  verdictPill,
  type TileMetric,
  type VerdictPill,
} from './display';
import type { MetricName, MetricRow } from './materialise';
import { findMetric } from './snapshot';
import { METRIC_STATE_LABELS, VERDICT_LABELS } from './value';

/*
 * The four tiles and the weekly trend in words (step 08 sections 4.4 and 4.6; step 13), read from the
 * metric layer's stored rows: the overview, the client's live view and the reports show the same ones
 * (SP-34). Nothing here computes a metric. Every value comes with its range, its basis and its change in
 * words (DR-02), or with the reason there is no value (SP-35).
 */

/** Which rows a view reads: the headline by default. */
export interface ViewScope {
  readonly engine: Engine | null;
  readonly intent: string | null;
  readonly language: string | null;
  /** A prompt version: its own rows (the latest check of the week) replace the roll-ups. */
  readonly prompt: string | null;
}

export const HEADLINE: ViewScope = { engine: null, intent: null, language: null, prompt: null };

/** The latest check's row of a prompt in a week (a daily prompt has several). */
export function promptRow(
  rows: readonly MetricRow[],
  query: { week: string; prompt: string; metric: MetricName; engine: Engine | null; brand: string | null },
): MetricRow | undefined {
  let found: MetricRow | undefined;
  for (const row of rows) {
    if (
      row.grain !== 'prompt' ||
      row.week !== query.week ||
      row.prompt_id !== query.prompt ||
      row.metric !== query.metric ||
      row.engine !== query.engine ||
      row.brand_id !== query.brand
    )
      continue;
    if (
      !found ||
      (row.checked_on ?? '') > (found.checked_on ?? '') ||
      (row.checked_on === found.checked_on && (row.check_id ?? '') > (found.check_id ?? ''))
    )
      found = row;
  }
  return found;
}

/** The row a scope shows for a metric in a week: the roll-up, or the prompt's latest check. */
export function scopeRow(
  rows: readonly MetricRow[],
  scope: ViewScope,
  week: string,
  metric: MetricName,
  brand: string | null,
  branded = false,
): MetricRow | undefined {
  if (scope.prompt)
    return promptRow(rows, { week, prompt: scope.prompt, metric, engine: scope.engine, brand });
  return findMetric(rows, {
    week,
    metric,
    brand_id: brand,
    engine: scope.engine,
    intent: scope.intent,
    language: scope.language,
    branded,
  });
}

export interface TileView {
  readonly metric: TileMetric;
  readonly label: string;
  /** "38.1%", or the reason there is no number ("Not enough runs"). */
  readonly value: string;
  readonly hasValue: boolean;
  /** "35.7% to 39.8%": the lowest and highest run. */
  readonly range: string | null;
  /** "294 valid answers of 300". */
  readonly basis: string | null;
  readonly lastWeek: string | null;
  /** "+7.3 points", "0.3 places higher" or "no change". */
  readonly change: string | null;
  /** The verdict in words, as the change is written: "within normal swing", "real change". */
  readonly verdict: string | null;
  readonly pill: VerdictPill | null;
}

export function tileView(
  metric: TileMetric,
  current: MetricRow | undefined,
  previous: MetricRow | undefined,
  clientName: string,
): TileView {
  const label = METRIC_LABELS[metric];
  if (!current)
    return {
      metric,
      label,
      value: METRIC_STATE_LABELS.not_checked,
      hasValue: false,
      range: null,
      basis: null,
      lastWeek: null,
      change: null,
      verdict: null,
      pill: null,
    };
  const result = current.result;
  const before = previous?.result.value ?? null;
  const hasValue = result.value !== null;
  const change = hasValue && before !== null ? changeWords(metric, result.value ?? 0, before) : null;
  return {
    metric,
    label,
    value: formatMetric(metric, result),
    hasValue,
    range: formatRange(metric, result.range),
    basis: hasValue ? basisWords(metric, result, clientName) : null,
    lastWeek: previous ? formatMetric(metric, previous.result) : null,
    change,
    verdict: change !== null && result.verdict ? VERDICT_LABELS[result.verdict] : null,
    pill: verdictPill(metric, result, previous?.result),
  };
}

/** The four tiles of a scope in a week, against the week before (F2-12). */
export function tileViews(
  rows: readonly MetricRow[],
  scope: ViewScope,
  week: string,
  lastWeek: string,
  client: { readonly id: string; readonly name: string },
): TileView[] {
  return TILE_METRICS.map((metric) =>
    tileView(
      metric,
      scopeRow(rows, scope, week, metric, client.id),
      scopeRow(rows, scope, lastWeek, metric, client.id),
      client.name,
    ),
  );
}

// The trend ---------------------------------------------------------------------------------------

export interface TrendPoint {
  readonly week: string;
  /** Null where the week has no number: the line breaks there. */
  readonly value: number | null;
  readonly low: number | null;
  readonly high: number | null;
  /** What the band is: the bootstrap interval over 20 or more prompts, else the runs' range. */
  readonly band: 'bootstrap' | 'runs' | null;
  /** The value, or the reason there is none, in words. */
  readonly text: string;
  readonly range: string | null;
}

/** The weekly points of one metric, oldest first (F2-12). */
export function trendPoints(
  rows: readonly MetricRow[],
  scope: ViewScope,
  weeks: readonly string[],
  metric: TileMetric,
  clientId: string,
): TrendPoint[] {
  return [...weeks].sort().map((week) => {
    const row = scopeRow(rows, scope, week, metric, clientId);
    const result = row?.result;
    const band = result?.bootstrap ? 'bootstrap' : result?.range ? 'runs' : null;
    const interval = result?.bootstrap ?? result?.range ?? null;
    return {
      week,
      value: result?.value ?? null,
      low: interval?.[0] ?? null,
      high: interval?.[1] ?? null,
      band,
      text: result ? formatMetric(metric, result) : METRIC_STATE_LABELS.not_checked,
      range: result ? formatRange(metric, result.range) : null,
    };
  });
}

export interface TrendMarker {
  readonly letter: string;
  readonly week: string;
  readonly text: string;
}

/** "PipeLoop, Briskly and Salesmint". */
export const listed = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;

/**
 * The chart's markers (F2-12, F2-20, SP-36): a model label that changed, two labels in one week
 * (that engine's numbers split by label), prompts re-marked branded or not (the headline restarts
 * there), and every tracked brand moving the same way at once (most likely the engine, not the
 * brands). Lettered in time order. A chart of one engine shows that engine's markers and the
 * re-marked prompts; one of all engines shows them all. A report calls the client by its name. A prompt
 * whose text is not known is counted rather than quoted.
 */
export function trendMarkers(
  annotations: readonly MetricRow[],
  weeks: readonly string[],
  promptText: (promptId: string) => string | undefined,
  chartEngine: Engine | null = null,
  client = 'the client',
): TrendMarker[] {
  const inRange = new Set(weeks);
  const events: { week: string; text: string }[] = [];
  for (const row of annotations) {
    if (row.grain !== 'week' || !inRange.has(row.week)) continue;
    const shown =
      chartEngine === null ||
      row.engine === chartEngine ||
      (row.engine === null && row.metric !== 'brands_moved');
    if (!shown) continue;
    const detail = row.detail ?? {};
    const labels = Array.isArray(detail.labels) ? detail.labels.map(String) : [];
    const previous = Array.isArray(detail.previous) ? detail.previous.map(String) : [];
    const engine = row.engine ? ENGINE_LABELS[row.engine] : 'An engine';
    if (row.metric === 'model_label_changed')
      events.push({
        week: row.week,
        text: `${engine}’s model label changed from ${listed(previous)} to ${listed(labels)}.`,
      });
    if (row.metric === 'model_two_labels')
      events.push({
        week: row.week,
        text: `${engine} answered with two model labels (${listed(labels)}), so its numbers are split by label this week.`,
      });
    if (row.metric === 'branded_remarked') {
      const left = Array.isArray(detail.left) ? detail.left.map(String) : [];
      const joined = Array.isArray(detail.joined) ? detail.joined.map(String) : [];
      const quote = (ids: string[]) => {
        const texts = ids.flatMap((id) => promptText(id) ?? []);
        const rest = ids.length - texts.length;
        const others = `${rest}${texts.length > 0 ? ' other' : ''} ${rest === 1 ? 'question' : 'questions'}`;
        return listed([...texts.map((text) => `“${text}”`), ...(rest > 0 ? [others] : [])]);
      };
      const parts = [
        left.length > 0
          ? `${quote(left)} now ${left.length === 1 ? 'names' : 'name'} ${client} and left the headline`
          : '',
        joined.length > 0
          ? `${quote(joined)} no longer ${joined.length === 1 ? 'names' : 'name'} ${client} and joined it`
          : '',
      ].filter(Boolean);
      events.push({ week: row.week, text: `${parts.join('; ')}. The headline numbers restart here.` });
    }
    if (row.metric === 'brands_moved') {
      const where = row.engine ? `on ${ENGINE_LABELS[row.engine]}` : 'across all engines';
      const count = Array.isArray(detail.brands) ? detail.brands.length : 0;
      events.push({
        week: row.week,
        text: `Every tracked brand’s mention rate ${detail.direction === 'up' ? 'rose' : 'fell'} at once ${where} (${count} brands): most likely the engine changed, not the brands.`,
      });
    }
  }
  events.sort((a, b) => a.week.localeCompare(b.week) || a.text.localeCompare(b.text));
  return events.map((event, index) => ({ ...event, letter: String.fromCharCode(65 + (index % 26)) }));
}
