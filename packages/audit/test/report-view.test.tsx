import { ENGINES } from '@cq/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { reportBranding, type AuditReport, type WorkspaceBranding } from '../src';
import { SAMPLE_EXACT, corvanaReport } from '../src/sample';
import { AuditReportView, REPORT_PAGES } from '../src/view';

/*
 * The report as its reader sees it (F1-13, F1-14, DR-01, DR-02; step 10 sections 4.4, 4.5 and 5):
 * the Corvana example's twelve blocks and method, on six pages, in whose name the plan says.
 */

const product = { name: 'CiteQuotient', url: 'https://app.example.com/sign-up' };
const NORTHLIGHT: WorkspaceBranding = {
  display_name: 'Northlight Digital',
  accent: '#3a49b8',
  logo: null,
  footer: 'Northlight Digital · Bengaluru',
  cta_label: 'Book a call',
  cta_url: 'https://northlight.example/call',
};
const agency = (branding: Partial<WorkspaceBranding> = {}) =>
  reportBranding({
    whiteLabel: true,
    workspaceName: 'Northlight',
    branding: { ...NORTHLIGHT, ...branding },
    product,
  });
const ours = reportBranding({ whiteLabel: false, workspaceName: 'Solo', branding: null, product });

const markupOf = (report: AuditReport, branding = agency()): string =>
  renderToStaticMarkup(<AuditReportView report={report} branding={branding} />);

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
    .trim();

/** The text of each sheet, popovers left out: page 1 is at index 0. */
function pagesOf(report: AuditReport, branding = agency()): string[] {
  return markupOf(report, branding)
    .split('<section class="paper"')
    .slice(1)
    .map((sheet) =>
      textOf(`<section${sheet.replace(/<div id="answer-\d+" popover.*(?=<div class="pfoot">)/s, '')}`),
    );
}

