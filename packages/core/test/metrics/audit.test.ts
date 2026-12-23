import { describe, expect, it } from 'vitest';
import {
  ENGINES,
  auditCostGap,
  auditEstimateMicros,
  auditInTime,
  auditRecord,
  brandMentions,
  cellsOf,
  citedPages,
  citedSites,
  claimKey,
  isAuditRunning,
  isLostQuestion,
  lostQuestion,
  otherBrandsShare,
  questionCounts,
  repeatedWrongFacts,
  shareOfVoice,
  siteLabelOf,
  siteShare,
  type Engine,
  type StoredCitation,
  type StoredClaim,
  type StoredRun,
} from '../../src';
import { BRISKLY, CLIENT, PIPELOOP, SALESMINT, answer, cellAnswers, cited, named, times } from './build';

/*
 * What step 10 adds to the metric layer: the headline's counts, the rival that takes a lost
 * question, brand counts, the "Other brands" share, the labels of cited sites, the cited pages and
 * repeated wrong facts.
 */

describe('who a cited site helps (F1-14, F5-02)', () => {
  it('labels by the answers that name the client, from 3 citing answers', () => {
    // Step 12's examples: saasreviewhub.com 0 of 58, crmratings.in 17 of 36, startupstack.in 21 of 21.
    expect(siteLabelOf(58, 0)).toBe('missing');
    expect(siteLabelOf(36, 17)).toBe('shared');
    expect(siteLabelOf(21, 21)).toBe('unique');
    expect(siteLabelOf(3, 0)).toBe('missing');
    expect(siteLabelOf(2, 0)).toBeNull();
    expect(siteLabelOf(2, 2)).toBeNull();
    expect(siteShare(58, 0)).toBe(0);
    expect(siteShare(36, 17)).toBeCloseTo(0.4722, 4);
    expect(siteShare(21, 21)).toBe(1);
  });

  it('counts a site once per answer, in valid answers only', () => {
    const answers = [
      answer({
        run: 1,
        brands: [named(CLIENT)],
        citations: [cited('a.com'), cited('a.com'), cited('b.com')],
      }),
      answer({ run: 2, prompt_id: 'p2', engine: 'gemini', citations: [cited('a.com')] }),
      answer({ run: 3, citations: [cited('a.com')] }),
      answer({ run: 3, extraction: 'pending_llm', citations: [cited('a.com')] }),
    ];
    const sites = citedSites(answers, CLIENT);
    expect(sites.map((site) => [site.site, site.answers, site.naming, site.label])).toEqual([
      ['a.com', 3, 1, 'shared'],
      ['b.com', 1, 1, null],
    ]);
    expect(sites[0]).toMatchObject({ prompts: ['p1', 'p2'], engines: ['chatgpt', 'gemini'] });
  });
});

const citation = (url: string, over: Partial<StoredCitation> = {}): StoredCitation => ({
  position: 1,
  kind: 'website',
  title: null,
  url,
  source_url: null,
  host: new URL(url).hostname,
  site: new URL(url).hostname,
  class: 'third_party',
  brand_id: null,
  subtype: null,
  by: 'default',
  review_brand_ids: null,
  ...over,
});

const run = (
  prompt_id: string,
  engine: Engine,
  index: number,
  citations: readonly StoredCitation[],
): StoredRun => ({
  prompt_id,
  engine,
  run: index,
  status: 'ok',
  model_label: null,
  extraction: { status: 'complete', brands: [], citations },
});

describe('the pages answers cite (F1-10)', () => {
  it('takes links the caller calls one page together and counts answers, questions and engines', () => {
    const pages = citedPages(
      [
        run('p1', 'chatgpt', 1, [
          citation('https://guide.in/top', { title: ' ' }),
          citation('https://guide.in/top/', { title: 'Top 10 tools', position: 2 }),
        ]),
        run('p2', 'gemini', 1, [citation('https://guide.in/top/')]),
        run('p2', 'gemini', 2, [citation('https://guide.in/top'), citation('https://other.in/a')]),
        { ...run('p3', 'gemini', 1, [citation('https://guide.in/top')]), status: 'no_answer' },
      ],
      (url) => url.replace(/\/$/, ''),
    );
    expect(pages.map((page) => [page.key, page.title, page.answers])).toEqual([
      ['https://guide.in/top', 'Top 10 tools', 3],
      ['https://other.in/a', null, 1],
    ]);
    expect(pages[0]).toMatchObject({ prompts: ['p1', 'p2'], engines: ['chatgpt', 'gemini'] });
  });

  it('leaves business profiles and links without a site out', () => {
    const pages = citedPages([
      run('p1', 'ai_overview', 1, [
        citation('https://google.com/maps', { kind: 'business_profile' }),
        citation('https://guide.in/top', { site: null }),
      ]),
    ]);
    expect(pages).toEqual([]);
  });
});

