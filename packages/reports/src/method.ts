import { listWords, MARKET_IN_WORDS, plural } from '@cq/audit';
import {
  BOOTSTRAP_RESAMPLES,
  coverage,
  coverageByEngine,
  ENGINES,
  ENGINE_LABELS,
  formatCount,
  LANGUAGE_LABELS,
  LANGUAGES,
  RUNS_PER_CHECK,
  type Engine,
  type Language,
  type MetricAnswer,
  type ModelLabel,
  type RhoByEngine,
  designEffectFor,
} from '@cq/core';
import type { MonthlyInput, ReportCheck, ReportQuestion } from './input';
import { checkDays } from './perception';
import { dayList, longDay, openQuestions, weekdayName, type PeriodWords } from './words';

/*
 * "How we measured" (DR-01, DR-02, SP-36): what was asked, when and where, how many answers came back
 * and from which models, and what "real" means, in the words of the test that was really made.
 */

/** Days written out one by one; a daily question's month is told by its first and last. */
const DAYS_LISTED = 8;

/** "every Thursday: 5, 12, 19 and 26 November 2026", "on 21 days from 1 to 30 November 2026". */
export function daysAsked(checks: readonly Pick<ReportCheck, 'checked_on'>[]): string {
  const days = checkDays(checks);
  const [first, last] = [days[0], days.at(-1)];
  if (first === undefined || last === undefined) return 'on no day';
  if (days.length > DAYS_LISTED)
    return `on ${formatCount(days.length)} days from ${longDay(first)} to ${longDay(last)}`;
  const weekdays = new Set(days.map(weekdayName));
  const [weekday] = weekdays;
  return weekdays.size === 1 && days.length > 1
    ? `every ${weekday}: ${dayList(days)}`
    : `on ${dayList(days)}`;
}

/** "English", "English, Hindi and Hinglish", in the order the product lists them. */
export function languageWords(questions: readonly Pick<ReportQuestion, 'language'>[]): string {
  const used = new Set<Language>(questions.map((question) => question.language));
  return listWords(
    LANGUAGES.filter((language) => used.has(language)).map((language) => LANGUAGE_LABELS[language]),
  );
}

/** The models behind the answers, as each engine names them (SP-36); empty while there are no answers. */
export function modelWords(labels: readonly ModelLabel[]): string {
  const answering = ENGINES.filter((engine) => labels.some((entry) => entry.engine === engine));
  const own = (engine: Engine): string[] =>
    labels.flatMap((entry) => (entry.engine === engine && entry.label !== null ? [entry.label] : []));
  const named = answering.flatMap((engine) => {
    const names = own(engine);
    return names.length > 0 ? [`${ENGINE_LABELS[engine]} ${listWords(names)}`] : [];
  });
  const silent = answering
    .filter((engine) => own(engine).length === 0)
    .map((engine) => ENGINE_LABELS[engine]);
  return [
    ...(named.length === 0 ? [] : [`Models as the engines name them: ${named.join('; ')}.`]),
    ...(silent.length === 0
      ? []
      : [`${listWords(silent)} ${silent.length === 1 ? 'does' : 'do'} not say which model answers.`]),
  ].join(' ');
}

export function reportMethod(
  input: Pick<MonthlyInput, 'checks' | 'questions' | 'client' | 'project' | 'period' | 'rho'>,
  answers: readonly MetricAnswer[],
  before: readonly MetricAnswer[] | null,
  words: PeriodWords,
  /** The trend's band comes from resampling the questions. */
  resampled: boolean,
): string[] {
  const { client, project } = input;
  const headline = input.checks.filter((check) => !check.branded);
  const asked = (checks: readonly ReportCheck[]) => new Set(checks.map((check) => check.prompt_id));
  const [open, branded] = [asked(headline), asked(input.checks.filter((check) => check.branded))];
  const daily = asked(headline.filter((check) => check.daily));
  const all = coverage(answers);
  const byEngine = coverageByEngine(answers);
  const deff = designEffect(answers, before, input.rho);
  return [
    [
      `${openQuestions(open.size, client.short)} × ${ENGINES.length} engines × ${RUNS_PER_CHECK} runs, checked ${daysAsked(headline)}.`,
      ...(daily.size === 0
        ? []
        : [
            `${plural(daily.size, 'question is', 'questions are')} asked every day and ${daily.size === 1 ? 'counts' : 'count'} with the last 3 days of each week, as much as a weekly one.`,
          ]),
      `${formatCount(all.numerator ?? 0)} of ${formatCount(all.denominator ?? 0)} answers returned: ${listWords(
        ENGINES.map((engine) => `${ENGINE_LABELS[engine]} ${formatCount(byEngine[engine].numerator ?? 0)}`),
      )}.`,
      `Asked from ${MARKET_IN_WORDS[project.market]}, ${project.device}, in ${languageWords(
        input.questions.filter((question) => open.has(question.id) || branded.has(question.id)),
      )}.`,
      ...(branded.size === 0
        ? []
        : [
            `${plural(branded.size, 'question that names', 'questions that name')} ${client.short} ${branded.size === 1 ? 'is' : 'are'} tracked too and reported on page 3, outside the headline numbers.`,
          ]),
      modelWords(all.model_labels),
    ]
      .filter(Boolean)
      .join(' '),
    [
      `Ranges show the lowest and highest of the ${RUNS_PER_CHECK} runs.`,
      ...(resampled
        ? [
            `The band on the chart is a 95% bootstrap interval, from drawing the questions again at random ${formatCount(BOOTSTRAP_RESAMPLES)} times.`,
          ]
        : []),
      ...(before === null
        ? ['Changes and verdicts start with the next report, once there is a period to compare with.']
        : [
            `A change is called real only when a statistical test of ${words.now} against ${words.before}, adjusted for repeat runs (design effect ${deff}), clears 95% confidence; anything less is within normal swing.`,
          ]),
      'Before and after shows what moved on an action’s target questions; it does not prove the action alone caused it.',
    ].join(' '),
  ];
}

const designEffect = (
  answers: readonly MetricAnswer[],
  before: readonly MetricAnswer[] | null,
  rho: RhoByEngine | undefined,
): string => designEffectFor([...(before ?? []), ...answers], rho).toFixed(1);