describe('the Corvana report on six pages (section 5)', () => {
  const pages = pagesOf(corvanaReport);
  const [one, two, three, four, five, six] = pages as [string, string, string, string, string, string];

  it('has the demo report’s six pages, each numbered and headed', () => {
    expect(pages).toHaveLength(REPORT_PAGES);
    for (const [index, page] of pages.entries()) {
      expect(page).toContain(`Northlight Digital AI visibility audit · Corvana CRM`);
      expect(page).toContain(`Northlight Digital · Bengaluru Page ${index + 1} of 6`);
    }
  });

  it('page 1: the headline, four key numbers, share of voice and the first fix', () => {
    expect(one).toContain('AI recommends PipeLoop in 14 of 19 buyer questions. Corvana appears in 3.');
    expect(one).toContain('Brand Corvana CRM Category CRM software Market India · English');
    expect(one).toContain('Answers captured 7 September 2026');
    expect(one).toContain('Share of voice 4.5% PipeLoop leads with 31.7%');
    expect(one).toContain('Mention rate 4.5% 10 of 224 answers name Corvana');
    expect(one).toContain('Questions lost 11 of 19 A rival wins; Corvana is absent');
    expect(one).toContain('ChatGPT search Blocked robots.txt shuts out OAI-SearchBot');
    for (const share of [
      'PipeLoop 31.7%',
      'Briskly 23.1%',
      'Salesmint 18.1%',
      'Corvana 4.5%',
      'Other brands 22.6%',
    ])
      expect(one).toContain(share);
    expect(one).toContain('Start here · fix 1 of 5 Let ChatGPT’s search crawler in');
  });

  it('page 2: the lost questions with the engines a rival wins, and the exact answer', () => {
    expect(two).toContain(
      'In 11 of the 19 questions that don’t name Corvana, a rival wins on at least two engines',
    );
    expect(two).toContain('PipeLoop wins 6, Briskly 3 and Salesmint 2.');
    for (const row of corvanaReport.lost.rows) expect(two).toContain(`${row.question} ${row.winner}`);
    expect(two).toContain('The exact answer · ChatGPT · run 2 of 3 · 7 September 2026, 10:42 IST · gpt-6');
    // Word for word, marks and all (F3-01).
    expect(two.replace(/ (?=[.,])/g, '')).toContain(SAMPLE_EXACT);
    expect(two).toContain(
      'Sources cited: bestcrmguide.in, saasreviewhub.com and reddit.com · Corvana: not named in any of 3 runs',
    );
  });

  it('page 3: shares by engine with their runs, the sources and who they help', () => {
    // The four engines' shares, each with its lowest and highest run (DR-02), and what came back.
    expect(three).toMatch(
      /Corvana 4\.5% 3\.9% to 5\.1% 0\.0% 0\.0% to 0\.0% 1\.9% [\d.]+% to [\d.]+% 7\.7% [\d.]+% to [\d.]+% 8\.6%/,
    );
    expect(three).toContain('Answers returned 224 of 228 57 of 57 54 of 57 56 of 57 57 of 57');
    expect(three).toContain('Review sites and listicles 43%');
    expect(three).toContain('Rival websites 24%');
    expect(three).toContain('Community sites 15%');
    expect(three).toContain('Corvana’s own site 6%');
    expect(three).toContain('saasreviewhub.com Review site 24 No Missing');
    expect(three).toContain('crmratings.in Review site 12 Yes Shared');
    expect(three).toContain('startupstack.in Directory 8 Yes Unique');
  });

  it('page 4: pages that list rivals, the wrong price and nine crawlers', () => {
    expect(four).toContain('Top 10 CRM tools for Indian SMEs bestcrmguide.in');
    expect(four).toContain('#1 PipeLoop, best for growing sales teams…');
    expect(four).toContain('9 answers to 6 questions PipeLoop, Briskly, Salesmint, Ledgerly');
    expect(four).toContain('Claims AI makes about Corvana that differ from your website.');
    expect(four).toContain('ChatGPT says ₹499 a month In 3 of 3 runs');
    expect(four).toContain('Your website says ₹799 a month corvana.com/pricing, checked 7 Sep');
    expect(four).toContain('Still on your site About page Still shows ₹499 a month');
    const reach = four.slice(0, four.indexOf('For information'));
    const information = four.slice(four.indexOf('For information'));
    expect(reach).toContain('OAI-SearchBot ChatGPT search answers Blocked');
    expect(reach).toContain('GPTBot OpenAI model training Blocked');
    expect(reach).toContain('Googlebot Google Search, AI Overviews and AI Mode Allowed');
    expect(reach).toContain('Google-Extended Gemini training and grounding Allowed');
    for (const token of [
      'ChatGPT-User',
      'PerplexityBot',
      'Perplexity-User',
      'Claude-SearchBot',
      'Claude-User',
    ])
      expect(information).toMatch(new RegExp(`${token} [\\w’ ]+ Allowed`));
    expect(information).toContain('The site has no llms.txt file; that is optional');
  });

  it('page 5: how AI describes each brand, the near wins and the question that names the prospect', () => {
    expect(five).toContain(
      'PipeLoop 70 mentions 63% 33% 4% “simple pipeline” (14) · “WhatsApp integration” (11)',
    );
    expect(five).toContain('“generous free plan” (17)');
    // Too few to rate is a dash and a reason, never a zero (SP-35).
    expect(five).toContain('Corvana 10 mentions – – – “affordable” (4)');
    expect(five).toContain('Corvana has 10, too few to rate; a brand needs 20.');
    expect(five).toContain('CRM under ₹1,000 a month AI Overviews 1 of 3 runs Salesmint');
    expect(five).toContain('The question that names Corvana Kept out of the headline numbers');
    expect(five).toContain('Question: “How much does Corvana CRM cost?”');
    expect(five).toContain('Named in 12 of 12 answers, on all 4 engines');
    expect(five).toContain('Positive 8 of 12 mentions');
    expect(five).toContain('Wrong fact ₹499 a month ChatGPT, 3 of 3 runs');
  });

  it('page 6: five ranked fixes with their questions, the method and the call to action', () => {
    expect(six).toContain('Five fixes, in order');
    const titles = corvanaReport.fixes.rows.map((fix) => fix.title);
    expect(titles.map((title) => six.indexOf(title))).toEqual(
      titles.map((title) => six.indexOf(title)).sort((a, b) => a - b),
    );
    expect(six).toContain('Targets: All 20 questions on ChatGPT · Effort: Low');
    for (const fix of corvanaReport.fixes.rows)
      if (!fix.everyQuestion) for (const question of fix.questions) expect(six).toContain(question);
    expect(six).toContain(
      '20 questions × 4 engines × 3 runs = 240 answers, captured 7 September 2026, India, desktop, English. 236 of 240 answers returned; headline numbers use the 19 questions that don’t name Corvana.',
    );
    expect(six).toContain('ChatGPT 60 of 60, Gemini 57 of 60, AI Overviews 59 of 60, AI Mode 60 of 60');
    expect(six).toContain('Want to see these numbers move?');
    expect(six).toContain('Book a call : northlight.example/call');
  });
});