describe('lost questions and the headline counts (F1)', () => {
  const lost = [
    ...cellAnswers('chatgpt', { [PIPELOOP]: [1, 1, 2], [BRISKLY]: [2, 2, 1] }),
    ...cellAnswers('gemini', { [PIPELOOP]: [1, 1, null], [SALESMINT]: [2, 2, 2] }),
    ...cellAnswers('ai_overview', { [BRISKLY]: [1, 1, 1] }),
    ...cellAnswers('ai_mode', { [BRISKLY]: [1, null, 1], [CLIENT]: [2, null, null] }),
  ];

  it('names the rival that wins most engines without the prospect, and those engines', () => {
    // Briskly also wins two, but the prospect is named on AI Mode, so PipeLoop takes the question.
    expect(lostQuestion(cellsOf(lost), CLIENT)).toEqual({
      key: PIPELOOP,
      name: 'PipeLoop',
      engines: ['chatgpt', 'gemini'],
    });
  });

  it('is not lost on one engine, or where the prospect is named on a winning engine', () => {
    const one = cellsOf(cellAnswers('chatgpt', { [PIPELOOP]: [1, 1, 1] }));
    expect(isLostQuestion(one, CLIENT)).toBe(false);
    const named = cellsOf([
      ...cellAnswers('chatgpt', { [PIPELOOP]: [1, 1, 1] }),
      ...cellAnswers('gemini', { [PIPELOOP]: [1, 1, 1], [CLIENT]: [null, 2, null] }),
    ]);
    expect(isLostQuestion(named, CLIENT)).toBe(false);
  });

  it('counts a question as recommending a brand at 2 of 3 runs on an engine, and naming it at one', () => {
    const cells = cellsOf([
      ...cellAnswers('chatgpt', { [PIPELOOP]: [1, 2, null] }, 'p1'),
      ...cellAnswers('gemini', { [CLIENT]: [3, null, null] }, 'p1'),
      ...cellAnswers('chatgpt', { [PIPELOOP]: [1, null, null] }, 'p2'),
      ...cellAnswers('gemini', { [PIPELOOP]: [null, null, 1] }, 'p2'),
      ...cellAnswers('chatgpt', {}, 'p3'),
    ]);
    expect(questionCounts(cells, PIPELOOP)).toEqual({ questions: 3, recommended: 1, named: 2 });
    expect(questionCounts(cells, CLIENT)).toEqual({ questions: 3, recommended: 0, named: 1 });
  });
});

describe('brands in the answers', () => {
  const answers = [
    ...times(3, (i) => answer({ run: i + 1, brands: [named(PIPELOOP), named('name:ledgerly', 2)] })),
    answer({ prompt_id: 'p2', brands: [named('name:ledgerly', 1, { name: 'LedgerLy' }), named(CLIENT, 2)] }),
    answer({ prompt_id: 'p2', run: 2, status: 'no_answer' }),
  ];

  it('ranks them by the answers naming them, written as most answers write them', () => {
    expect(brandMentions(answers).map((brand) => [brand.name, brand.answers, brand.prompts])).toEqual([
      ['ledgerly', 4, 2],
      ['PipeLoop', 3, 1],
      ['Corvana', 1, 1],
    ]);
  });

  it('gives the other brands the rest of the mentions', () => {
    const listed = [CLIENT, PIPELOOP];
    const others = otherBrandsShare(answers, listed);
    expect(others).toMatchObject({ numerator: 4, denominator: 8, value: 0.5 });
    const total = listed.reduce((sum, key) => sum + (shareOfVoice(answers, key).value ?? 0), 0);
    expect(total + (others.value ?? 0)).toBeCloseTo(1, 12);
  });
});

