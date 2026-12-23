import { formatMetric, shownDifference, type MetricValue, type TileMetric } from '@cq/core';
import type { MetricLine } from './report';
import type { PeriodWords } from './words';

/*
 * The report's headline (F6-03, F6-13): the one thing that changed, or that nothing did. It says "rose"
 * or "fell" only for a real change, because most weeks and months move within normal swing.
 */

const NAMES: Readonly<Record<TileMetric, string>> = {
  share_of_voice: 'Share of voice',
  mention_rate: 'Mention rate',
  average_position: 'Average position',
  citation_rate: 'Citation rate',
};

/** A place is higher when its number is smaller, so it does not "rise". */
export function movedWord(metric: TileMetric, now: number, before: number): string {
  if (metric === 'average_position') return now < before ? 'improved' : 'slipped';
  return now > before ? 'rose' : 'fell';
}

/** Two values as short as they can be and still differ: "11%" and "14%", or "13.4%" and "13.9%". */
function shortest(metric: TileMetric, now: MetricValue, before: MetricValue): [now: string, before: string] {
  const at = (decimals: number): [string, string] => [
    formatMetric(metric, now, decimals),
    formatMetric(metric, before, decimals),
  ];
  const whole = at(0);
  return whole[0] === whole[1] ? at(1) : whole;
}

/** Its numbers, as the metric layer gave them. */
export interface HeadlineValue {
  readonly metric: TileMetric;
  readonly now: MetricValue;
  readonly before: MetricValue | null;
}

const noNumber = (words: PeriodWords): string => `Too few answers ${words.during} for a number`;

/** "Baseline: Corvana named in 13.0% of answers". */
const baselineWords = (values: readonly HeadlineValue[], client: string, words: PeriodWords): string => {
  const rate = values.find((value) => value.metric === 'mention_rate')?.now;
  return rate?.value === null || rate === undefined
    ? noNumber(words)
    : `Baseline: ${client} named in ${formatMetric('mention_rate', rate)} of answers`;
};

/** A month is about the share of voice, and about the mention rate only when nobody was named at all. */
export function monthlyHeadline(
  values: readonly HeadlineValue[],
  baseline: boolean,
  client: string,
  words: PeriodWords,
): string {
  if (baseline) return baselineWords(values, client, words);
  const of = (metric: TileMetric) =>
    values.find((value) => value.metric === metric && value.now.value !== null);
  const value = of('share_of_voice') ?? of('mention_rate');
  if (!value || value.now.value === null) return noNumber(words);
  const { metric, now, before } = value;
  const name = NAMES[metric];
  if (before === null || before.value === null)
    return `${name} was ${formatMetric(metric, now)} ${words.during}`;
  if (now.verdict === 'real_change') {
    const [to, from] = shortest(metric, now, before);
    return `${name} ${movedWord(metric, now.value ?? 0, before.value)} from ${from} to ${to} ${words.during}`;
  }
  return Math.abs(shownDifference(metric, now.value ?? 0, before.value)) < 1
    ? `${name} held at ${formatMetric(metric, now, 0)} ${words.during}`
    : `${name} was ${formatMetric(metric, now, 0)} ${words.during}, within normal swing`;
}

/** A week names its first real change, in the order the tiles stand. */
export function weeklyHeadline(
  values: readonly HeadlineValue[],
  baseline: boolean,
  client: string,
  words: PeriodWords,
): string {
  if (values.every(({ now }) => now.value === null)) return noNumber(words);
  if (baseline) return baselineWords(values, client, words);
  const real = values.find(({ now }) => now.verdict === 'real_change');
  if (real && real.now.value !== null && real.before && real.before.value !== null)
    return `${NAMES[real.metric]} ${movedWord(real.metric, real.now.value, real.before.value)} to ${formatMetric(real.metric, real.now)}, a real change`;
  // A clear move while normal swing is still being measured (S06-05): both numbers, and no verdict.
  const open = values.find(
    ({ now, before }) => now.verdict === 'baseline' && (before?.value ?? null) !== null,
  );
  if (open?.before)
    return `${NAMES[open.metric]} was ${formatMetric(open.metric, open.now)} ${words.during}, against ${formatMetric(open.metric, open.before)} ${words.earlier}`;
  const judged = values.filter(({ now }) => now.verdict === 'within_normal_swing').length;
  if (judged === 0) return `No verdict ${words.during}: there is too little to compare`;
  return judged === values.length
    ? `No real changes ${words.during}; every metric is within normal swing`
    : `No real changes ${words.during}`;
}

/** The sentence a changed metric takes in a summary: "rose from 11.0% to 14.0%, a real change". */
export function changeSentence(line: MetricLine, words: PeriodWords): string {
  const { now, before, verdict } = line;
  if (before === null || before.value === null || now.value === null)
    return `was ${now.text} ${words.during}`;
  if (verdict === 'real_change')
    return `${movedWord(line.metric, now.value, before.value)} from ${before.text} ${words.earlier} to ${now.text} ${words.during}, a real change`;
  const beside = `${now.text} ${words.during} against ${before.text} ${words.earlier}`;
  return `was ${beside}${
    verdict === 'within_normal_swing'
      ? ', within normal swing'
      : verdict === 'baseline'
        ? ', with no verdict yet'
        : ''
  }`;
}
