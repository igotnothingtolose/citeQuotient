import { ENGINES } from '@cq/core';
import { buildMonthlyReport, buildWeeklyReport, withNarrative, type ClientReport } from '@cq/reports';
import { SAMPLE_MONTHLY, SAMPLE_WEEKLY } from '@cq/reports/sample';
import { describe, expect, it } from 'vitest';
import { portions, REPORT_WEEKS, table } from '../src/spec-report';
import { bandsApart, CHECKS, comparable, reportInputs } from './november';

/*
 * The acceptance fixture of step 13 (section 5): the eleven weeks `pnpm seed:spec` writes for Corvana CRM,
 * put through the metric layer as the worker does, give the November report that F6 describes and the
 * demo report shows, and nothing in it is stated by the fixture itself.
 */

function reportOf<R extends ClientReport>(made: { report: R } | { failure: string }): R {
  if ('failure' in made) throw new Error(`no report: ${made.failure}`);
  return made.report;
}

const inputs = reportInputs();
const NOVEMBER = reportOf(buildMonthlyReport(inputs.monthly));
const LAST_WEEK = reportOf(buildWeeklyReport(inputs.weekly));
const { sentences } = SAMPLE_MONTHLY.summary;

describe('F6’s sample report for Corvana CRM, November 2026', () => {
  it('rose from 11% to 14%, on ChatGPT, with Gemini flat', () => {
    expect(NOVEMBER.headline).toBe('Share of voice rose from 11% to 14% in November');
    expect(
      NOVEMBER.metrics.map(({ label, now, before, change, pill }) => [
        label,
        before?.text,
        now.text,
        change,
        pill?.text,
      ]),
    ).toEqual([
      ['Share of voice', '11.0%', '14.0%', '+3.0 points', 'Real change'],
      ['Mention rate', '28.0%', '34.8%', '+6.8 points', 'Real change'],
      ['Average position', '3.4', '3.2', '0.2 places higher', 'Within normal swing'],
      ['Citation rate', '12.5%', '13.4%', '+0.9 points', 'Within normal swing'],
    ]);
    expect(
      NOVEMBER.engines.map(({ engine, now, before, verdict }) => [engine, before?.text, now.text, verdict]),
    ).toEqual([
      ['chatgpt', '8.5%', '14.8%', 'real_change'],
      ['gemini', '9.1%', '9.3%', 'within_normal_swing'],
      ['ai_overview', '12.4%', '14.6%', 'within_normal_swing'],
      ['ai_mode', '13.8%', '16.9%', 'within_normal_swing'],
    ]);
    expect(NOVEMBER.trend.weeks.map((week) => week.text)).toEqual([
      ...['9.6%', '9.9%'],
      ...['10.4%', '10.7%', '10.9%', '11.3%', '11.9%'],
      ...['13.1%', '14.2%', '15.0%', '13.6%'],
    ]);
  });

  it('won five question-engine cells and lost two', () => {
    const moves = NOVEMBER.moves!;
    const cells = (list: typeof moves.wins) =>
      list.flatMap(({ text, engines }) => engines.map(({ engine }) => `${text}: ${engine}`));
    expect([moves.won, moves.lost]).toEqual([5, 2]);
    expect(cells(moves.wins)).toEqual([
      'best CRM for small business in India: chatgpt',
      'best CRM for small business in India: ai_overview',
      'top CRM tools for sales teams in India: chatgpt',
      'best CRM software for startups in India: ai_mode',
      'CRM under ₹1,000 a month: ai_overview',
    ]);
    expect(cells(moves.losses)).toEqual([
      'best free CRM for small business: gemini',
      'CRM for real estate agents in India: ai_overview',
    ]);
  });

  it('says how AI speaks of each brand, and of the client where it is asked for', () => {
    expect(
      NOVEMBER.brands.map(({ name, share, positive, phrases }) => [
        name,
        share.text,
        positive.text,
        ...phrases.map(({ text, count }) => `${text} (${count})`),
      ]),
    ).toEqual([
      ['PipeLoop', '28.1%', '64%', 'simple pipeline (162)', 'WhatsApp integration (147)'],
      ['Briskly', '20.6%', '58%', 'generous free plan (205)', 'easy to set up (90)'],
      ['Salesmint', '16.4%', '47%', 'GST-ready invoicing (151)', 'built for Indian SMEs (74)'],
      ['Corvana', '14.0%', '41%', 'affordable (83)', 'basic reporting (35)'],
    ]);
    const branded = NOVEMBER.branded!;
    expect(branded.questions).toHaveLength(3);
    expect([branded.named.text, branded.namedShare, branded.positive.text]).toEqual([
      '136 of 140',
      '97%',
      '71%',
    ]);
    expect(branded.wrong).toMatchObject([
      { claim: '₹499 a month', engine: 'chatgpt', gone: true, note: 'not seen on ChatGPT since 19 Nov' },
    ]);
  });

  it('counts the pages cited, the actions done and what they did', () => {
    const { share, pages } = NOVEMBER.cited;
    expect([share.now.text, share.before?.text]).toEqual(['3.5%', '3.3%']);
    expect(pages.map(({ label, answers, engines, change }) => [label, answers, engines, change])).toEqual([
      ['corvana.com/features/whatsapp', 64, 4, 22],
      ['corvana.com/pricing', 41, 3, 9],
      ['corvana.com/blog/crm-for-real-estate', 6, 1, -3],
    ]);
    expect([NOVEMBER.actions.done, NOVEMBER.actions.won]).toEqual([3, 1]);
    const [listing, faq] = NOVEMBER.beforeAfter;
    expect(listing).toMatchObject({
      questions: 6,
      before: '17 of 288 runs (5.9%)',
      after: '49 of 288 runs (17.0%)',
      verdict: 'real_change',
    });
    expect(faq).toMatchObject({
      questions: 3,
      before: '22 of 144 runs (15.3%)',
      verdict: 'too_early_to_tell',
    });
  });

  it('dates the change of Gemini’s model, and says how it was measured', () => {
    expect(NOVEMBER.events).toContainEqual({
      letter: 'E',
      on: '2026-11-19',
      day: '19 Nov',
      text: 'Gemini’s model label changed from 3.5 Flash-Lite to 4 Hydrogen.',
    });
    expect(NOVEMBER.method[0]).toContain('25 questions that don’t name Corvana × 4 engines × 3 runs');
    expect(NOVEMBER.method[0]).toContain('1,176 of 1,200 answers returned');
    expect(NOVEMBER.method[0]).toContain('Asked from India, desktop, in English.');
  });

  it('is the sample the pages, the emails and the PDF are tested with', () => {
    expect(comparable(withNarrative(NOVEMBER, sentences))).toEqual(comparable(SAMPLE_MONTHLY));
    expect(comparable(LAST_WEEK)).toEqual(comparable(SAMPLE_WEEKLY));
    expect(bandsApart(NOVEMBER, SAMPLE_MONTHLY)).toBeLessThan(0.001);
    expect(bandsApart(LAST_WEEK, SAMPLE_WEEKLY)).toBeLessThan(0.001);
  });

  it('takes the summary a model would write, and none with a number or a quote of its own', () => {
    expect(withNarrative(NOVEMBER, sentences).summary).toEqual({ by: 'model', sentences, instead: null });
    const planted = (sentence: string) =>
      withNarrative(NOVEMBER, [...sentences.slice(0, -1), sentence]).summary;
    expect(planted('Gemini named Corvana in 41 more answers.')).toEqual({
      ...NOVEMBER.summary,
      instead: 'number',
    });
    expect(planted('AI calls Corvana “the smart choice”.')).toEqual({
      ...NOVEMBER.summary,
      instead: 'phrase',
    });
  });
});

