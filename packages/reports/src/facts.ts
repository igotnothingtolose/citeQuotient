import { ENGINE_NAMES, plural } from '@cq/audit';
import { ENGINE_LABELS, VERDICT_LABELS } from '@cq/core';
import type { ClientReport, Compared, MonthlyReport } from './report';
import { quote } from './words';

/*
 * What the summary may say (step 13 section 4.4): the report's own numbers in the report's own words,
 * one fact at a time. The model is given these and nothing else, and its sentences are checked against
 * them, so a number in the summary is always a number on the page.
 */

export interface Fact {
  readonly text: string;
  /** A sentence that uses its numbers has to say what they measure, with one of these. */
  readonly about: readonly string[];
  /** A move it states: the values as shown, which way it went, and whether it is a real change. */
  readonly move?: {
    readonly from: string;
    readonly to: string;
    readonly way: 'up' | 'down' | 'level';
    readonly real: boolean;
  };
}

export interface NarrativeSource {
  readonly facts: readonly Fact[];
  /** Everything the summary may put in quotation marks (F6-09): phrases, questions, titles, claims. */
  readonly quotes: readonly string[];
  /** Pairs won and lost, where the report counts them. */
  readonly moves: { readonly won: number; readonly lost: number } | null;
}

/** What the events of a report are about: actions and their questions, models, wrong facts and gaps. */
const EVENT_WORDS = ['action', 'target', 'question', 'model', 'wrong', 'old', 'week', 'brand'] as const;

const ABOUT_METRIC = {
  share_of_voice: ['share of voice'],
  mention_rate: ['mention rate', 'named in', 'mentioned in'],
  average_position: ['position', 'place'],
  citation_rate: ['citation rate', 'citing', 'cite'],
} as const;

/** "14.0% in November (13.2% to 14.9% across runs), 11.0% in October: +3.0 points, real change". */
function comparedFact(
  subject: string,
  value: Compared,
  periods: ClientReport['periods'],
  about: readonly string[],
  /** A smaller number is a higher place. */
  lowerIsBetter = false,
): Fact[] {
  const { now, before, change, verdict } = value;
  if (now.value === null)
    return [{ text: `${subject}: ${now.text.toLowerCase()} for ${periods.now}.`, about }];
  const range = now.range ? ` (${now.range} across the runs)` : '';
  if (before === null || before.value === null)
    return [{ text: `${subject}: ${now.text} for ${periods.now}${range}.`, about }];
  const up = lowerIsBetter ? now.value < before.value : now.value > before.value;
  return [
    {
      text: `${subject}: ${now.text} for ${periods.now}${range}, ${before.text} for ${periods.before}: ${[
        change,
        verdict === 'baseline' ? 'no verdict yet' : verdict && VERDICT_LABELS[verdict],
      ]
        .filter(Boolean)
        .join(', ')}.`,
      about,
      move: {
        from: before.text,
        to: now.text,
        way: now.text === before.text ? 'level' : up ? 'up' : 'down',
        real: verdict === 'real_change',
      },
    },
  ];
}

export function narrativeSource(report: Omit<ClientReport, 'summary'>): NarrativeSource {
  const whole = report as ClientReport;
  const shared: Fact[] = [
    { text: `The report: ${report.title}, for ${report.client}, called ${report.short}.`, about: [] },
    { text: `Asked: ${report.asked}.`, about: ['question', 'engine', 'run'] },
    ...(report.soFar ? [{ text: 'Its period is not over yet: every number is “so far”.', about: [] }] : []),
    ...(report.baseline
      ? [{ text: 'It is the baseline: there is nothing before it to compare with.', about: [] }]
      : []),
    ...report.metrics.flatMap((line) =>
      comparedFact(
        line.label,
        line,
        report.periods,
        ABOUT_METRIC[line.metric],
        line.metric === 'average_position',
      ),
    ),
    ...report.events.map((event) => ({ text: `${event.day}: ${event.text}`, about: EVENT_WORDS })),
  ];
  if (whole.kind === 'weekly') {
    const { won, lost, done } = whole.counts;
    return {
      facts: [
        ...shared,
        ...(won === null || lost === null ? [] : [movesFact(report.short, won, lost)]),
        { text: `${plural(done, 'action')} completed this week.`, about: ['action'] },
      ],
      quotes: titlesIn(shared),
      moves: won === null || lost === null ? null : { won, lost },
    };
  }
  return {
    facts: [...shared, ...monthFacts(whole)],
    quotes: [...titlesIn(shared), ...monthQuotes(whole)],
    moves: whole.moves && whole.moves.compared > 0 ? { won: whole.moves.won, lost: whole.moves.lost } : null,
  };
}

