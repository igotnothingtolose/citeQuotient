import { BEFORE_AFTER_MIN_AFTER_WEEKS, BEFORE_AFTER_MIN_RUNS, type BeforeAfterWindow } from './reports';
import type { FixEvidence } from './source-gaps';
import { mdcForPrompts } from './stats';
import { METRIC_STATE_LABELS, VERDICT_LABELS, type Interval, type MetricValue, type Verdict } from './value';

/*
 * Numbers in words, the one way every screen, export and report writes them (step 08 sections 4.4
 * and 4.7; SP-34, DR-02, F2-11). Rates are fractions from 0 to 1 and show as percentages with one
 * decimal; average position shows with one decimal; a change is the difference of the values as
 * shown, in points or places, with its verdict in words.
 */

/** The four headline metrics, in the order the tiles show them (F2-12). */
export const TILE_METRICS = ['mention_rate', 'share_of_voice', 'average_position', 'citation_rate'] as const;
export type TileMetric = (typeof TILE_METRICS)[number];

export const METRIC_LABELS = {
  mention_rate: 'Mention rate',
  share_of_voice: 'Share of voice',
  average_position: 'Average position',
  citation_rate: 'Citation rate',
  citation_share: 'Citation share',
  cited_not_named: 'Cited but not named',
  sentiment_positive: 'Positive',
  sentiment_neutral: 'Neutral',
  sentiment_negative: 'Negative',
  coverage: 'Coverage',
} as const;

/** Below this many non-branded prompts a project is warned to add more (F2-05). */
export const MIN_PROMPTS_FOR_PRECISION = 25;

const COUNT = new Intl.NumberFormat('en-US');

/** Whole numbers with thousands separators: 24829 → "24,829". */
export const formatCount = (value: number): string => COUNT.format(Math.round(value));

const DOLLARS = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

/** Millionths of a US dollar in dollars and cents: 42,209,300 → "$42.21" (`formatMicros` keeps every digit). */
export const formatDollars = (micros: number): string => DOLLARS.format(micros / 1_000_000);

/** A rate as a percentage: 0.38095 → "38.1%" (one decimal unless asked otherwise). */
export function formatPercent(value: number, decimals = 1): string {
  return `${(value * 100).toFixed(decimals)}%`;
}

const isPosition = (metric: string): boolean => metric === 'average_position';

/** A value in its metric's unit: "38.1%" for a rate, "3.1" for an average position. */
export function formatValue(metric: string, value: number, decimals = 1): string {
  return isPosition(metric) ? value.toFixed(1) : formatPercent(value, decimals);
}

/** A metric as shown: its value, or its state in words, never a zero (SP-35). */
export function formatMetric(
  metric: string,
  result: Pick<MetricValue, 'value' | 'state'>,
  decimals = 1,
): string {
  if (result.value !== null) return formatValue(metric, result.value, decimals);
  return result.state ? METRIC_STATE_LABELS[result.state] : METRIC_STATE_LABELS.not_checked;
}

/** The lowest and highest run (F2-19): "35.7% to 39.8%" or "2.9 to 3.4"; null without one. */
export function formatRange(metric: string, range: Interval | null): string | null {
  if (!range) return null;
  return `${formatValue(metric, range[0])} to ${formatValue(metric, range[1])}`;
}

/**
 * What a tile's number rests on (DR-02): "294 valid answers of 300", "789 brand mentions",
 * "112 answers naming Corvana", "262 answers that show sources".
 */
export function basisWords(metric: string, result: MetricValue, brandName: string): string {
  switch (metric) {
    case 'share_of_voice':
      return `${formatCount(result.denominator ?? 0)} brand mentions`;
    case 'average_position':
      return `${formatCount(result.denominator ?? 0)} answers naming ${brandName}`;
    case 'citation_rate':
      return `${formatCount(result.denominator ?? 0)} answers that show sources`;
    default:
      return `${formatCount(result.n_valid)} valid answers of ${formatCount(result.n_requested)}`;
  }
}

/** The difference of two values as shown: points for rates, places for positions; 0 when they show the same. */
export function shownDifference(metric: string, current: number, previous: number): number {
  const shown = (value: number) =>
    isPosition(metric) ? Math.round(value * 10) / 10 : Math.round(value * 1000) / 10;
  return Math.round((shown(current) - shown(previous)) * 10) / 10;
}

/**
 * A change in words, from the values as shown (F2-11): "+7.3 points" on a tile or "up 7.3 points"
 * in a table; "0.3 places higher" for a position, where a smaller number is a higher place; "no
 * change" when both show the same.
 */
export function changeWords(
  metric: string,
  current: number,
  previous: number,
  style: 'tile' | 'table' = 'tile',
): string {
  const difference = shownDifference(metric, current, previous);
  const size = Math.abs(difference).toFixed(1);
  if (difference === 0) return 'no change';
  if (isPosition(metric))
    return `${size} ${size === '1.0' ? 'place' : 'places'} ${difference < 0 ? 'higher' : 'lower'}`;
  if (style === 'table') return `${difference > 0 ? 'up' : 'down'} ${size} points`;
  return `${difference > 0 ? '+' : '−'}${size} points`;
}

/**
 * A change with its verdict: "+7.3 points, within normal swing" on a tile, "down 11.9 points: real
 * change" in a table, "no change" alone. Null when there is nothing to compare: no value this week
 * or last week. Without a verdict (a partial check, F2-08) the change stands alone.
 */
