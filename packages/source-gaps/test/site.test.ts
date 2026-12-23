import { crawlerAccess } from '@cq/audit';
import { ENGINES } from '@cq/core';
import { describe, expect, it } from 'vitest';
import {
  isComparison,
  isFaq,
  likelyPage,
  servesAs,
  siteFindings,
  type OwnPage,
  type SiteCheckInput,
} from '../src/site-check';
import { fixesToAdd, openAfter, siteFixes, type SiteFix, type SiteFixInput } from '../src/site-fixes';
import { FINDING, readSiteFindings, type SiteFindings } from '../src/stored';

const NOW = new Date('2026-12-01T06:00:00Z');
const own = (role: OwnPage['role'], path: string, extra: Partial<OwnPage> = {}): OwnPage => ({
  role,
  url: `https://corvana.com${path}`,
  state: 'read',
  reason: null,
  title: null,
  text: 'Corvana helps small teams sell.',
  jsonLd: [],
  lastModified: new Date('2026-09-02T00:00:00Z'),
  fetchedAt: NOW,
  ...extra,
});
const allowed = crawlerAccess('read', ['/'], () => true);

const check = (pages: OwnPage[], extra: Partial<SiteCheckInput> = {}): SiteFindings =>
  siteFindings({
    domain: 'corvana.com',
    software: true,
    pages,
    facts: { known: true, compared: pages.length, conflicts: [] },
    crawlers: allowed,
    llmsTxt: 'absent',
    now: NOW,
    ...extra,
  });
const schemaOf = (findings: SiteFindings) =>
  Object.fromEntries(findings.schema.map(({ type, state }) => [type, state]));

const HOME = own('home', '/', { jsonLd: [{ '@type': 'Organization', name: 'Corvana' }] });
const PRICING = own('pricing', '/pricing', {
  text: 'Plans\nFrequently asked questions\nIs there a free trial?\nYes, 14 days.',
});

