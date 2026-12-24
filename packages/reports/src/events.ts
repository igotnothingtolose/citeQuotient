import { ENGINE_NAMES, plural } from '@cq/audit';
import { trendMarkers, type ClaimStory } from '@cq/core';
import type { ReportInput } from './input';
import type { ReportEvent } from './report';
import type { TrendOfReport } from './trend';
import { dayBeside, dayOfTime, factWord } from './words';

/*
 * "What changed" (F6-03; step 13 section 4.2): what happened over the weeks of the trend, dated and
 * lettered on the chart. A change of an engine's model and a week without answers always stand there
 * (F6-14, SP-36), so nobody reads the engine's doing, or a gap, as the brand's.
 */

/** More would push the page's own numbers out. */
export const EVENTS_SHOWN = 8;

interface Happening {
  readonly on: string;
  readonly text: string;
  /** Kept first when there are too many: 0 for what explains the line itself. */
  readonly rank: number;
}

/** A title as it is written, without the full stop somebody may have put after it. */
export const plainTitle = (title: string): string => title.trim().replace(/\.+$/, '');

export function reportEvents(
  input: Pick<ReportInput, 'rows' | 'questions' | 'fixes' | 'client' | 'period'>,
  { trend, days, gaps }: TrendOfReport,
  gone: readonly ClaimStory[] = [],
  /** Events before this day are no news any more, and take no letter. */
  since = '',
): ReportEvent[] {
  const first = trend.weeks[0]?.on;
  if (first === undefined) return [];
  const { period, client } = input;
  const texts = new Map(input.questions.map((question) => [question.id, question.text]));
  const within = (day: string): boolean => day >= first && day >= since && day < period.to;

  const happened: Happening[] = [
    ...trendMarkers(input.rows, [...days.keys()], (id) => texts.get(id), null, client.short).map(
      ({ week, text }) => ({ on: days.get(week) ?? week, text, rank: 0 }),
    ),
    ...gaps.map(({ week, reason }) => ({
      on: days.get(week) ?? week,
      text: `${reason} this week, so the line has a gap and nothing is compared with it.`,
      rank: 0,
    })),
    ...gone.map((story) => ({
      on: story.last_seen,
      text: `The last day ${ENGINE_NAMES[story.engine]} gave a wrong ${factWord(story.fact_field)}, “${story.claimed_value}”.`,
      rank: 1,
    })),
    ...input.fixes.flatMap((fix) =>
      fix.done_at === null
        ? []
        : [
            {
              on: dayOfTime(fix.done_at),
              text: `Action done: ${plainTitle(fix.title)}.${
                fix.questions > 0 ? ` It targets ${plural(fix.questions, 'tracked question')}.` : ''
              }`,
              rank: 2,
            },
          ],
    ),
  ].filter(({ on }) => within(on));

  const kept = [...happened]
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        Number(b.on >= period.from) - Number(a.on >= period.from) ||
        b.on.localeCompare(a.on),
    )
    .slice(0, EVENTS_SHOWN);
  return kept
    .sort((a, b) => a.on.localeCompare(b.on) || a.rank - b.rank || a.text.localeCompare(b.text))
    .map(({ on, text }, index) => ({
      letter: String.fromCharCode(65 + index),
      on,
      day: dayBeside(on, period.from),
      text,
    }));
}
