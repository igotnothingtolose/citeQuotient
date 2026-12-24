import { addDays, dayStart, HEADLINE, trendPoints, utcDay, weeksOf, type TrendPoint } from '@cq/core';
import type { ReportInput } from './input';
import type { ReportTrend, TrendWeek } from './report';
import { datedDay, shortDay, type PeriodWords } from './words';

/*
 * The weekly share of voice up to the report's last day (F6-03, F6-13), from the metric layer's stored
 * weeks. Each stands on the day its questions were asked. A week that was not checked keeps its place
 * and breaks the line there (F6-14): a line drawn across it would be a guess.
 */

/** The weeks a report's trend goes back at most. */
export const TREND_WEEKS = 12;

export interface TrendOfReport {
  readonly trend: ReportTrend;
  /** The Mondays drawn, oldest first, and the day each stands on. */
  readonly days: ReadonlyMap<string, string>;
  /** The weeks without a number, by their Monday. */
  readonly gaps: readonly { readonly week: string; readonly reason: string }[];
  /** A week's band is an interval from resampling its questions: the method explains it then. */
  readonly resampled: boolean;
}

/** The weekday (0 for Monday) most weeks were asked on last. */
function usualDay(checkedOn: ReadonlyMap<string, string>): number {
  const counts = new Map<number, number>();
  for (const [week, day] of checkedOn) {
    const offset = Math.round((dayStart(day).getTime() - dayStart(week).getTime()) / 86_400_000);
    counts.set(offset, (counts.get(offset) ?? 0) + 1);
  }
  return [...counts].sort(([a, x], [b, y]) => y - x || a - b)[0]?.[0] ?? 0;
}

/** What the chart draws: "Line: the week’s value over 3 runs. Band: lowest to highest run." */
export const bandWords = (points: readonly Pick<TrendPoint, 'band'>[]): string => {
  const kinds = new Set(points.flatMap((point) => point.band ?? []));
  const runs = 'lowest to highest run';
  const bootstrap = 'the 95% interval over the questions';
  if (kinds.size === 0) return 'Line: the week’s value.';
  return `Line: the week’s value over 3 runs. Band: ${
    kinds.size === 2
      ? `${bootstrap}, or ${runs} in weeks with under 20`
      : kinds.has('bootstrap')
        ? bootstrap
        : runs
  }.`;
};

export function reportTrend(
  input: Pick<ReportInput, 'period' | 'madeAt' | 'rows' | 'checkedOn' | 'client'>,
  words: PeriodWords,
  /** A week that goes on after the period and is not to be drawn, because it had only just begun. */
  unfinished: string | null = null,
): TrendOfReport {
  const { period, checkedOn, client } = input;
  const usual = usualDay(checkedOn);
  const dayOf = (week: string): string => checkedOn.get(week) ?? addDays(week, usual);
  const tomorrow = addDays(utcDay(input.madeAt), 1);
  const end = tomorrow < period.to ? tomorrow : period.to;
  const weeks = weeksOf({ from: addDays(period.to, -7 * TREND_WEEKS), to: period.to })
    .filter((week) => week !== unfinished && dayOf(week) < end)
    .slice(-TREND_WEEKS);
  const all = trendPoints(input.rows, HEADLINE, weeks, 'share_of_voice', client.id);
  const first = all.findIndex((point) => point.value !== null);
  const points = first === -1 ? [] : all.slice(first);

  const drawn = points.map((point): TrendWeek => ({
    on: dayOf(point.week),
    value: point.value,
    low: point.low,
    high: point.high,
    text: point.text,
    range: point.range,
  }));
  return {
    trend: {
      weeks: drawn,
      from: period.from,
      to: drawn.at(-1)?.on ?? period.from,
      period: words.now,
      band: bandWords(points),
      label: trendLabel(drawn, client.short),
    },
    days: new Map(points.map((point) => [point.week, dayOf(point.week)])),
    gaps: points
      .filter((point) => point.value === null)
      .map((point) => ({ week: point.week, reason: point.text })),
    resampled: points.some((point) => point.band === 'bootstrap'),
  };
}

function trendLabel(weeks: readonly TrendWeek[], client: string): string {
  const known = weeks.filter((week) => week.value !== null);
  const [first, last] = [known[0], known.at(-1)];
  if (!first || !last) return `Weekly share of voice for ${client}: no week has a number yet.`;
  if (known.length === 1)
    return `Weekly share of voice for ${client}: ${first.text} on ${datedDay(first.on)}, its only week so far.`;
  const highest = known.reduce((top, week) => ((week.value ?? 0) > (top.value ?? 0) ? week : top));
  const gaps = weeks.length - known.length;
  return [
    `Weekly share of voice for ${client} from ${datedDay(first.on)} to ${datedDay(last.on)}:`,
    `${first.text} at the start, ${last.text} at the end and ${highest.text} at its highest, on ${shortDay(highest.on)}.`,
    ...(gaps === 0 ? [] : [gaps === 1 ? 'One week has no number.' : `${gaps} weeks have no number.`]),
  ].join(' ');
}