describe('the monthly check of the client’s own site (F5-07)', () => {
  it('reports each thing it looks for', () => {
    const findings = check([
      HOME,
      own('about', '/about'),
      PRICING,
      own('services', '/features', { jsonLd: [{ '@type': 'SoftwareApplication' }] }),
      own('comparison', '/compare', { state: 'missing', text: null, jsonLd: null }),
      own('faq', '/faq', { state: 'missing', text: null, jsonLd: null }),
    ]);
    expect(findings.comparison).toEqual({ state: 'missing', url: null });
    expect(findings.faq).toEqual({
      state: 'present',
      url: 'https://corvana.com/pricing',
      markup: 'missing',
    });
    expect(schemaOf(findings)).toEqual({
      Organization: 'present',
      SoftwareApplication: 'present',
      Product: 'not_needed',
      FAQPage: 'missing',
      LocalBusiness: 'optional',
    });
    expect(findings.facts).toEqual({ state: 'agree', pages: 6, conflicts: [] });
    expect(findings.crawlers).toHaveLength(9);
    expect(findings.llmsTxt).toBe('absent');
    expect(findings.freshness.map(({ state }) => state)).toEqual(['fresh', 'fresh', 'fresh', 'fresh']);
  });

  it('finds a comparison page and an FAQ wherever they are', () => {
    const cited = own('cited', '/blog/corvana-vs-pipeloop', { title: 'Corvana vs PipeLoop' });
    expect(check([HOME, cited]).comparison).toEqual({ state: 'present', url: cited.url });
    const marked = own('cited', '/help', { jsonLd: [{ '@type': 'FAQPage' }] });
    expect(check([HOME, marked]).faq).toEqual({ state: 'present', url: marked.url, markup: 'present' });
    expect(check([own('home', '/', { text: 'अक्सर पूछे जाने वाले प्रश्न\nक्या यह मुफ़्त है?' })]).faq.state).toBe(
      'present',
    );
    // A sentence that mentions an FAQ is no FAQ.
    expect(check([own('home', '/', { text: 'Read our FAQ to learn more.' })]).faq.state).toBe('missing');
  });

  it('says “not checked” for whatever nobody could see (SP-35)', () => {
    const closed = own('home', '/', { state: 'not_checked', reason: 'blocked', text: null, jsonLd: null });
    const nothing = check([closed], { facts: { known: true, compared: 0, conflicts: [] } });
    expect(nothing.comparison.state).toBe('not_checked');
    expect(nothing.faq).toEqual({ state: 'not_checked', url: null, markup: 'not_checked' });
    expect(schemaOf(nothing)).toMatchObject({ Organization: 'not_checked', FAQPage: 'not_checked' });
    expect(nothing.facts.state).toBe('not_checked');
    expect(nothing.freshness).toEqual([]);
    expect(siteFixes(input(nothing))).toEqual([]);

    // Only its text reached us, so nothing is said about its markup.
    const textOnly = check([own('home', '/', { jsonLd: null })]);
    expect(textOnly.faq.markup).toBe('not_checked');
    expect(schemaOf(textOnly)).toMatchObject({ Organization: 'not_checked' });
    // Its own comparison page would not open: it may be there.
    const behind = own('comparison', '/compare', { state: 'not_checked', reason: 'timeout', text: null });
    expect(check([HOME, behind]).comparison.state).toBe('not_checked');
    expect(check([HOME], { facts: { known: false, compared: 0, conflicts: [] } }).facts.state).toBe(
      'no_facts',
    );
  });

  it('asks for Product or SoftwareApplication by what the client sells', () => {
    expect(schemaOf(check([HOME, PRICING]))).toMatchObject({
      SoftwareApplication: 'missing',
      Product: 'not_needed',
    });
    expect(schemaOf(check([HOME, PRICING], { software: false }))).toMatchObject({
      Product: 'missing',
      SoftwareApplication: 'not_needed',
    });
    expect(schemaOf(check([HOME], { software: false }))).toMatchObject({
      Product: 'optional',
      SoftwareApplication: 'optional',
    });
    const dentist = own('home', '/', { jsonLd: [{ '@type': 'Dentist' }] });
    expect(schemaOf(check([dentist], { software: false }))).toMatchObject({
      Organization: 'present',
      LocalBusiness: 'present',
    });
  });

  it('reads a page’s age, and never calls a page without a date old (F5-08)', () => {
    const findings = check([
      HOME,
      own('cited', '/blog/crm-for-real-estate', { lastModified: new Date('2025-10-31T09:00:00Z') }),
      own('cited', '/integrations', { lastModified: null }),
    ]);
    expect(findings.freshness).toEqual([
      { url: 'https://corvana.com/', updated: '2026-09-02', from: 'header', state: 'fresh' },
      {
        url: 'https://corvana.com/blog/crm-for-real-estate',
        updated: '2025-10-31',
        from: 'header',
        state: 'stale',
      },
      { url: 'https://corvana.com/integrations', updated: null, from: null, state: 'unknown' },
    ]);
  });

  it('comes back from the database as it was found', () => {
    const findings = {
      ...check([HOME, PRICING], {
        facts: { known: true, compared: 1, conflicts: [OLD_PRICE] },
        crawlers: crawlerAccess('read', ['/', '/pricing'], (_, path) => path === '/'),
      }),
      open: ['comparison'],
    };
    expect(readSiteFindings(JSON.parse(JSON.stringify(findings)))).toEqual(findings);
    expect(readSiteFindings(null)).toBeNull();
    expect(readSiteFindings({ version: 2, domain: 'corvana.com' })).toBeNull();
    expect(readSiteFindings({ version: 1, domain: 'corvana.com' })).toMatchObject({
      pages: [],
      comparison: { state: 'not_checked', url: null },
      facts: { state: 'not_checked' },
      llmsTxt: 'not_checked',
      open: [],
    });
  });
});