describe('the answers behind it', () => {
  it('are 28 questions a week on 4 engines, 3 runs each, some of which did not come back', () => {
    expect(CHECKS).toHaveLength(28 * REPORT_WEEKS.length);
    for (const check of CHECKS)
      expect(check.answers.map(({ engine, run }) => `${engine} ${run}`)).toEqual(
        ENGINES.flatMap((engine) => [1, 2, 3].map((run) => `${engine} ${run}`)),
      );
    const missing = CHECKS.flatMap((check) => check.answers).filter((answer) => answer.status !== 'ok');
    expect(new Set(missing.map(({ status, modelLabel }) => `${status} ${modelLabel}`))).toEqual(
      new Set(['error null']),
    );
  });

  it('say word for word what they are said to say', () => {
    for (const { answers } of CHECKS)
      for (const { markdown, extraction } of answers) {
        for (const { quote } of extraction?.claims ?? []) expect(markdown).toContain(quote);
        for (const { name, phrases } of extraction?.brands ?? [])
          for (const words of [name, ...(phrases ?? [])]) expect(markdown).toContain(words);
      }
  });
});

describe('sharing whole numbers out', () => {
  it('keeps the total, and gives what rounding leaves to the largest rests', () => {
    expect(portions(10, [1, 1, 1])).toEqual([4, 3, 3]);
    expect(portions(7, [5, 0, 2])).toEqual([5, 0, 2]);
    expect(portions(0, [1, 2])).toEqual([0, 0]);
  });

  it('keeps a table’s rows and columns', () => {
    const cells = table([5, 3, 4], [6, 2, 4]);
    expect(cells.map((row) => row.reduce((sum, cell) => sum + cell, 0))).toEqual([5, 3, 4]);
    expect([0, 1, 2].map((at) => cells.reduce((sum, row) => sum + row[at]!, 0))).toEqual([6, 2, 4]);
    expect(() => table([1], [2])).toThrow('add up');
  });
});
