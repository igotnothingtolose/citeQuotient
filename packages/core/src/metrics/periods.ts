import { SENTIMENT_GATE, type GateResult } from '../extraction';
import { dayStart } from '../reports';
import type { Engine } from '../scope';
import type { TileMetric } from './display';
import { isValid, namedIn, type MetricAnswer } from './input';
import { gatedSentiment, rollupAnswers, type CheckOfWeek } from './materialise';
import { monthOnMonth, weekKey } from './reports';
import { Z_95, meanChangeTest } from './stats';
import {
  averagePosition,
  citationRate,
  citationShare,
  designEffectFor,
  mentionRate,
  phraseCounts,
  positionMoments,
  shareOfVoice,
  type MetricOptions,
  type PhraseCount,
} from './tracking';
import { withVerdict, type MetricValue, type Verdict } from './value';

/*
 * A calendar month's numbers (step 13; F6-05, F6-13; SP-34): the same metric functions as a week's, over
 * every answer of the month, so a value's range is the lowest and highest of its runs and its change is
 * tested against the month before. A month is not an average of weeks: each answer counts once.
 */

/** A closed check of a period with its answers. */
export interface PeriodCheck<A extends { readonly run: number }> extends CheckOfWeek {
  /** Asked once a day rather than three times a week. */
  readonly daily: boolean;
  readonly answers: readonly A[];
}

/**
 * The answers a period's totals count: every one of a weekly prompt, and of a daily prompt its last 3
 * days of each week, as runs 1 to 3 (S06-06), so it weighs as much as a weekly one in a month too.
 */
export function periodAnswers<A extends { readonly run: number }>(checks: readonly PeriodCheck<A>[]): A[] {
  const weeks = new Map<string, PeriodCheck<A>[]>();
  for (const check of checks) {
    const week = weekKey(dayStart(check.checked_on));
    weeks.set(week, [...(weeks.get(week) ?? []), check]);
  }
  return [...weeks.keys()].sort().flatMap((week) => {
    const of = weeks.get(week) ?? [];
    const daily = new Set(of.filter((check) => check.daily).map((check) => check.prompt_id));
    return rollupAnswers<A, PeriodCheck<A>>(of, (prompt) => daily.has(prompt)).flatMap(
      ({ answers }) => answers,
    );
  });
}

/** The four headline metrics, and the citation share a report shows beside its cited pages (F6-04). */
export type PeriodMetric = TileMetric | 'citation_share';

const MEASURES: Readonly<
  Record<
    PeriodMetric,
    (answers: readonly MetricAnswer[], brand: string, options: MetricOptions) => MetricValue
  >
> = {
  mention_rate: mentionRate,
  share_of_voice: shareOfVoice,
  average_position: averagePosition,
  citation_rate: (answers, _brand, options) => citationRate(answers, options),
  citation_share: (answers, _brand, options) => citationShare(answers, options),
};

/** A value over a period, with its verdict against the period before. */
export interface PeriodValue {
  readonly value: MetricValue;
  /** Null in a baseline report, which has nothing to compare with (F6-14). */
  readonly previous: MetricValue | null;
}

/**
 * A metric over a period's answers against the one before (F6-13): "real change" only when the
 * clustered test clears 95% (z_eff > 1.96). No verdict without a value on both sides.
 */
export function periodValue(
  metric: PeriodMetric,
  current: readonly MetricAnswer[],
  before: readonly MetricAnswer[] | null,
  brand: string,
  options: MetricOptions = {},
): PeriodValue {
  const value = MEASURES[metric](current, brand, options);
  const previous = before === null ? null : MEASURES[metric](before, brand, options);
  if (before === null || value.value === null || !previous || previous.value === null)
    return { value, previous };
  const deff = designEffectFor([...before, ...current], options.rho);
  let verdict: Verdict;
  if (metric === 'average_position') {
    const test = meanChangeTest(positionMoments(before, brand), positionMoments(current, brand), deff);
    verdict = test !== null && test.z_eff > Z_95 ? 'real_change' : 'within_normal_swing';
  } else {
    verdict = monthOnMonth(
      { x: previous.numerator ?? 0, n: previous.denominator ?? 0 },
      { x: value.numerator ?? 0, n: value.denominator ?? 0 },
      deff,
    ).verdict;
  }
  return { value: withVerdict(value, verdict), previous };
}

/** How a period's answers describe one brand (F6-04). */
export interface BrandOverPeriod {
  /** Valid answers that name it. */
  readonly mentions: number;
  readonly share_of_voice: MetricValue;
  readonly positive: MetricValue;
  /** Engines whose sentiment labels failed step 05's check, and are left out of `positive`. */
  readonly labels_held: readonly Engine[];
  /** The phrases used most, each with the answers that use it. */
  readonly phrases: readonly PhraseCount[];
}

export function brandOverPeriod(
  answers: readonly MetricAnswer[],
  brand: string,
  options: MetricOptions & {
    readonly phrases?: number;
    readonly gate?: Readonly<Record<Engine, GateResult>>;
  } = {},
): BrandOverPeriod {
  const { value, detail } = gatedSentiment(
    answers,
    brand,
    'positive',
    null,
    options,
    options.gate ?? SENTIMENT_GATE,
  );
  return {
    mentions: answers.filter((answer) => isValid(answer) && namedIn(answer, brand) !== undefined).length,
    share_of_voice: shareOfVoice(answers, brand, options),
    positive: value,
    labels_held: detail?.labels_held ?? [],
    phrases: phraseCounts(answers, brand, options.phrases),
  };
}
