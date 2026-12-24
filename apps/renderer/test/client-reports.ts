import { ENGINES, REPORT_COMMENT_MAX, REPORT_COMMENT_PLACES } from '@cq/core';
import { clientReportBranding, type MonthlyReport } from '@cq/reports';
import { SAMPLE_MONTHLY, SAMPLE_SENDER } from '@cq/reports/sample';
import { LOGO, question, times } from './reports';

/*
 * Client reports to print (step 13): the requirements' example, one with as much in every block as a
 * month can give, in Hindi, and one that is wordier than its pages.
 */

const product = { name: 'CiteQuotient', url: 'https://app.citequotient.com' };

export const AGENCY = clientReportBranding({
  whiteLabel: true,
  workspaceName: 'Northlight',
  branding: { ...SAMPLE_SENDER, logo: LOGO },
  ownerEmail: 'priya@northlight.example',
  product,
});
export const OURS = clientReportBranding({
  whiteLabel: false,
  workspaceName: 'Corvana',
  branding: null,
  ownerEmail: 'asha@corvana.example',
  product,
});

const answer = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

function fullest(report: MonthlyReport): MonthlyReport {
  const { brands, branded, cited, actions, beforeAfter, events } = report;
  const moved = (from: number) =>
    times(18, (index) => ({
      text: `${question(from + index)} (${from + index})`,
      language: 'hi' as const,
      engines: ENGINES.map((engine, at) => ({ engine, answer: answer(4 * (from + index) + at) })),
    }));
  return {
    ...report,
    events: times(8, (index) => ({ ...events[index % 4]!, letter: 'ABCDEFGH'[index]! })),
    moves: { compared: 800, won: 72, lost: 72, unsettled: 64, wins: moved(100), losses: moved(200) },
    brands: [...['Ledgerly Books', 'Dealnest'].map((name) => ({ ...brands[0]!, name })), ...brands],
    branded: {
      ...branded!,
      questions: times(12, (index) => ({ text: `${question(index)} (${index})`, language: 'hi' })),
      wrong: (['chatgpt', 'gemini', 'ai_mode'] as const).map((engine) => ({
        ...branded!.wrong![0]!,
        engine,
      })),
    },
    cited: { ...cited, more: 41 },
    actions: {
      ...actions,
      done: 13,
      lines: times(8, (index) => ({
        ...actions.lines[index % 4]!,
        title: `${actions.lines[index % 4]!.title} (${index})`,
      })),
      more: 5,
    },
    beforeAfter: times(5, (index) => ({
      ...beforeAfter[index % 2]!,
      title: `${beforeAfter[index % 2]!.title} (${index})`,
    })),
  };
}

/** The fullest month with questions and titles about as long as they may be: more than four pages hold. */
function wordiest(report: MonthlyReport): MonthlyReport {
  const long = (index: number) =>
    `${'Which CRM software should a small distribution business in India choose '.repeat(3)}${index}?`;
  const lengthen = (questions: NonNullable<MonthlyReport['moves']>['wins']) =>
    questions.map((moved, index) => ({ ...moved, text: long(index) }));
  const { events, moves, branded, actions, beforeAfter } = report;
  return {
    ...report,
    events: events.map((event, index) => ({ ...event, text: `Action done: ${long(index)}` })),
    moves: { ...moves!, wins: lengthen(moves!.wins), losses: lengthen(moves!.losses) },
    branded: {
      ...branded!,
      questions: branded!.questions.map((asked, index) => ({ ...asked, text: long(index) })),
    },
    actions: { ...actions, lines: actions.lines.map((line, index) => ({ ...line, title: long(index) })) },
    beforeAfter: beforeAfter.map((line, index) => ({ ...line, title: long(index) })),
  };
}

export const CORVANA = SAMPLE_MONTHLY;
export const FULLEST = fullest(SAMPLE_MONTHLY);
export const WORDIEST = wordiest(FULLEST);

/** A comment at every place that takes one, each as long as it may be. */
export const COMMENTS: Readonly<Record<string, string>> = Object.fromEntries(
  REPORT_COMMENT_PLACES.map((place) => [
    place,
    'We were listed on the CRM roundup in mid-October, so expect the full effect in December. '
      .repeat(5)
      .slice(0, REPORT_COMMENT_MAX)
      .trim(),
  ]),
);