describe('wrong facts repeated across runs (F1-14)', () => {
  const claim = (claimed_value: string, over: Partial<StoredClaim> = {}): StoredClaim => ({
    fact_field: 'price',
    claimed_value,
    contradicts: true,
    quote: `It costs ${claimed_value}.`,
    ...over,
  });
  const cell = (claims: readonly (readonly StoredClaim[])[], engine: Engine = 'chatgpt') =>
    claims.map((list, i) => ({ prompt_id: 'p1', engine, run: i + 1, claims: list }));

  it('reads a price by its number and a text by its words', () => {
    expect(claimKey('price', '₹499 a month')).toBe(claimKey('price', 'Rs 499 per month'));
    expect(claimKey('price', '₹१,४९९')).toBe('1499');
    expect(claimKey('price', '₹1,499')).not.toBe(claimKey('price', '₹499'));
    expect(claimKey('founding_year', 'Founded in 2014')).toBe('2014');
    expect(claimKey('location', 'Pune, India')).toBe(claimKey('location', 'Pune (India)'));
    expect(claimKey('price', 'Free')).toBe('free');
  });

  it('keeps a claim said in 2 or more runs of a question on an engine, with its runs', () => {
    const facts = repeatedWrongFacts([
      ...cell([[claim('₹499 a month')], [claim('Rs 499 per month')], [claim('₹499/month')]]),
      ...cell([[claim('₹1,499')], [], [claim('₹999')]], 'gemini'),
    ]);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      engine: 'chatgpt',
      claimed_value: '₹499 a month',
      quote: 'It costs ₹499 a month.',
      runs: 3,
      of: 3,
    });
  });

  it('ignores claims that agree with the facts, and says it over the valid runs', () => {
    const facts = repeatedWrongFacts([
      ...cell([[claim('₹799', { contradicts: false })], [claim('₹799', { contradicts: false })]]),
      ...cell(
        [
          [claim('2012', { fact_field: 'founding_year' })],
          [claim('in 2012', { fact_field: 'founding_year' })],
        ],
        'ai_mode',
      ),
    ]);
    expect(facts.map((fact) => [fact.engine, fact.runs, fact.of])).toEqual([['ai_mode', 2, 2]]);
  });
});

describe('what an audit takes (F1-18)', () => {
  it('expects about $0.76 for 20 questions and $0.93 for 25 on the priority queue', () => {
    expect(auditEstimateMicros(20, 2400)).toBe(761_000);
    expect(auditEstimateMicros(25, 2400)).toBe(935_000);
    expect(auditEstimateMicros(20, 4000)).toBe(1_145_000);
  });

  it('knows which states the worker moves along', () => {
    expect(isAuditRunning('collecting')).toBe(true);
    expect(isAuditRunning('review')).toBe(false);
    expect(isAuditRunning('published')).toBe(false);
    expect(ENGINES).toHaveLength(4);
  });
});

describe('how audits really went (Gate 1; F1-18)', () => {
  it('holds a time against 10 minutes, and a cost against 15% of the plan either way', () => {
    expect([599, 600, 601].map(auditInTime)).toEqual([true, true, false]);
    expect(auditCostGap(761_000, 761_000)).toEqual({ share: 0, close: true });
    // $0.76 and 15%: from $0.646 to $0.874.
    expect([646_000, 645_999, 874_000, 874_001].map((cost) => auditCostGap(cost, 760_000).close)).toEqual([
      true,
      false,
      true,
      false,
    ]);
    expect(auditCostGap(570_000, 760_000).share).toBe(-0.25);
    expect(() => auditCostGap(1, 0)).toThrow(RangeError);
  });

  it('takes audits together: how many were in time, the typical and the longest, and the whole cost', () => {
    const run = (seconds: number, costMicros: number) => ({ seconds, costMicros, plannedMicros: 760_000 });
    expect(auditRecord([])).toBeNull();
    expect(
      auditRecord([run(640, 1_000_000), run(400, 700_000), run(450, 700_000), run(470, 640_000)]),
    ).toEqual({
      inTime: 3,
      typicalSeconds: 450,
      longestSeconds: 640,
      costMicros: 3_040_000,
      // One was dear and one cheap; together they cost their plan.
      cost: { share: 0, close: true },
    });
    expect(auditRecord([run(462, 760_000)])).toMatchObject({ typicalSeconds: 462, longestSeconds: 462 });
  });
});
