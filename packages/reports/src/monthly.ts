import { ENGINE_NAMES, listWords, plural } from '@cq/audit';
import {
  addDays,
  dayStart,
  ENGINES,
  formatCount,
  MARKET_LABELS,
  metricAnswerOf,
  isValid,
  periodAnswers,
  periodValue,
  previousPeriod,
  RUNS_PER_CHECK,
  weekKey,
  weeksOf,
  type MetricAnswer,
  type TileMetric,
} from '@cq/core';
import { beforeAfterLines, reportActions } from './actions';
import { reportEvents } from './events';
import { compared, metricLine } from './figures';
import { monthlyHeadline } from './headline';
import type { MonthlyInput, ReportCheck } from './input';
import { languageWords, reportMethod } from './method';
import { reportMoves } from './moves';
import { brandedBlock, brandLines, citedBlock, goneFacts, wrongFacts } from './perception';
import type { EngineLine, MonthlyReport, ReportFailure } from './report';
import { monthlyTemplate } from './template';
import { reportTrend } from './trend';
import { askedWords, openQuestions, periodWords } from './words';

/** In the demo report's order: a month is about the share of voice. */
const MONTH_METRICS = [
  'share_of_voice',
  'mention_rate',
  'average_position',
  'citation_rate',
] as const satisfies readonly TileMetric[];

/** The answers its numbers count: the questions that do not name the client (F6-05). */
const headlineAnswers = (checks: readonly ReportCheck[]): MetricAnswer[] =>
  periodAnswers(checks.filter((check) => !check.branded)).map(metricAnswerOf);

/** The month's last week goes on after it, and a question asked every day had only just begun it. */
function unfinishedWeek({ checks, period }: Pick<MonthlyInput, 'checks' | 'period'>): string | null {
  const last = weeksOf(period).at(-1);
  if (last === undefined || addDays(last, 7) <= period.to) return null;
  return checks.some((check) => check.daily && weekKey(dayStart(check.checked_on)) === last) ? last : null;
}

const engineNote = (lines: readonly EngineLine[]): string => {
  const real = lines.filter((line) => line.verdict === 'real_change');
  const judged = lines.filter((line) => line.verdict !== null);
  if (judged.length === 0) return 'The four engines side by side, each over its own answers.';
  if (real.length === 0) return 'Every engine stayed within normal swing.';
  const names = listWords(real.map((line) => ENGINE_NAMES[line.engine]));
  return real.length === judged.length
    ? `A real change on ${names}.`
    : `A real change on ${names}. The others stayed within normal swing.`;
};

/** The full report of a month, frozen (F6-03, F6-04, F6-07), or why there is none. */
export function buildMonthlyReport(
  input: MonthlyInput,
): { readonly report: MonthlyReport } | { readonly failure: ReportFailure } {
  const { period, soFar, client, project } = input;
  const words = periodWords(period, soFar);
  const now = headlineAnswers(input.checks);
  if (!now.some(isValid)) return { failure: 'no_answers' };
  const drawn = reportTrend(input, words, unfinishedWeek(input));
  // The first month of all, not one that follows a pause: that one says what it cannot compare.
  const baseline =
    input.before.length === 0 &&
    !drawn.trend.weeks.some((week) => week.on < period.from && week.value !== null);
  const before = baseline ? null : headlineAnswers(input.before);
  const options = { rho: input.rho, bootstrap: false };

  const values = MONTH_METRICS.map((metric) => {
    const { value, previous } = periodValue(metric, now, before, client.id, options);
    return { metric, now: value, before: previous };
  });
  const engines = ENGINES.map((engine): EngineLine => {
    const own = (answers: readonly MetricAnswer[]) => answers.filter((answer) => answer.engine === engine);
    const { value, previous } = periodValue(
      'share_of_voice',
      own(now),
      before && own(before),
      client.id,
      options,
    );
    return { engine, ...compared('share_of_voice', value, previous) };
  });
  const moves = baseline
    ? null
    : reportMoves({
        rows: input.rows,
        period,
        previous: previousPeriod(period),
        clientId: client.id,
        questions: input.questions,
        checks: input.checks,
      });
  const brands = brandLines(input, now);
  const branded = brandedBlock(input);
  const cited = citedBlock(input, baseline);

  const asked = (checks: readonly ReportCheck[]) => new Set(checks.map((check) => check.prompt_id));
  const everyQuestion = asked(input.checks);
  const open = asked(input.checks.filter((check) => !check.branded));
  const questions = input.questions.filter((question) => everyQuestion.has(question.id));
  const counted = (answers: readonly MetricAnswer[]) =>
    `${formatCount(answers.filter(isValid).length)} of ${formatCount(answers.length)} answers`;

  const unwritten: Omit<MonthlyReport, 'summary'> = {
    version: 1,
    kind: 'monthly',
    from: period.from,
    to: period.to,
    soFar,
    baseline,
    madeAt: input.madeAt.toISOString(),
    title: `${words.label}${baseline ? ' baseline report' : ' report'}${soFar ? ' so far' : ''}`,
    client: project.name,
    short: client.short,
    market: project.market,
    eyebrow: `${baseline ? 'Baseline report' : 'Monthly report'} · ${words.label}${soFar ? ' so far' : ''}`,
    headline: monthlyHeadline(values, baseline, client.short, words),
    subline: [
      project.name,
      plural(everyQuestion.size, 'tracked question'),
      `${ENGINES.length} engines`,
      `${MARKET_LABELS[project.market]}, ${languageWords(questions)}`,
    ].join(' · '),
    asked: askedWords(open.size, client.short),
    periods: { now: words.now, before: words.before },
    metrics: values.map((each) => metricLine(each.metric, each.now, each.before, client.short)),
    basis: `Based on ${counted(now)} ${words.during}${
      before === null ? '' : ` and ${counted(before)} ${words.earlier}`
    }, from ${RUNS_PER_CHECK} runs per question on each engine every week.`,
    trend: drawn.trend,
    events: reportEvents(input, drawn, goneFacts(wrongFacts(input))),
    engines,
    engineNote: engineNote(engines),
    moves,
    brands: brands.lines,
    brandNote: brands.note,
    branded,
    cited,
    actions: reportActions(input.fixes, period, input.madeAt),
    beforeAfter: beforeAfterLines(input.fixes, period, input.madeAt),
    method: reportMethod(input, now, before, words, drawn.resampled),
    evidence: evidenceOf(moves, branded),
  };
  const template = monthlyTemplate(unwritten, openQuestions(open.size, 'it'), words);
  return { report: { ...unwritten, summary: { by: 'template', sentences: template, instead: 'no_model' } } };
}

/** The links of the answers its pages open, each once. */
function evidenceOf(moves: MonthlyReport['moves'], branded: MonthlyReport['branded']): string[] {
  const links = [
    ...[...(moves?.wins ?? []), ...(moves?.losses ?? [])].flatMap((question) =>
      question.engines.map((engine) => engine.answer),
    ),
    ...(branded?.wrong ?? []).map((wrong) => wrong.answer),
  ];
  return [...new Set(links.filter((link): link is string => link !== null))];
}