describe('where the comparison page and the FAQ may be', () => {
  it('knows them by their address or title', () => {
    for (const url of ['/compare', '/corvana-vs-pipeloop', '/blog/pipeloop-alternatives', '/comparison/crm'])
      expect(isComparison(`https://corvana.com${url}`), url).toBe(true);
    for (const url of ['/', '/pricing', '/blog/canvas', '/comparable-value'])
      expect(isComparison(`https://corvana.com${url}`), url).toBe(false);
    expect(isComparison('https://corvana.com/p/7', 'Corvana versus Briskly')).toBe(true);
    expect(isFaq('https://corvana.com/help/faqs')).toBe(true);
    expect(isFaq('https://corvana.com/help')).toBe(false);
  });

  it('prefers a comparison with a rival we track, then the shortest address', () => {
    const urls = [
      'https://corvana.com/compare',
      'https://corvana.com/blog/2024/corvana-vs-pipeloop-in-depth',
      'https://corvana.com/vs/pipe-loop',
      'https://corvana.com/pricing',
    ];
    expect(likelyPage('comparison', urls, ['PipeLoop'])).toBe('https://corvana.com/vs/pipe-loop');
    expect(likelyPage('comparison', urls)).toBe('https://corvana.com/compare');
    expect(likelyPage('faq', urls)).toBeNull();
    expect(likelyPage('comparison', ['not a url'])).toBeNull();
    const many = Array.from({ length: 5_000 }, (_, page) => `https://corvana.com/compare/tool-${page}`);
    const best = 'https://corvana.com/compare/corvana-and-pipeloop';
    expect(likelyPage('comparison', [...many, best], ['PipeLoop', 'Briskly'])).toBe(best);
  });

  it('takes a page for one only when the page says so itself', () => {
    const says = (role: 'comparison' | 'faq', title: string | null, text: string | null) =>
      servesAs(role, { title, text });
    expect(says('comparison', 'Corvana vs PipeLoop', 'Two CRMs for small teams.')).toBe(true);
    expect(says('comparison', 'Corvana', 'How we compare\nCorvana starts at ₹799.')).toBe(true);
    // A site that answers any address with "not found" or its home page.
    expect(says('comparison', 'Page not found', 'We looked everywhere.')).toBe(false);
    expect(says('comparison', null, null)).toBe(false);
    expect(says('faq', 'Frequently asked questions', 'Answers.')).toBe(true);
    expect(says('faq', 'Help', 'Is there a trial?\nYes, 14 days.\nWhere are you?\nIn Pune.')).toBe(true);
    expect(says('faq', 'Page not found', 'Lost?\nGo to the home page.')).toBe(false);
  });
});

// The fixes it adds -------------------------------------------------------------------------------

const OLD_PRICE = {
  field: 'price',
  sheet: 'Starter ₹799 a month',
  says: '₹499 a month',
  quote: 'Plans start at ₹499 a month.',
  url: 'https://corvana.com/about',
} as const;

const QUESTIONS = [
  { id: 'd1', intent: 'discovery', branded: false },
  { id: 'd2', intent: 'discovery', branded: false },
  { id: 'c1', intent: 'comparison', branded: false },
  { id: 'c2', intent: 'comparison', branded: false },
  { id: 'p1', intent: 'price', branded: false },
  { id: 'p2', intent: 'price', branded: false },
  { id: 'r1', intent: 'problem', branded: false },
  { id: 'b1', intent: 'brand', branded: true },
] as const;

function input(findings: SiteFindings, extra: Partial<SiteFixInput> = {}): SiteFixInput {
  return {
    brand: 'Corvana',
    findings,
    topRival: 'PipeLoop',
    questions: QUESTIONS,
    lost: new Set(['d1', 'c1', 'c2', 'p1']),
    citedFor: () => [],
    repeated: () => [],
    titleOf: () => null,
    ...extra,
  };
}
const fixFor = (fixes: readonly SiteFix[], finding: string): SiteFix | undefined =>
  fixes.find((fix) => fix.finding === finding);
const ids = (fix: SiteFix | undefined) => fix?.targets.map((target) => target.prompt_id);