export function changeWithVerdict(
  metric: string,
  current: Pick<MetricValue, 'value' | 'verdict'>,
  previous: Pick<MetricValue, 'value'> | null | undefined,
  style: 'tile' | 'table' = 'tile',
): string | null {
  if (current.value === null || previous?.value === null || previous?.value === undefined) return null;
  const words = changeWords(metric, current.value, previous.value, style);
  if (words === 'no change' && style === 'table') return words;
  const verdict: Verdict | undefined = current.verdict;
  if (!verdict) return words;
  return `${words}${style === 'table' ? ':' : ','} ${VERDICT_LABELS[verdict]}`;
}

/** The change a project's non-branded prompts need for a metric near 35% to count as real (F2-05): "11.4 points". */
export function mdcWords(prompts: number): string | null {
  const mdc = mdcForPrompts({ prompts });
  return mdc === null ? null : `${(mdc * 100).toFixed(1)} points`;
}

/** Which way a change went, as shown: a higher place is a smaller average position. */
export type ChangeDirection = 'better' | 'worse' | 'none';

export function changeDirection(metric: string, current: number, previous: number): ChangeDirection {
  const difference = shownDifference(metric, current, previous);
  if (difference === 0) return 'none';
  const up = difference > 0;
  return up !== isPosition(metric) ? 'better' : 'worse';
}

/** The verdict's pill, as the prototype draws it (F2-11): its words and its tone. */
export interface VerdictPill {
  readonly text: string;
  readonly tone: 'better' | 'worse' | 'swing' | 'none';
}

/**
 * A change's pill: "Real change" (better or worse), "Within normal swing", "Baseline", "Too early to
 * tell", or "No comparison" without a value last week. A partial check has no verdict and no pill
 * (F2-08), so it returns null; so does a value that is not a number this week.
 */
export function verdictPill(
  metric: string,
  current: Pick<MetricValue, 'value' | 'verdict'>,
  previous: Pick<MetricValue, 'value'> | null | undefined,
): VerdictPill | null {
  if (current.value === null) return null;
  if (previous?.value === null || previous?.value === undefined)
    return { text: 'No comparison', tone: 'none' };
  switch (current.verdict) {
    case 'real_change': {
      const direction = changeDirection(metric, current.value, previous.value);
      return { text: 'Real change', tone: direction === 'worse' ? 'worse' : 'better' };
    }
    case 'within_normal_swing':
      return { text: 'Within normal swing', tone: 'swing' };
    case 'too_early_to_tell':
      return { text: 'Too early to tell', tone: 'none' };
    case 'baseline':
      return { text: 'Baseline', tone: 'none' };
    default:
      return null;
  }
}

/** Said beside every before and after: a change on the questions, never the fix's doing (F5-11, F6-16). */
export const NOT_PROOF = 'This is a change on the targeted questions, not proof the fix alone caused it.';

/** What a before-and-after verdict needs, in words (F5-12). */
export const VERDICT_NEEDS = `A verdict needs at least ${BEFORE_AFTER_MIN_AFTER_WEEKS} weeks of “after” data and ${BEFORE_AFTER_MIN_RUNS} runs in each window.`;

/** "17 of 288 runs (5.9%)". */
export const windowWords = ({ mentions, runs }: BeforeAfterWindow, unit = ' runs'): string =>
  `${formatCount(mentions)} of ${formatCount(runs)}${unit} (${formatPercent(runs === 0 ? 0 : mentions / runs)})`;

/**
 * A fix's before and after in words (F5-12): "Presence on the 6 target questions rose from 17 of 288
 * runs (5.9%) in the 4 weeks before to 49 of 288 (17.0%) in weeks 2 to 5 after." While it is too early
 * for a verdict, what is known so far; `over` says the last of its weeks is in, so no more will come.
 */
export function evidenceWords(
  evidence: Pick<FixEvidence, 'before' | 'after' | 'delta' | 'verdict' | 'left_out'>,
  questions: number,
  over = false,
): string {
  const { before, after, delta, verdict, left_out } = evidence;
  const without =
    left_out === 0
      ? ''
      : left_out === 1
        ? ' 1 question is left out: it was edited, paused or added in these weeks.'
        : ` ${formatCount(left_out)} questions are left out: they were edited, paused or added in these weeks.`;
  if (verdict !== 'real_change' && verdict !== 'within_normal_swing') {
    const known =
      before.runs > 0 ? ` Before: ${windowWords(before)}.` : ' No answers from the 4 weeks before.';
    if (!over) return `${VERDICT_NEEDS}${known}`;
    return `No verdict: ${formatCount(before.runs)} runs in the 4 weeks before and ${formatCount(after.runs)} in weeks 2 to 5 after. ${VERDICT_NEEDS}${without}`;
  }
  const level = delta === null || delta === 0;
  const moved = level ? 'was' : delta > 0 ? 'rose from' : 'fell from';
  const since =
    after.weeks >= 4 || over ? 'in weeks 2 to 5 after' : `in the ${after.weeks} weeks measured since`;
  const targets = questions === 1 ? 'target question' : `${formatCount(questions)} target questions`;
  return `Presence on the ${targets} ${moved} ${windowWords(before)} in the 4 weeks before ${
    level ? 'and' : 'to'
  } ${windowWords(after, '')} ${since}.${without}`;
}