describe('whose report it is (F1-13)', () => {
  it('carries the agency’s name, colour and links, and nothing of ours', () => {
    const markup = markupOf(corvanaReport);
    expect(markup).toContain('style="--p-acc:#3a49b8"');
    expect(markup).toContain('href="https://northlight.example/call"');
    expect(markup).not.toMatch(/citequotient/i);
    expect(markup).not.toContain('app.example.com');
    expect(markup).not.toContain('#00a862');
  });

  it('shows the logo in place of the mark and the name', () => {
    const logo = 'data:image/png;base64,iVBORw0KGgo=';
    const markup = markupOf(corvanaReport, agency({ logo }));
    expect(
      markup.match(/<img src="data:image\/png;base64,iVBORw0KGgo=" alt="Northlight Digital"/g),
    ).toHaveLength(6);
    expect(markup).not.toContain('<svg');
  });

  it('carries ours on a plan without white label', () => {
    const markup = markupOf(corvanaReport, ours);
    const pages = pagesOf(corvanaReport, ours);
    for (const page of pages) expect(page.startsWith('>')).toBe(false);
    expect(pages[5]).toContain('Track these questions every week');
    expect(markup).toContain('href="https://app.example.com/sign-up"');
    expect(pages[0]).toContain('CiteQuotient');
  });

  it('prints no call to action that the agency has not set', () => {
    const [, , , , , six] = pagesOf(corvanaReport, agency({ cta_label: null, cta_url: null }));
    expect(six).toContain('Want to see these numbers move?');
    expect(six).not.toContain('Book a call');
  });
});

