import { REPORT_COMMENT_PLACES } from '@cq/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildMonthlyReport, clientReportBranding, type ClientReport, type MonthlyReport } from '../src';
import { SAMPLE_BRANDING, SAMPLE_MONTHLY, SAMPLE_SENDER, SAMPLE_WEEKLY } from '../src/sample';
import { ClientReportView, type ReportComments, type ReportViewProps } from '../src/view';
import { monthOf, PIPELOOP, questions, thursdays, world } from './world';

/*
 * The reports as the client reads them (F6-03, F6-04, F6-12, F6-15, DR-01, DR-02): section 5's values,
 * on the demo report's four pages, in the agency's name.
 */

const markupOf = (report: ClientReport, over: Partial<ReportViewProps> = {}): string =>
  renderToStaticMarkup(<ClientReportView report={report} branding={SAMPLE_BRANDING} {...over} />);

const unescape = (text: string): string =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&');
/** What is read on a page: tags become spaces, so cells do not run together. */
const textOf = (markup: string): string =>
  unescape(markup.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .replace(/ ([.,;)])/g, '$1')
    .replace(/\( /g, '(')
    .trim();
const pagesOf = (report: ClientReport, over: Partial<ReportViewProps> = {}): string[] =>
  markupOf(report, over)
    .split('<section class="paper"')
    .slice(1)
    .map((sheet) => textOf(`<section${sheet}`));

const answerHref = (link: string) => `/e/token/${link}`;

describe('the monthly report (section 5, DR-01)', () => {
  const pages = pagesOf(SAMPLE_MONTHLY, { sentOn: '1 December 2026', answerHref });
  const [one, two, three, four] = pages as [string, string, string, string];

  it('has the demo report’s four pages, each headed and numbered', () => {
    expect(pages).toHaveLength(4);
    for (const [index, page] of pages.entries()) {
      expect(page).toContain('Northlight Digital Monthly AI visibility report · Corvana CRM');
      expect(page).toContain(`Northlight Digital · Pune · northlight.example Page ${index + 1} of 4`);
    }
  });

  it('page 1: headline, summary, the weeks and what changed', () => {
    expect(one).toContain('Monthly report · November 2026 Share of voice rose from 11% to 14% in November');
    expect(one).toContain(
      'Corvana CRM · 28 tracked questions · 4 engines · India, English · sent 1 December 2026',
    );
    expect(one).toContain('Corvana’s share of voice rose from 11.0% in October to 14.0% in November');
    expect(one).toContain('Every number was checked against the data before sending.');
    expect(one).toContain('Weekly share of voice Line: the week’s value over 3 runs.');
    expect(one).toContain('17 Sep 9.6% 7.3% to 10.8%');
    expect(one).toContain('26 Nov 13.6% 12.2% to 15.1%');
    expect(one).toContain('Gemini’s model label changed from 3.5 Flash-Lite to 4 Hydrogen.');
    expect(one).toContain('The last day ChatGPT gave a wrong price, “₹499 a month”.');
  });

  it('page 2: four metrics with ranges and verdicts, engines, wins and losses', () => {
    for (const row of [
      'Share of voice 2,921 brand mentions 14.0% 13.2% to 14.8% 11.0% +3.0 points Real change',
      'Mention rate 1,176 valid answers of 1,200 34.8% 33.2% to 37.0% 28.0% +6.8 points Real change',
      'Average position 409 answers naming Corvana 3.2 3.0 to 3.5 3.4 0.2 places higher Within normal swing',
      'Citation rate 940 answers that show sources 13.4% 11.3% to 14.8% 12.5% +0.9 points Within normal swing',
    ])
      expect(two).toContain(row);
    expect(two).toContain(
      'Based on 1,176 of 1,200 answers in November and 1,471 of 1,500 answers in October',
    );
    expect(two).toContain('ChatGPT October 8.5% →, November 14.8% 12.9% to 16.6% · real change');
    expect(two).toContain('Gemini October 9.1% →, November 9.3% 6.4% to 10.6% · within normal swing');
    expect(two).toContain('Won · 5 best CRM for small business in India ChatGPT · AI Overviews');
    expect(two).toContain('CRM under ₹1,000 a month AI Overviews');
    expect(two).toContain('Lost · 2');
  });

  it('page 3: brands, the questions that name the client, cited pages', () => {
    expect(three).toContain('PipeLoop 28.1%');
    expect(three).toMatch(/PipeLoop 28\.1% [\d.% to]+ 64%/);
    expect(three).toMatch(/Corvana 14\.0% [\d.% to]+ 41%/);
    expect(three).toContain('“affordable”');
    expect(three).toContain('“basic reporting”');
    expect(three).toContain('Named in 136 of 140 answers (97%)');
    expect(three).toContain('Positive 71% of mentions');
    expect(three).toContain('Wrong price “₹499 a month” Gone not seen on ChatGPT since 19 Nov');
    expect(three).toContain(
      'Corvana’s own pages: 3.5% of all citations in November against 3.3% in October, within normal swing.',
    );
    expect(three).toMatch(/corvana\.com\/features\/whatsapp 64/);
  });

  it('page 4: actions, before and after, the method and whom to ask', () => {
    expect(four).toContain('3 actions done in November; 1 confirmed as won.');
    expect(four).toContain(
      'Get listed on “Top 10 CRM tools for Indian SMEs”, 14 Oct 6 17 of 288 runs (5.9%) 49 of 288 runs (17.0%) Real change',
    );
    expect(four).toContain(
      'Add FAQ schema to the pricing page, 10 Nov 3 22 of 144 runs (15.3%) Measuring until 20 Dec Too early to tell',
    );
    expect(four).toContain('1,176 of 1,200 answers returned');
    expect(four).toContain('3 questions that name Corvana are tracked too');
    expect(four).toContain('it does not prove the action alone caused it');
    expect(four).toContain(
      'Questions about this report? Northlight Digital is glad to go through it with you: hello@northlight.example.',
    );
  });

  it('opens the answer behind a win, a loss and a wrong fact, and nothing else', () => {
    const links = [...markupOf(SAMPLE_MONTHLY, { answerHref }).matchAll(/href="\/e\/token\/([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(links).toHaveLength(8);
    expect([...links].sort()).toEqual([...SAMPLE_MONTHLY.evidence].sort());
    // Without a link to open them by, the engines' names are plain text.
    expect(markupOf(SAMPLE_MONTHLY)).not.toContain('/e/token');
  });

  it('is marked for the printer, sheet by sheet, and runs no script', () => {
    const markup = markupOf(SAMPLE_MONTHLY);
    expect(markup).toContain('data-printable=""');
    expect(markup.match(/data-sheet=""/g)).toHaveLength(4);
    expect(markup).not.toMatch(/<script|onclick|javascript:/i);
  });
});

describe('the weekly summary (section 4.2)', () => {
  const [page] = pagesOf(SAMPLE_WEEKLY, { sentOn: '30 November 2026' }) as [string];

  it('is one sheet: summary, four tiles with verdicts, trend, counts and the live view', () => {
    expect(pagesOf(SAMPLE_WEEKLY)).toHaveLength(1);
    expect(page).toContain('No real changes this week; every metric is within normal swing');
    expect(page).toContain('Mention rate 33.8% −3.7 points Within normal swing Runs: 29.9% to 39.4%');
    expect(page).toContain('Average position 3.2 no change Within normal swing Runs: 3.1 to 3.5');
    expect(page).toContain('Share of voice, last 11 weeks');
    expect(page).toContain('Questions won 1 Questions lost 1 Actions completed 0');
    expect(markupOf(SAMPLE_WEEKLY)).toContain('href="/live/northlight-digital/sample"');
  });

  it('is never printed: a weekly report is a link only (F6-10)', () => {
    expect(markupOf(SAMPLE_WEEKLY)).not.toContain('data-printable');
  });

  it('explains a “Baseline” beside a change, and has no link without a live view', () => {
    const [first, ...rest] = SAMPLE_WEEKLY.metrics;
    const open: ClientReport = {
      ...SAMPLE_WEEKLY,
      liveView: null,
      metrics: [{ ...first!, verdict: 'baseline', pill: { text: 'Baseline', tone: 'none' } }, ...rest],
    };
    expect(pagesOf(open)[0]).toContain('“Baseline” means no verdict yet');
    expect(pagesOf(open)[0]).not.toContain('live view');
    expect(page).not.toContain('“Baseline”');
  });
});

describe('whose report it is (F6-15)', () => {
  const agencyPages = [markupOf(SAMPLE_MONTHLY, { sentOn: 'x', answerHref }), markupOf(SAMPLE_WEEKLY)];

  it('names our product nowhere on an agency plan', () => {
    for (const markup of agencyPages) expect(markup).not.toMatch(/cite\s*quotient|citequotient/i);
  });

  it('carries the agency’s mark on every page, and its logo when it has one', () => {
    const logo = 'data:image/png;base64,iVBORw0KGgo=';
    const branding = clientReportBranding({
      whiteLabel: true,
      workspaceName: 'Northlight',
      branding: { ...SAMPLE_SENDER, logo },
      ownerEmail: null,
      product: { name: 'CiteQuotient', url: 'https://app.example.com' },
    });
    const markup = markupOf(SAMPLE_MONTHLY, { branding });
    expect(
      markup.match(new RegExp(`<img src="${logo.replace(/[+/]/g, '\\$&')}" alt="Northlight Digital"`, 'g')),
    ).toHaveLength(4);
    expect(markup).toContain('--p-acc:#3a49b8');
  });

  it('is ours on a plan with our branding', () => {
    const branding = clientReportBranding({
      whiteLabel: false,
      workspaceName: 'Solo',
      branding: null,
      ownerEmail: 'solo@brand.example',
      product: { name: 'CiteQuotient', url: 'https://app.example.com' },
    });
    expect(pagesOf(SAMPLE_WEEKLY, { branding })[0]).toMatch(/^CiteQuotient Weekly summary · Corvana CRM/);
  });
});

describe('comments (F6-12)', () => {
  it('stand beside the number they explain, and change no number', () => {
    const comments = Object.fromEntries(REPORT_COMMENT_PLACES.map((place) => [place, `About ${place}.`]));
    const [one, two] = pagesOf(SAMPLE_MONTHLY, { comments }) as [string, string];
    expect(one).toContain('Northlight Digital: About report.');
    for (const place of REPORT_COMMENT_PLACES.filter((each) => each !== 'report'))
      expect(two).toContain(`Northlight Digital: About ${place}.`);
    expect(two.replaceAll(/Northlight Digital: About \w+\. ?/g, '')).toBe(pagesOf(SAMPLE_MONTHLY)[1]);
    const [week] = pagesOf(SAMPLE_WEEKLY, { comments }) as [string];
    for (const place of REPORT_COMMENT_PLACES) expect(week).toContain(`About ${place}.`);
  });

  it('and everything else people or engines wrote are text, never markup (F5-14)', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const report: MonthlyReport = {
      ...SAMPLE_MONTHLY,
      client: evil,
      headline: evil,
      brands: [{ ...SAMPLE_MONTHLY.brands[0]!, phrases: [{ text: evil, count: 1 }] }],
    };
    const markup = markupOf(report, { comments: { report: evil } });
    expect(markup).not.toContain('<img');
    expect(markup).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('a report with less, or more, to show', () => {
  it('says nothing of a day it was sent while it is a draft', () => {
    expect(pagesOf(SAMPLE_MONTHLY)[0]).not.toContain('· sent');
  });

  it('shows a baseline without change, verdict or last month anywhere (F6-14)', () => {
    const built = buildMonthlyReport(
      monthOf(world(questions(20), ['2026-11-26'], () => ({ place: 1, rivals: [PIPELOOP] }))),
    );
    if ('failure' in built) throw new Error(built.failure);
    const text = pagesOf(built.report).join(' ');
    expect(text).toContain('It is the baseline: changes and verdicts start with the next report.');
    expect(text).toContain('Wins and losses start with the next one.');
    expect(text).toContain(
      'None are tracked, so what AI says when somebody asks about Corvana by name is not checked.',
    );
    expect(text).not.toMatch(/Real change|Within normal swing|No comparison|October/);
  });

  it('prints the first questions of a long list, and says how many more the web has', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({
      text: `Question ${i + 1}`,
      language: 'hi' as const,
      engines: [{ engine: 'chatgpt' as const, answer: null }],
    }));
    const report: MonthlyReport = {
      ...SAMPLE_MONTHLY,
      moves: { ...SAMPLE_MONTHLY.moves!, won: 9, wins: many },
    };
    const markup = markupOf(report);
    const text = pagesOf(report)[1]!;
    expect(text).toContain('Won · 9');
    expect(text).toContain('And 3 more questions, on the web report.');
    // Every question is there for the web, read aloud in its own language.
    expect(markup.match(/<span class="pcut" lang="hi">Question \d<\/span>/g)).toHaveLength(9);
    const [printed] = markup.split('<details class="pweb"><summary>3 more questions');
    expect(printed!.match(/lang="hi"/g)).toHaveLength(6);
  });

  it('gives comments the place of some printed questions, and keeps the web’s list as it is', () => {
    const wins = Array.from({ length: 8 }, (_, i) => ({
      text: `Question ${i + 1}`,
      language: 'en' as const,
      engines: [{ engine: 'chatgpt' as const, answer: null }],
    }));
    const report: MonthlyReport = {
      ...SAMPLE_MONTHLY,
      moves: { ...SAMPLE_MONTHLY.moves!, won: 8, wins },
    };
    const long = 'c'.repeat(400);
    const list = (comments: ReportComments) => {
      const markup = markupOf(report, { comments });
      const [shown] = markup.split('<details class="pweb"><summary>2 more questions');
      return {
        shown: shown!.match(/Question \d/g)?.length,
        onlyOnScreen: shown!.match(/<li class="pweb">/g)?.length ?? 0,
        paper: /And (\d) more questions, on the web report/.exec(markup)?.[1],
      };
    };
    expect(list({})).toEqual({ shown: 6, onlyOnScreen: 0, paper: '2' });
    // 1,600 characters beside the four numbers: three questions fewer on paper.
    const all = { share_of_voice: long, mention_rate: long, average_position: long, citation_rate: long };
    expect(list(all)).toEqual({ shown: 6, onlyOnScreen: 3, paper: '5' });
    // The one under the title is on another page.
    expect(list({ report: long })).toEqual({ shown: 6, onlyOnScreen: 0, paper: '2' });
  });

  it('says that wrong facts were not checked, never “none” (SP-35)', () => {
    const report: MonthlyReport = {
      ...SAMPLE_MONTHLY,
      branded: { ...SAMPLE_MONTHLY.branded!, wrong: null },
    };
    expect(pagesOf(report)[2]).toContain('Wrong facts Not checked no facts about Corvana are confirmed yet');
    expect(pagesOf({ ...report, branded: { ...report.branded!, wrong: [] } })[2]).toContain(
      'Wrong facts None in answers to these questions',
    );
  });

  it('leaves out what a month did not have, and says so', () => {
    const report: MonthlyReport = {
      ...SAMPLE_MONTHLY,
      events: [],
      moves: { compared: 0, won: 0, lost: 0, unsettled: 0, wins: [], losses: [] },
      cited: {
        share: {
          now: { text: 'No sources shown', value: null, range: null },
          before: null,
          change: null,
          verdict: null,
          pill: null,
        },
        pages: [],
        more: 0,
      },
      actions: { done: 0, won: 0, lines: [], more: 0, next: [] },
      beforeAfter: [],
    };
    const text = pagesOf(report).join(' ');
    expect(text).toContain('Nothing to note: no action was completed and no engine changed its model');
    expect(text).toContain(
      'No question had answers from the same engine in both periods, so nothing is counted.',
    );
    expect(text).toContain('No answer in November shows its sources, so there is nothing to count.');
    expect(text).toContain('No action was completed in November.');
    expect(text).toContain('Nothing to measure yet');
    expect(text).not.toContain('Letters mark events');
  });

  it('draws weeks that were made, thursday by thursday, with a gap where one was missed', () => {
    const days = thursdays('2026-10-01', '2026-11-26').filter((day) => day !== '2026-11-12');
    const built = buildMonthlyReport(
      monthOf(world(questions(20), days, () => ({ place: 1, rivals: [PIPELOOP] }))),
    );
    if ('failure' in built) throw new Error(built.failure);
    const markup = markupOf(built.report);
    expect(markup.match(/<polyline class="line"/g)).toHaveLength(2);
    expect(textOf(markup)).toContain('12 Nov Not checked –');
  });
});
