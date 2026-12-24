import { ENGINE_NAMES, listWords, plural } from '@cq/audit';
import { changeSentence } from './headline';
import type { ClientReport, MetricLine, MonthlyReport, WeeklyReport } from './report';
import { quote, type PeriodWords } from './words';

/*
 * The summary in fixed sentences (F6-08, F6-09): what stands in a report when no model could write one,
 * or when what it wrote failed a check. Three to five sentences from the report's own numbers.
 */

type Unwritten<R extends ClientReport> = Omit<R, 'summary'>;

const line = (report: { readonly metrics: readonly MetricLine[] }, metric: MetricLine['metric']) =>
  report.metrics.find((each) => each.metric === metric);

const baselineSentences = (report: Unwritten<ClientReport>, questions: string): string[] => {
  const share = line(report, 'share_of_voice');
  const rate = line(report, 'mention_rate');
  return [
    `This is ${report.short}’s baseline report.`,
    rate && rate.now.value !== null
      ? `${report.short} is named in ${rate.now.text} of answers to ${questions}${
          share && share.now.value !== null ? `, with a share of voice of ${share.now.text}` : ''
        }.`
      : 'There are too few answers for a number yet.',
    'Changes and verdicts start once there are two checks to compare.',
  ];
};

const movesSentence = (report: Unwritten<ClientReport>, won: number, lost: number): string =>
  won + lost === 0
    ? `${report.short} neither won nor lost a question on any engine.`
    : `${report.short} won ${plural(won, 'question-engine pair')} and lost ${lost}.`;

export function monthlyTemplate(
  report: Unwritten<MonthlyReport>,
  questions: string,
  words: PeriodWords,
): string[] {
  if (report.baseline) return baselineSentences(report, questions);
  const share = line(report, 'share_of_voice');
  const rate = line(report, 'mention_rate');
  const real = report.engines.filter((engine) => engine.verdict === 'real_change');
  const moved = report.beforeAfter.find(
    (row) => row.verdict === 'real_change' && row.shares && row.pill.tone === 'better',
  );
  const { moves, actions } = report;
  return [
    share && share.now.value !== null
      ? `${report.short}’s share of voice ${changeSentence(share, words)}.`
      : `There are too few answers ${words.during} for a share of voice.`,
    ...(real.length === 0
      ? report.engines.some((engine) => engine.verdict === 'within_normal_swing')
        ? ['No single engine moved by more than normal swing.']
        : []
      : [
          `By engine, the real changes were ${listWords(
            real.map(
              (engine) => `${ENGINE_NAMES[engine.engine]} (${engine.before?.text} to ${engine.now.text})`,
            ),
          )}.`,
        ]),
    ...(rate && rate.now.value !== null ? [`Its mention rate ${changeSentence(rate, words)}.`] : []),
    ...(moves && moves.compared > 0 ? [movesSentence(report, moves.won, moves.lost)] : []),
    ...(moved?.shares
      ? [
          `On the ${plural(moved.questions, 'question')} the action ${quote(moved.title)} targets, ${report.short} was named in ${moved.shares.after} of runs after it, up from ${moved.shares.before} before.`,
        ]
      : actions.done > 0
        ? [`${plural(actions.done, 'action was', 'actions were')} completed.`]
        : []),
  ];
}

export function weeklyTemplate(
  report: Unwritten<WeeklyReport>,
  questions: string,
  words: PeriodWords,
): string[] {
  if (report.baseline) return baselineSentences(report, questions);
  const lines = (['share_of_voice', 'mention_rate'] as const).flatMap((metric) => {
    const found = line(report, metric);
    return found ? [found] : [];
  });
  const { won, lost, done } = report.counts;
  return [
    ...lines.map(
      (each, index) =>
        `${index === 0 ? `${report.short}’s` : 'Its'} ${each.label.toLowerCase()} ${
          each.now.value === null
            ? `has no number ${words.during}: ${each.now.text.toLowerCase()}`
            : changeSentence(each, words)
        }.`,
    ),
    won === null || lost === null
      ? 'No question could be compared with last week.'
      : movesSentence(report, won, lost),
    ...(done > 0 ? [`${plural(done, 'action was', 'actions were')} completed.`] : []),
  ];
}
