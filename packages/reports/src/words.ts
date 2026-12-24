import { plural } from '@cq/audit';
import {
  addDays,
  dayStart,
  ENGINES,
  FACT_FIELD_LABELS,
  lastDay,
  RUNS_PER_CHECK,
  utcDay,
  type FactField,
  type ReportPeriod,
} from '@cq/core';

/** The report's dates and periods in words. Days are UTC days, as everywhere (CLAUDE.md rule 9). */

const written = (options: Intl.DateTimeFormatOptions): ((day: string) => string) => {
  const format = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' });
  // Newer time-zone data shortens September to "Sept"; the prototype, and every other month, has three letters.
  return (day) => format.format(dayStart(day)).replace(/\bSept\b/, 'Sep');
};

/** "18 Nov". */
export const shortDay = written({ day: 'numeric', month: 'short' });
/** "18 Nov 2026". */
export const datedDay = written({ day: 'numeric', month: 'short', year: 'numeric' });
/** "1 December 2026". */
export const longDay = written({ day: 'numeric', month: 'long', year: 'numeric' });
/** "Thursday". */
export const weekdayName = written({ weekday: 'long' });
const monthName = written({ month: 'long' });
const monthYear = written({ month: 'long', year: 'numeric' });
const dayNumber = written({ day: 'numeric' });

/** The UTC day of a stored time. */
export const dayOfTime = (iso: string): string => utcDay(new Date(iso));

/** "20 Dec", or "10 Jan 2027" beside days of another year. */
export const dayBeside = (day: string, other: string): string =>
  day.slice(0, 4) === other.slice(0, 4) ? shortDay(day) : datedDay(day);

/** "30 Nov to 6 Dec 2026", "23 to 29 Nov 2026": what the two days share is said once. */
const daysWords = (from: string, last: string): string => {
  const start =
    from.slice(0, 7) === last.slice(0, 7)
      ? dayNumber(from)
      : from.slice(0, 4) === last.slice(0, 4)
        ? shortDay(from)
        : datedDay(from);
  return `${start} to ${datedDay(last)}`;
};

/** "5, 12, 19 and 26 November 2026", "29 October and 5 November 2026". */
export function dayList(days: readonly string[]): string {
  const sorted = [...days].sort();
  const parts = sorted.map((day, index) => {
    const next = sorted[index + 1];
    if (next?.slice(0, 7) === day.slice(0, 7)) return dayNumber(day);
    if (next?.slice(0, 4) === day.slice(0, 4)) return `${dayNumber(day)} ${monthName(day)}`;
    return longDay(day);
  });
  return parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** What a report calls its period and the one before it. */
export interface PeriodWords {
  /** "November 2026", "30 Nov to 6 Dec 2026". */
  readonly label: string;
  /** Headings: "November" beside "October", "This week" beside "Last week". */
  readonly now: string;
  readonly before: string;
  /** In a sentence: "in November", "in November so far", "this week". */
  readonly during: string;
  readonly earlier: string;
}

export function periodWords(period: ReportPeriod, soFar: boolean): PeriodWords {
  const extra = soFar ? ' so far' : '';
  if (period.kind === 'weekly')
    return {
      label: daysWords(period.from, lastDay(period)),
      now: 'This week',
      before: 'Last week',
      during: `this week${extra}`,
      earlier: 'last week',
    };
  const before = addDays(period.from, -1);
  return {
    label: monthYear(period.from),
    now: monthName(period.from),
    before: monthName(before),
    during: `in ${monthName(period.from)}${extra}`,
    earlier: `in ${monthName(before)}`,
  };
}

/** A report's name in the archive and on its tab: "November 2026 report", "Weekly summary · week of 30 Nov". */
export function reportTitle(
  period: Pick<ReportPeriod, 'kind' | 'from'>,
  { soFar = false, baseline = false }: { readonly soFar?: boolean; readonly baseline?: boolean } = {},
): string {
  const name =
    period.kind === 'weekly'
      ? `Weekly summary · week of ${shortDay(period.from)}`
      : `${monthYear(period.from)}${baseline ? ' baseline report' : ' report'}`;
  return `${name}${soFar ? ' so far' : ''}`;
}

/** A fact's kind inside a sentence: "wrong price", and "wrong fact" for what has no name. */
export const factWord = (field: FactField): string =>
  field === 'other' ? 'fact' : FACT_FIELD_LABELS[field].toLowerCase();

/** An address as people write it: "corvana.com/pricing". */
export const addressWords = (url: string): string =>
  url
    .replace(/^https?:\/\/(?:www\.)?/i, '')
    .replace(/[?#].*$/, '')
    .replace(/\/$/, '');

/** Somebody's own words in quotation marks; marks inside them become single ones. */
export const quote = (text: string): string => `“${text.replaceAll('“', '‘').replaceAll('”', '’')}”`;

/** "25 questions that don’t name Corvana", "1 question that doesn’t name Corvana". */
export const openQuestions = (count: number, client: string): string =>
  `${plural(count, 'question')} that ${count === 1 ? 'doesn’t' : 'don’t'} name ${client}`;

/** What was asked, for the summary: how many questions, on how many engines, how often. */
export const askedWords = (count: number, client: string): string =>
  `${openQuestions(count, client)}, on ${ENGINES.length} engines, ${RUNS_PER_CHECK} runs each`;