const movesFact = (client: string, won: number, lost: number): Fact => ({
  text: `${client} won ${plural(won, 'question-engine pair')} and lost ${lost}.`,
  about: ['won', 'lost', 'pair'],
});

const marked = (text: string): string[] => [...text.matchAll(/“([^”]+)”/g)].map((match) => match[1] ?? '');
/** What stands in quotation marks in a fact: the claims and questions of "What changed". */
const titlesIn = (facts: readonly Fact[]): string[] => facts.flatMap((fact) => marked(fact.text));

function monthFacts(report: MonthlyReport): Fact[] {
  const { moves, actions, branded, cited, periods } = report;
  return [
    ...report.engines.flatMap((line) =>
      comparedFact(`Share of voice on ${ENGINE_NAMES[line.engine]}`, line, periods, [
        ENGINE_LABELS[line.engine].toLowerCase(),
      ]),
    ),
    ...(moves && moves.compared > 0 ? [movesFact(report.short, moves.won, moves.lost)] : []),
    ...(moves?.wins ?? []).map((question) => ({
      text: `Won: ${quote(question.text)} on ${question.engines.map((each) => ENGINE_NAMES[each.engine]).join(' and ')}.`,
      about: [],
    })),
    ...(moves?.losses ?? []).map((question) => ({
      text: `Lost: ${quote(question.text)} on ${question.engines.map((each) => ENGINE_NAMES[each.engine]).join(' and ')}.`,
      about: [],
    })),
    ...report.brands.map((brand) => ({
      text: `${brand.name}${brand.client ? ' (the client)' : ' (a rival)'}: ${brand.share.text} share of voice, positive ${brand.positive.text}; phrases used most: ${
        brand.phrases
          .map((phrase) => `${quote(phrase.text)} in ${plural(phrase.count, 'answer')}`)
          .join(', ') || 'none'
      }.`,
      about: [brand.name.toLowerCase()],
    })),
    ...(branded === null
      ? []
      : [
          {
            text: `On the ${plural(branded.questions.length, 'question')} that name ${report.short}: named in ${branded.named.text} answers${
              branded.namedShare ? ` (${branded.namedShare})` : ''
            }, positive ${branded.positive.text}.`,
            about: [`name ${report.short.toLowerCase()}`, `naming ${report.short.toLowerCase()}`],
          },
          ...(branded.wrong ?? []).map((wrong) => ({
            text: `Wrong ${wrong.field.toLowerCase()} ${quote(wrong.claim)}: ${wrong.gone ? 'gone, ' : 'still said, '}${wrong.note}.`,
            about: ['wrong', 'old', 'claim'],
          })),
        ]),
    ...comparedFact(`${report.short}’s own pages among all citations`, cited.share, periods, [
      'citations',
      'own pages',
    ]),
    {
      text: `${plural(actions.done, 'action')} completed in ${periods.now}, ${actions.won} confirmed as won.`,
      about: ['action'],
    },
    ...report.beforeAfter.map((row) => ({
      text: `On the ${plural(row.questions, 'question')} targeted by ${quote(row.title)}, done ${row.done}: named in ${row.before} in the 4 weeks before; after: ${row.after}. ${row.pill.text}.`,
      about: ['target'],
      ...(row.shares
        ? {
            move: {
              from: row.shares.before,
              to: row.shares.after,
              way:
                row.shares.before === row.shares.after
                  ? ('level' as const)
                  : parseFloat(row.shares.after) > parseFloat(row.shares.before)
                    ? ('up' as const)
                    : ('down' as const),
              real: row.verdict === 'real_change',
            },
          }
        : {}),
    })),
    ...actions.next.map((next) => ({ text: `Next: ${next}.`, about: ['next'] })),
  ];
}

const monthQuotes = (report: MonthlyReport): string[] => [
  ...report.brands.flatMap((brand) => brand.phrases.map((phrase) => phrase.text)),
  ...[...(report.moves?.wins ?? []), ...(report.moves?.losses ?? [])].map((question) => question.text),
  ...(report.branded?.phrases ?? []).map((phrase) => phrase.text),
  ...(report.branded?.questions ?? []).map((question) => question.text),
  ...(report.branded?.wrong ?? []).map((wrong) => wrong.claim),
  ...[...report.actions.lines, ...report.beforeAfter].flatMap(({ title }) => [title, ...marked(title)]),
];
