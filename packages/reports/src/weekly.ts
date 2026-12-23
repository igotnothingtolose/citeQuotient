import {
  addDays,
  ENGINES,
  HEADLINE,
  previousPeriod,
  RUNS_PER_CHECK,
  scopeRow,
  stateValue,
  TILE_METRICS,
} from '@cq/core';
import { doneIn } from './actions';
import { reportEvents } from './events';
import { metricLine } from './figures';
import { weeklyHeadline } from './headline';
import type { WeeklyInput } from './input';
import { countedQuestions, reportMoves } from './moves';
import type { ReportFailure, WeeklyReport } from './report';
import { weeklyTemplate } from './template';
import { reportTrend } from './trend';
import { askedWords, longDay, openQuestions, periodWords, shortDay, weekdayName } from './words';

/** Events older than this many days before the week are the last summaries' news. */
const NEWS_DAYS = 7;

/**
 * The one-screen summary of a week, frozen (F6-03, F6-07): the four tiles exactly as the overview shows
 * them, from the week's stored rows and their verdicts (SP-34).
 */
export function buildWeeklyReport(
  input: WeeklyInput,
): { readonly report: WeeklyReport } | { readonly failure: ReportFailure } {
  const { period, soFar, client, project } = input;
  const words = periodWords(period, soFar);
  const lastWeek = previousPeriod(period);
  const drawn = reportTrend(input, words);
  const baseline = !drawn.trend.weeks.some((week) => week.on < period.from && week.value !== null);

  const values = TILE_METRICS.map((metric) => {
    const row = (week: string) => scopeRow(input.rows, HEADLINE, week, metric, client.id)?.result;
    return {
      metric,
      now: row(period.from) ?? stateValue('not_checked'),
      before: baseline ? null : (row(lastWeek.from) ?? stateValue('not_checked')),
    };
  });
  const asked = countedQuestions(input.rows, period);
  if (asked.length === 0 && values.every(({ now }) => now.value === null)) return { failure: 'no_answers' };
  const moves = baseline
    ? null
    : reportMoves({
        rows: input.rows,
        period,
        previous: lastWeek,
        clientId: client.id,
        questions: input.questions,
      });
  const checked = input.checkedOn.get(period.from);
  const questions = openQuestions(asked.length, client.short);

  const unwritten: Omit<WeeklyReport, 'summary'> = {
    version: 1,
    kind: 'weekly',
    from: period.from,
    to: period.to,
    soFar,
    baseline,
    madeAt: input.madeAt.toISOString(),
    title: `Weekly summary · week of ${shortDay(period.from)}`,
    client: project.name,
    short: client.short,
    market: project.market,
    eyebrow: `Weekly summary · ${words.label}${soFar ? ' so far' : ''}`,
    headline: weeklyHeadline(values, baseline, client.short, words),
    subline: [
      project.name,
      questions,
      `${ENGINES.length} engines × ${RUNS_PER_CHECK} runs`,
      ...(checked ? [`checked ${weekdayName(checked)}, ${longDay(checked)}`] : []),
    ].join(' · '),
    asked: askedWords(asked.length, client.short),
    periods: { now: words.now, before: words.before },
    metrics: values.map((each) => metricLine(each.metric, each.now, each.before, client.short)),
    trend: drawn.trend,
    events: reportEvents(input, drawn).filter((event) => event.on >= addDays(period.from, -NEWS_DAYS)),
    evidence: [],
    counts: {
      won: moves && moves.compared > 0 ? moves.won : null,
      lost: moves && moves.compared > 0 ? moves.lost : null,
      done: doneIn(input.fixes, period),
    },
    liveView: input.liveView,
  };
  return {
    report: {
      ...unwritten,
      summary: {
        by: 'template',
        sentences: weeklyTemplate(unwritten, questions, words),
        instead: 'no_model',
      },
    },
  };
}