describe('the fixes a site check adds (F5-07 to F5-09, F5-14)', () => {
  it('asks for a comparison with the leading rival, for the comparison questions rivals win', () => {
    const fix = fixFor(siteFixes(input(check([HOME]))), FINDING.comparison);
    expect(fix).toMatchObject({
      type: 'comparison_page',
      title: 'Publish a Corvana vs PipeLoop comparison page',
      priority: 'normal',
      page_url: null,
    });
    expect(ids(fix)).toEqual(['c1', 'c2']);
  });

  it('suggests the pages a small site lacks (a client with few pages)', () => {
    const fixes = siteFixes(input(check([HOME])));
    expect(fixes.map(({ type, title }) => [type, title])).toEqual([
      ['comparison_page', 'Publish a Corvana vs PipeLoop comparison page'],
      ['add_faq', 'Publish an FAQ on corvana.com'],
      ['add_schema', 'Add SoftwareApplication schema to the home page'],
    ]);
    expect(ids(fixFor(fixes, FINDING.faq))).toEqual(['p1']);
  });

  it('asks for FAQ schema where the questions are, for the price questions', () => {
    const fix = fixFor(siteFixes(input(check([HOME, PRICING]))), FINDING.schema('FAQPage'));
    expect(fix).toMatchObject({
      type: 'add_schema',
      title: 'Add FAQ schema to the pricing page',
      page_url: 'https://corvana.com/pricing',
    });
    expect(ids(fix)).toEqual(['p1']);
    const none = fixFor(
      siteFixes(input(check([HOME, PRICING]), { lost: new Set() })),
      FINDING.schema('FAQPage'),
    );
    expect(ids(none)).toEqual(['p1', 'p2']);
  });

  it('corrects an old price, on the questions an engine repeats it for', () => {
    const findings = check([HOME, own('about', '/about')], {
      facts: { known: true, compared: 2, conflicts: [OLD_PRICE] },
    });
    expect(findings.facts.state).toBe('conflict');
    const key = 'fact:price:499:/about';
    expect(FINDING.fact(OLD_PRICE)).toBe(key);
    const fix = fixFor(siteFixes(input(findings, { repeated: () => ['b1', 'p1', 'gone'] })), key);
    expect(fix).toMatchObject({
      type: 'update_fact',
      title: 'Correct the old ₹499 price on the About page',
      page_url: 'https://corvana.com/about',
      note: 'corvana.com/about says ₹499 a month; the facts sheet says Starter ₹799 a month.',
    });
    expect(ids(fix)).toEqual(['b1', 'p1']);
    expect(ids(fixFor(siteFixes(input(findings)), key))).toEqual(['p1']);
  });

  it('opens robots.txt to the crawlers that decide what engines show, and not to GPTBot', () => {
    const shutTo = (...tokens: string[]) =>
      fixFor(
        siteFixes(
          input(
            check([HOME], { crawlers: crawlerAccess('read', ['/'], (token) => !tokens.includes(token)) }),
          ),
        ),
        FINDING.crawlers,
      );
    const chatgpt = shutTo('OAI-SearchBot', 'GPTBot');
    expect(chatgpt).toMatchObject({
      type: 'unblock_crawler',
      title: 'Let OAI-SearchBot in through robots.txt',
      page_url: 'https://corvana.com/robots.txt',
    });
    expect(ids(chatgpt)).toEqual(['d1', 'd2', 'c1', 'c2', 'p1', 'p2', 'r1']);
    expect(chatgpt?.targets[0]?.engines).toEqual(['chatgpt']);
    expect(shutTo('Googlebot')?.targets[0]?.engines).toEqual(['ai_overview', 'ai_mode']);
    const all = shutTo('OAI-SearchBot', 'Googlebot', 'Google-Extended');
    expect(all?.title).toBe('Let OAI-SearchBot, Googlebot and Google-Extended in through robots.txt');
    expect(all?.targets[0]?.engines).toBeNull();
    expect(ENGINES).toHaveLength(4);
    expect(shutTo('GPTBot')).toBeUndefined();
    expect(shutTo('PerplexityBot', 'Claude-User')).toBeUndefined();
  });

  it('adds a low-priority refresh for a page 13 months old, and none for a page without a date', () => {
    const findings = check([
      HOME,
      own('cited', '/blog/crm-for-real-estate', { lastModified: new Date('2025-10-31T09:00:00Z') }),
      own('cited', '/integrations', { lastModified: null }),
    ]);
    const fixes = siteFixes(
      input(findings, {
        titleOf: () => 'CRM for real estate agents',
        citedFor: (url) => (url.endsWith('/crm-for-real-estate') ? ['d2'] : []),
      }),
    ).filter((fix) => fix.type === 'refresh_page');
    expect(fixes).toEqual([
      {
        finding: 'refresh:/blog/crm-for-real-estate',
        type: 'refresh_page',
        title: 'Refresh “CRM for real estate agents”',
        page_url: 'https://corvana.com/blog/crm-for-real-estate',
        note: 'corvana.com/blog/crm-for-real-estate was last updated on 31 Oct 2025, more than 12 months ago.',
        priority: 'low',
        targets: [{ prompt_id: 'd2', engines: null }],
      },
    ]);
    const home = check([own('home', '/', { lastModified: new Date('2025-01-01T00:00:00Z') })]);
    expect(fixFor(siteFixes(input(home)), 'refresh:/')?.title).toBe('Refresh the home page');
  });

  it('knows a contradicted fact again however the model words it, and asks for one fix', () => {
    const office = {
      field: 'location',
      sheet: 'Head office: Indiranagar, Bengaluru',
      says: 'office in Koramangala',
      quote: 'Visit our office in Koramangala, Bengaluru.',
      url: 'https://corvana.com/contact',
    } as const;
    const reworded = { ...office, says: 'Koramangala, Bengaluru' };
    expect(FINDING.fact(office)).toBe('fact:location:head office indiranagar bengaluru:/contact');
    expect(FINDING.fact(reworded)).toBe(FINDING.fact(office));
    expect(FINDING.fact({ ...office, sheet: 'Branch: Andheri, Mumbai' })).not.toBe(FINDING.fact(office));
    // A figure is a figure, so another old price is another finding.
    expect(FINDING.fact({ ...OLD_PRICE, says: 'Rs 499 per month' })).toBe(FINDING.fact(OLD_PRICE));
    expect(FINDING.fact({ ...OLD_PRICE, says: '₹599 a month' })).not.toBe(FINDING.fact(OLD_PRICE));

    const findings = check([HOME, own('contact', '/contact')], {
      facts: { known: true, compared: 2, conflicts: [office, reworded, OLD_PRICE] },
    });
    const fixes = siteFixes(
      input(findings, { repeated: ({ says }) => (says === office.says ? ['d1'] : ['d1', 'r1']) }),
    ).filter((fix) => fix.type === 'update_fact');
    expect(fixes.map(({ finding, title }) => [finding, title])).toEqual([
      [FINDING.fact(office), 'Correct the location on the contact page'],
      [FINDING.fact(OLD_PRICE), 'Correct the old ₹499 price on corvana.com/about'],
    ]);
    expect(fixes[0]?.note).toBe(
      'corvana.com/contact says office in Koramangala and Koramangala, Bengaluru; the facts sheet says Head office: Indiranagar, Bengaluru.',
    );
    expect(ids(fixes[0])).toEqual(['d1', 'r1']);
  });

  it('gives each fix titles and notes the database takes', () => {
    const findings = check([HOME, own('about', '/about')], {
      facts: {
        known: true,
        compared: 2,
        conflicts: [{ ...OLD_PRICE, field: 'other', says: 'x'.repeat(200) }],
      },
    });
    for (const fix of siteFixes(input(findings, { topRival: 'A'.repeat(300) }))) {
      expect(fix.title.length).toBeGreaterThan(0);
      expect(fix.title.length).toBeLessThanOrEqual(200);
    }
  });
});

