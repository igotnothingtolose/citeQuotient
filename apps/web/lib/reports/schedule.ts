import {
  MARKET_TIME_ZONES,
  REPORT_KINDS,
  addDays,
  dueAt,
  nextSendDay,
  periodHolding,
  periodSentOn,
  previousPeriod,
  utcDay,
  type Market,
  type ReportKind,
  type ReportPeriod,
  type ReportSendDay,
} from '@cq/core';
import { periodWords } from '@cq/reports';

/*
 * When a project's reports go out and what they cover, in words (step 13 section 4.3; F6-06).
 */

/** Today in a time zone, as `YYYY-MM-DD`. */
export const dayIn = (timeZone: string, at: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    at,
  );

const weekdayDay = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
    ...options,
  });
const THIS_YEAR = weekdayDay({});
const OTHER_YEAR = weekdayDay({ year: 'numeric' });

/** "Mon 28 Dec", or "Fri 1 Jan 2027" in another year than `now`. */
export const sendDayWords = (day: string, now: Date): string =>
  (day.slice(0, 4) === utcDay(now).slice(0, 4) ? THIS_YEAR : OTHER_YEAR)
    .format(new Date(`${day}T00:00:00Z`))
    .replace(',', '')
    // As in a report's own dates, where every month has three letters.
    .replace(/\bSept\b/, 'Sep');

/** "Next: Fri 1 Jan 2027, covering December 2026." Its day is the project's market's, as its sent day is. */
export function nextSend(on: ReportSendDay, market: Market, now: Date): string {
  const zone = MARKET_TIME_ZONES[market];
  const today = dayIn(zone, now);
  const day = nextSendDay(on, dueAt(today, zone) > now ? today : addDays(today, 1));
  // A Friday's report covers its own week or the one before (S13-01), and which is not known until then.
  const covers =
    on === 'friday'
      ? 'its own week once that week’s checks are in, or else the week before'
      : periodWords(periodSentOn(on, day), false).label;
  return `Next: ${sendDayWords(day, now)}, covering ${covers}.`;
}

/** A month or a week that "Generate now" can report on. */
export interface PeriodOption {
  readonly value: string;
  /** "November 2026", "21 to 27 Dec 2026 so far". */
  readonly label: string;
  /** It is not over yet. */
  readonly soFar: boolean;
}

/** How far back "Generate now" goes; the database takes up to 400 days. */
const PERIODS_BACK: Readonly<Record<ReportKind, number>> = { monthly: 12, weekly: 8 };

/**
 * The periods with something to report, newest first: those that touch a week with numbers. `weeks` are
 * the Mondays of the project's weeks that have some.
 */
export function periodOptions(
  weeks: readonly string[],
  now: Date,
): Readonly<Record<ReportKind, readonly PeriodOption[]>> {
  const today = utcDay(now);
  const of = (kind: ReportKind): PeriodOption[] => {
    const options: PeriodOption[] = [];
    let period: ReportPeriod = periodHolding(kind, today);
    for (let back = 0; back < PERIODS_BACK[kind]; back += 1) {
      const { from, to } = period;
      const soFar = to > today;
      if (weeks.some((week) => week < to && addDays(week, 7) > from))
        options.push({
          value: `${kind}:${from}`,
          label: `${periodWords(period, soFar).label}${soFar ? ' so far' : ''}`,
          soFar,
        });
      period = previousPeriod(period);
    }
    return options;
  };
  return { monthly: of('monthly'), weekly: of('weekly') };
}

/** The period behind an option's value; null for anything that is not the first day of one. */
export function readPeriod(value: string): ReportPeriod | null {
  const [, kindText, from] = /^([a-z]+):(\d{4}-\d{2}-\d{2})$/.exec(value) ?? [];
  const kind = REPORT_KINDS.find((known) => known === kindText);
  if (!kind || !from || Number.isNaN(Date.parse(from))) return null;
  const period = periodHolding(kind, from);
  return period.from === from ? period : null;
}