describe('answers behind the questions (F1-14, F3-02)', () => {
  it('opens each lost question’s own answer, without a script', () => {
    const markup = markupOf(corvanaReport);
    const opened = [...markup.matchAll(/popoverTarget="(answer-\d+)"(?! popoverTargetAction)/gi)].map(
      (match) => match[1],
    );
    const windows = [...markup.matchAll(/<div id="(answer-\d+)" popover="auto" role="dialog"/g)].map(
      (match) => match[1],
    );
    expect(windows).toHaveLength(11);
    expect(new Set(opened)).toEqual(new Set(windows));
    expect(markup).not.toContain('<script');
  });

  it('keeps an answer’s markup harmless wherever it shows', () => {
    const [first, ...rest] = corvanaReport.lost.rows;
    const report: AuditReport = {
      ...corvanaReport,
      lost: {
        ...corvanaReport.lost,
        rows: [
          {
            ...first!,
            question: '<img src=x onerror=alert(1)>',
            answer: {
              ...first!.answer!,
              markdown:
                '<script>alert(1)</script> [go](javascript:alert(1)) ![x](https://tracker.example/p.png)',
              highlights: [],
            },
          },
          ...rest,
        ],
      },
    };
    const markup = markupOf(report);
    expect(markup).not.toMatch(/<script|<img|href="javascript/i);
    expect(markup).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('marks Hindi questions and answers as Hindi, for their font', () => {
    const markup = markupOf({ ...corvanaReport, language: 'hi' });
    expect(markup).toContain('<td lang="hi"><button');
    expect(markup).toContain('<div class="ans" lang="hi">');
    expect(markupOf({ ...corvanaReport, language: 'hinglish' })).toContain(
      '<div class="ans" lang="hi-Latn">',
    );
  });
});

describe('paper holds less than a screen, and says so', () => {
  const long = (count: number): AuditReport => ({
    ...corvanaReport,
    lost: {
      ...corvanaReport.lost,
      rows: Array.from({ length: count }, (_, index) => corvanaReport.lost.rows[index % 11]!),
    },
  });

  it('prints the first twelve lost questions and how many more the web has', () => {
    expect(markupOf(corvanaReport)).not.toContain('more questions, on the web report');
    const markup = markupOf(long(19));
    expect(markup.match(/<tr class="pweb"><td lang="en"><button/g)).toHaveLength(7);
    expect(textOf(markup)).toContain('And 7 more questions, on the web report.');
    expect(textOf(markupOf(long(13)))).toContain('And 1 more question, on the web report.');
  });

  it('cuts a long answer after a sentence, with the rest a click away and named on paper', () => {
    const sentence = 'PipeLoop is easy to start with and shows every lead in one place. ';
    const [first, ...rest] = corvanaReport.lost.rows;
    const report: AuditReport = {
      ...corvanaReport,
      lost: {
        ...corvanaReport.lost,
        rows: [
          { ...first!, answer: { ...first!.answer!, markdown: sentence.repeat(60).trim(), highlights: [] } },
          ...rest,
        ],
      },
    };
    const markup = markupOf(report);
    const box = markup.slice(markup.indexOf('class="pbox"'), markup.indexOf('id="answer-1"'));
    expect(box).toMatch(
      /in one place\. <\/p><details class="ans-fold ans-rest"><summary>Show the rest of the answer/,
    );
    expect(box).toContain('The answer goes on; the web report shows all of it.');
    // The whole answer is there either way.
    expect(textOf(box).match(/PipeLoop is easy/g)).toHaveLength(60);
  });
});

describe('states are words, never zeros (SP-35, section 4.9)', () => {
  it('says when nothing was lost, found, checked or named', () => {
    const empty: AuditReport = {
      ...corvanaReport,
      lost: { intro: 'No rival takes one of the 19 questions from Corvana.', rows: [] },
      sites: [],
      rivalPages: {
        note: 'No third-party page was cited, so there was nothing to check.',
        rows: [],
        more: 0,
      },
      wrongFacts: {
        none: 'Not checked: no facts could be read from Corvana’s website to compare the answers with.',
        rows: [],
      },
      crawlers: {
        ...corvanaReport.crawlers,
        rows: corvanaReport.crawlers.rows.map((row) => ({
          ...row,
          status: 'could_not_check' as const,
          statusText: 'Could not check',
        })),
      },
      near: { rows: [], note: 'No engine names Corvana on a question that a rival wins.' },
      branded: { rows: [], none: 'No question in this audit names Corvana.' },
      fixes: { title: 'No fix stands out', rows: [], first: null },
    };
    const pages = pagesOf(empty);
    expect(pages).toHaveLength(6);
    expect(pages[0]).not.toContain('Start here');
    expect(pages[1]).toContain('No rival takes one');
    expect(pages[1]).not.toContain('The exact answer');
    expect(pages[2]).toContain('The answers cite no third-party site.');
    expect(pages[3]).toContain('nothing to check');
    expect(pages[3]).toContain('Not checked: no facts could be read');
    expect(pages[3]!.match(/Could not check/g)).toHaveLength(9);
    expect(pages[4]).toContain('No engine names Corvana on a question that a rival wins.');
    expect(pages[4]).toContain('No question in this audit names Corvana.');
    expect(pages[5]).toContain('No fix stands out');
  });

  it('marks rivals that the answers named, on both pages that list shares (F1-17)', () => {
    const { shareOfVoice } = corvanaReport;
    const pages = pagesOf({
      ...corvanaReport,
      shareOfVoice: {
        ...shareOfVoice,
        rows: shareOfVoice.rows.map((row) => ({ ...row, found: !row.prospect && !row.others })),
      },
    });
    expect(pages[0]).toContain('PipeLoop found in answers 31.7%');
    expect(pages[2]).toContain('PipeLoop found in answers 31.7%');
  });

  it('lists several branded questions, and further wrong facts, in tables', () => {
    const [question] = corvanaReport.branded.rows;
    const [fact] = corvanaReport.wrongFacts.rows;
    const pages = pagesOf({
      ...corvanaReport,
      branded: {
        none: null,
        rows: [
          question!,
          { ...question!, question: 'Is Corvana CRM good?', wrong: null, wrongNote: null, positive: null },
        ],
      },
      wrongFacts: {
        none: null,
        rows: [
          fact!,
          { ...fact!, label: 'Wrong founding year', says: 'Founded in 2012', website: 'Founded in 2019' },
        ],
      },
    });
    expect(pages[4]).toContain('The questions that name Corvana');
    expect(pages[4]).toContain('Is Corvana CRM good? 12 of 12 answers Not read None');
    expect(pages[3]).toContain('Founding year Founded in 2012 ChatGPT, in 3 of 3 runs Founded in 2019');
  });

  it('gives every engine a column on the pages that compare them', () => {
    const markup = markupOf(corvanaReport);
    for (const label of ['ChatGPT', 'Gemini', 'AI Overviews', 'AI Mode'])
      expect(
        markup.split(`scope="col" class="r">${label}<`).length +
          markup.split(`scope="col" class="c">${label}<`).length,
      ).toBe(4);
    expect(corvanaReport.shareOfVoice.rows[0]!.engines).toHaveLength(ENGINES.length);
  });
});