describe('a finding has one fix at a time', () => {
  const proposed = siteFixes(input(check([HOME])));
  const added = (status: 'todo' | 'done' | 'won' | null, before: string[] | null) =>
    fixesToAdd(proposed, status === null ? [] : [{ finding: 'comparison', status }], before).some(
      (fix) => fix.finding === 'comparison',
    );

  it('adds what has no fix yet, and leaves one under way alone', () => {
    expect(added(null, null)).toBe(true);
    expect(added('todo', ['comparison'])).toBe(false);
    expect(added('done', [])).toBe(false);
  });

  it('raises a won finding again only when it had gone away', () => {
    expect(added('won', ['comparison'])).toBe(false);
    expect(added('won', [])).toBe(true);
    expect(added('won', null)).toBe(false);
  });

  it('ignores fixes a person added', () => {
    expect(fixesToAdd(proposed, [{ finding: null, status: 'todo' }], null)).toHaveLength(proposed.length);
  });

  it('keeps a finding open while nobody can look at it again (SP-35)', () => {
    const before = [
      FINDING.comparison,
      FINDING.faq,
      FINDING.schema('FAQPage'),
      FINDING.schema('Organization'),
      FINDING.crawlers,
      FINDING.fact(OLD_PRICE),
      FINDING.refresh('https://corvana.com/blog/old/'),
    ];
    const none = check(
      [own('home', '/', { state: 'not_checked', reason: 'timeout', text: null, jsonLd: null })],
      {
        crawlers: crawlerAccess('could_not_check', [], () => true),
        facts: { known: true, compared: 0, conflicts: [] },
      },
    );
    expect(openAfter([], none, before)).toEqual(before);

    // Everything looked at and nothing found: all of it went away, but for the page nobody opened.
    const about = own('about', '/about', { jsonLd: [{ '@type': 'Organization' }] });
    const vs = own('comparison', '/corvana-vs-pipeloop');
    const faq = own('faq', '/faq', { jsonLd: [{ '@type': 'FAQPage' }] });
    const clean = check([HOME, about, vs, faq]);
    expect(openAfter([], clean, before)).toEqual([FINDING.refresh('https://corvana.com/blog/old/')]);
    expect(openAfter([], clean, null)).toEqual([]);

    // A page the model did not get to keeps its fact open; what is proposed is open in any case.
    const half = check([HOME, about, vs, faq], { facts: { known: true, compared: 3, conflicts: [] } });
    expect(openAfter(siteFixes(input(check([HOME]))), half, [FINDING.fact(OLD_PRICE)])).toEqual(
      expect.arrayContaining([FINDING.comparison, FINDING.fact(OLD_PRICE)]),
    );
  });
});
