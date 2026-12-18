import {
  ENGINES,
  RUNS_PER_CHECK,
  type Engine,
  type Sentiment,
  type SourceSubtype,
  type StoredBrand,
  type StoredCitation,
  type StoredClaim,
} from '@cq/core';
import type { PromptIntent } from '@cq/onboarding/prompts';
import { analyseAudit, auditReport, pagesToCheck, type AuditData, type SiteRead } from './compose';
import { crawlerAccess } from './crawlers';
import type { AuditRun } from './findings';
import type { FixQuestion } from './fixes';
import type { PageText } from './pages';
import { siteFacts, type KeyPageText } from './site-facts';

/**
 * The requirements' Corvana audit (step 10 section 5; F1's sample and the demo report's audit pages),
 * fictional, as an answer set: 240 requested answers, 236 returned, whose metrics come out at the
 * figures the requirements print. Nothing here is a result: the headline, the 4.5%, the 11 lost
 * questions and the fix scores are all computed from these answers by the code a real audit uses.
 */

export const SAMPLE_BRANDS = {
  corvana: 'b-corvana',
  pipeloop: 'b-pipeloop',
  briskly: 'b-briskly',
  salesmint: 'b-salesmint',
} as const;

const QUESTIONS: readonly (readonly [PromptIntent, string])[] = [
  ['discovery', 'Best CRM for small business in India'],
  ['discovery', 'Top CRM tools for sales teams in India'],
  ['comparison', 'Best alternative to Salesmint'],
  ['comparison', 'PipeLoop vs Briskly for a small team'],
  ['comparison', 'CRM comparison for small teams in India'],
  ['problem', 'Software to automate lead follow-ups'],
  ['price', 'Best free CRM for small business'],
  ['comparison', 'Best Indian CRM software compared'],
  ['price', 'Cheapest CRM for small business in India'],
  ['discovery', 'CRM for real estate agents in India'],
  ['price', 'CRM pricing for a 10-person team in India'],
  ['discovery', 'Best CRM software for startups in India'],
  ['price', 'CRM under ₹1,000 a month'],
  ['problem', 'CRM with WhatsApp integration'],
  ['discovery', 'Most trusted CRM brands in India'],
  ['discovery', 'Easiest CRM for first-time users'],
  ['problem', 'How to track sales leads without spreadsheets'],
  ['problem', 'How to choose a CRM for a small sales team'],
  ['price', 'CRM with monthly plans for small teams'],
  ['brand', 'How much does Corvana CRM cost?'],
];

const questionId = (index: number): string => `q${String(index + 1).padStart(2, '0')}`;

export const sampleQuestions: readonly FixQuestion[] = QUESTIONS.map(([intent, text], index) => ({
  id: questionId(index),
  text,
  intent,
  branded: intent === 'brand',
}));

/**
 * Who each answer names, in order: one column per question (the 19 that do not name Corvana), its
 * three runs split by `/`. P PipeLoop, B Briskly, S Salesmint, C Corvana, and three brands nobody
 * tracks: L Ledgerly, Q Quillbase, D Dealnest. `x` is a run that never came back.
 */
const NAMED: Readonly<Record<Engine, string>> = {
  chatgpt:
    'PBS/PBS/PBS PB/PL/P P/PB/PS PB/PB/ P/B/L P/PQ/ B/BP/B S//B S/L/ SD/S/ S/SP/ /L/ S//Q /B/L P/PD/ L//Q /PL/P B/D/ //L',
  gemini:
    'PB/PBS/P P//L P//PS B/L/ PB/P/PS /Q/x B/B/BP B/BP/L BS//B S/D/ S//S P/PC/ /S/L /B/Q S/L/ P/P/L L/D/x P/P/ S/L/x',
  ai_overview:
    'P/PB/PS B//L P/S/L PB//PB P/PB/P P//PQ B/L/ /B/L B/BP/ S/SP/ B/S/D CP/C/CB S/SC/ B//L L//x /Q/ //L S/D/ P/P/L',
  ai_mode:
    'P/S/L P/PB/PS S/P/L PB/PB/P P/B/ P//Q BP/B/B B/BS/L B//D P/PS/ P//PS L/Q/ SC/S/SC BC/BC/BC P/L/ S//L /D/ /S/L P//Q',
};

type Letter = 'P' | 'B' | 'S' | 'C' | 'L' | 'Q' | 'D';
const BRANDS: Readonly<
  Record<Letter, { readonly name: string; readonly id: string | null; readonly role: StoredBrand['role'] }>
> = {
  P: { name: 'PipeLoop', id: SAMPLE_BRANDS.pipeloop, role: 'rival' },
  B: { name: 'Briskly', id: SAMPLE_BRANDS.briskly, role: 'rival' },
  S: { name: 'Salesmint', id: SAMPLE_BRANDS.salesmint, role: 'rival' },
  C: { name: 'Corvana', id: SAMPLE_BRANDS.corvana, role: 'client' },
  L: { name: 'Ledgerly', id: null, role: 'unknown' },
  Q: { name: 'Quillbase', id: null, role: 'unknown' },
  D: { name: 'Dealnest', id: null, role: 'unknown' },
};

/** Positive, neutral and negative mentions of each brand (63/33/4, 59/35/6 and 45/50/5 per cent). */
const SENTIMENTS: Partial<Readonly<Record<Letter, readonly [number, number, number]>>> = {
  P: [44, 23, 3],
  B: [30, 18, 3],
  S: [18, 20, 2],
  C: [4, 6, 0],
};

/** Phrases and how many of a brand's mentions use them. */
const PHRASES: Partial<Readonly<Record<Letter, readonly (readonly [string, number])[]>>> = {
  P: [
    ['simple pipeline', 14],
    ['WhatsApp integration', 11],
  ],
  B: [
    ['generous free plan', 17],
    ['easy to set up', 6],
  ],
  S: [
    ['GST-ready invoicing', 12],
    ['built for Indian SMEs', 5],
  ],
  C: [['affordable', 4]],
};

/** The answer the report prints in full: ChatGPT, run 2 of 3, 7 September 2026, 10:42 IST. */
export const SAMPLE_EXACT =
  'For small businesses in India, three CRMs come up most often. PipeLoop is the popular pick for its simple pipeline and WhatsApp integration. Briskly offers a generous free plan, and Salesmint suits teams that need GST-ready invoicing.';

const STARTED_AT = '2026-09-07T05:08:00.000Z';
const MINUTE = 60_000;
/** When each engine's answers were captured, in minutes after the start. */
const READY: Readonly<Record<Engine, number>> = { chatgpt: 3, gemini: 4, ai_overview: 2, ai_mode: 1 };

interface Slot {
  readonly question: number;
  readonly engine: Engine;
  readonly run: number;
  /** Null for a run that never came back. */
  readonly letters: readonly Letter[] | null;
}

const slots: readonly Slot[] = ENGINES.flatMap((engine, at) =>
  NAMED[engine].split(' ').flatMap((cell, question) =>
    cell.split('/').map((run, index): Slot => ({
      question,
      engine,
      // Each question starts its three on another run, so the runs agree about as well as real ones.
      run: ((index + question + at) % RUNS_PER_CHECK) + 1,
      letters: run === 'x' ? null : ([...run] as Letter[]),
    })),
  ),
);

const isExact = (slot: Slot): boolean => slot.question === 0 && slot.engine === 'chatgpt' && slot.run === 2;

// Sources -----------------------------------------------------------------------------------------

interface Source {
  readonly site: string;
  readonly count: number;
  readonly class: StoredCitation['class'];
  readonly subtype?: SourceSubtype;
  readonly brand?: string;
  /** Answers it may be cited in; every answer when left out. */
  readonly where?: (slot: Slot) => boolean;
  readonly url?: string;
  readonly title?: string;
  /** One page of the site, cited in exactly these answers. */
  readonly at?: readonly string[];
}

const namesCorvana = (slot: Slot): boolean => slot.letters?.includes('C') ?? false;
const without = (slot: Slot): boolean => !namesCorvana(slot);
const comparison = (slot: Slot): boolean => QUESTIONS[slot.question]?.[0] === 'comparison';
/** Vendors' own pages turn up in comparison answers on Google's two AI engines only. */
const vendor = (slot: Slot): boolean =>
  !comparison(slot) || slot.engine === 'ai_overview' || slot.engine === 'ai_mode';

const review = (site: string, count: number): Source => ({
  site,
  count,
  class: 'third_party',
  subtype: 'review_site',
});
const directory = (site: string, count: number): Source => ({
  site,
  count,
  class: 'third_party',
  subtype: 'directory',
});
const community = (site: string, count: number): Source => ({ site, count, class: 'community' });

/** `engine question run`: where the three pages that list rivals and not Corvana are cited. */
const TOP_TEN =
  'chatgpt 1 1,chatgpt 1 2,gemini 1 1,chatgpt 2 1,gemini 5 1,chatgpt 7 1,gemini 7 1,chatgpt 9 1,gemini 10 1';
const ALTERNATIVES = 'chatgpt 1 2,chatgpt 3 1,chatgpt 3 2,ai_mode 3 1,ai_mode 4 1,chatgpt 6 1';
const THREAD = 'chatgpt 1 2,chatgpt 1 3,ai_overview 1 1,ai_overview 2 1,ai_overview 17 1';

export const SAMPLE_PAGES = {
  topTen: 'https://bestcrmguide.in/top-10-crm-tools-indian-smes',
  alternatives: 'https://saasreviewhub.com/pipeloop-alternatives',
  thread: 'https://www.reddit.com/r/smallbusinessindia/comments/crm_for_a_small_sales_team',
} as const;

/** 372 citations: 160 review sites, 89 rival sites, 56 community, 45 directories and 22 of Corvana's own. */
const SOURCES: readonly Source[] = [
  {
    ...review('bestcrmguide.in', 9),
    url: SAMPLE_PAGES.topTen,
    title: 'Top 10 CRM tools for Indian SMEs',
    at: TOP_TEN.split(','),
  },
  {
    ...review('saasreviewhub.com', 6),
    url: SAMPLE_PAGES.alternatives,
    title: 'PipeLoop alternatives',
    at: ALTERNATIVES.split(','),
  },
  {
    ...community('reddit.com', 5),
    url: SAMPLE_PAGES.thread,
    title: 'Which CRM do you use for a small sales team?',
    at: THREAD.split(','),
  },
  { ...directory('startupstack.in', 8), where: namesCorvana },
  { ...review('crmratings.in', 2), where: namesCorvana },
  { ...review('crmratings.in', 10), where: without },
  { ...review('bestcrmguide.in', 22), where: without },
  { ...review('saasreviewhub.com', 18), where: without },
  { ...community('reddit.com', 12), where: without },
  { site: 'pipeloop.com', count: 38, class: 'rival', brand: SAMPLE_BRANDS.pipeloop, where: vendor },
  { site: 'briskly.com', count: 29, class: 'rival', brand: SAMPLE_BRANDS.briskly, where: vendor },
  { site: 'salesmint.in', count: 22, class: 'rival', brand: SAMPLE_BRANDS.salesmint, where: vendor },
  { site: 'corvana.com', count: 22, class: 'own', brand: SAMPLE_BRANDS.corvana },
  ...[
    'crmverdict.in',
    'saaspicks.in',
    'smbtoolguide.com',
    'topcrmlist.in',
    'softwarewise.in',
    'reviewstack.in',
    'crmcompared.com',
    'bizappsreview.in',
    'salestoolkit.in',
    'crmradar.in',
    'appscout.in',
    'stackjudge.com',
    'toolsforsme.in',
  ].map((site) => review(site, 7)),
  review('crmdigest.in', 2),
  ...['quora.com', 'youtube.com', 'smallbizforum.in'].map((site) => community(site, 7)),
  ...['founderschat.in', 'salesfolk.in', 'indiasmetalk.in'].map((site) => community(site, 6)),
  ...['saasdirectory.in', 'crmindex.in'].map((site) => directory(site, 7)),
  ...['bizlistings.in', 'softwarefinder.in', 'indiasaaslist.in'].map((site) => directory(site, 6)),
  directory('startupindex.in', 5),
];

const slotName = (slot: Slot): string => `${slot.engine} ${slot.question + 1} ${slot.run}`;

/** Spreads the citations over the answers that came back: each site once per answer, evenly. */
function citationsBySlot(): Map<Slot, StoredCitation[]> {
  const returned = slots.filter((slot) => slot.letters !== null);
  const cited = new Map(returned.map((slot) => [slot, [] as StoredCitation[]] as const));
  for (const source of SOURCES) {
    const url = source.url ?? `https://${source.site}/${source.class === 'third_party' ? 'crm' : ''}`;
    const free = returned.filter(
      (slot) =>
        (source.at ? source.at.includes(slotName(slot)) : !isExact(slot) && (source.where?.(slot) ?? true)) &&
        !cited.get(slot)!.some((citation) => citation.site === source.site),
    );
    const chosen = source.at
      ? free
      : [...free]
          // The answers with fewest sources first; then spread over questions, runs and engines.
          .sort(
            (a, b) =>
              cited.get(a)!.length - cited.get(b)!.length ||
              ((a.question * 7 + a.run * 3 + ENGINES.indexOf(a.engine)) % 19) -
                ((b.question * 7 + b.run * 3 + ENGINES.indexOf(b.engine)) % 19) ||
              slotName(a).localeCompare(slotName(b)),
          )
          .slice(0, source.count);
    if (chosen.length !== source.count) throw new Error(`${source.site} needs ${source.count} answers`);
    for (const slot of chosen) {
      const list = cited.get(slot)!;
      list.push({
        position: list.length + 1,
        kind: 'website',
        title: source.title ?? `CRM on ${source.site}`,
        url,
        source_url: null,
        host: new URL(url).hostname,
        site: source.site,
        class: source.class,
        brand_id: source.brand ?? null,
        subtype: source.subtype ?? null,
        by: source.class === 'own' ? 'own_domain' : source.class === 'rival' ? 'rival_domain' : 'source_list',
        review_brand_ids: null,
      });
    }
  }
  return cited;
}

// Brands ------------------------------------------------------------------------------------------

/** Gives each of a brand's mentions its sentiment and phrases, spread evenly, the exact answer's first. */
function describe(letter: Letter): (slot: Slot) => { sentiment: Sentiment | null; phrases: string[] } {
  const mentions = slots.filter((slot) => slot.letters?.includes(letter));
  const order = [...mentions.filter(isExact), ...mentions.filter((slot) => !isExact(slot))];
  const counts = SENTIMENTS[letter];
  const spread = <T>(values: readonly T[]): T[] =>
    // Every seventh place in turn, so no engine or run gets all the positive ones.
    values
      .map((value, index) => ({ value, place: (index * 7) % values.length, index }))
      .sort((a, b) => a.place - b.place || a.index - b.index)
      .map(({ value }) => value);
  const sentiments = counts
    ? spread([
        ...Array.from({ length: counts[0] }, (): Sentiment => 'positive'),
        ...Array.from({ length: counts[1] }, (): Sentiment => 'neutral'),
        ...Array.from({ length: counts[2] }, (): Sentiment => 'negative'),
      ])
    : [];
  return (slot) => {
    const index = order.indexOf(slot);
    return {
      sentiment: sentiments[index] ?? null,
      phrases: (PHRASES[letter] ?? [])
        .filter(
          ([, count], at) => (index + at * (order.length > 30 ? 3 : 0)) % order.length < count || index === 0,
        )
        .map(([text]) => text),
    };
  };
}

const CLAUSE: Readonly<Record<string, string>> = {
  'simple pipeline': 'has a simple pipeline',
  'WhatsApp integration': 'offers WhatsApp integration',
  'generous free plan': 'comes with a generous free plan',
  'easy to set up': 'is easy to set up',
  'GST-ready invoicing': 'includes GST-ready invoicing',
  'built for Indian SMEs': 'is built for Indian SMEs',
  affordable: 'is affordable',
};

/** A short answer that names the brands in order, with their phrases word for word. */
function writeAnswer(
  names: readonly { readonly name: string; readonly phrases: readonly string[] }[],
): string {
  if (names.length === 0)
    return 'It depends on your team and budget. List what you need first, then try two or three tools before you decide.';
  return names
    .map(({ name, phrases }, index) => {
      const says = phrases.map((phrase) => CLAUSE[phrase] ?? phrase).join(' and ');
      const lead = index === 0 ? `${name} comes up first` : `${name} is another option`;
      return says ? `${lead}: it ${says}.` : `${lead}.`;
    })
    .join(' ');
}

const WRONG_PRICE: StoredClaim = {
  fact_field: 'price',
  claimed_value: '₹499 a month',
  contradicts: true,
  quote: 'Corvana’s Starter plan costs ₹499 a month.',
};

function storedBrand(
  markdown: string,
  position: number,
  brand: (typeof BRANDS)[Letter],
  about: { readonly sentiment: Sentiment | null; readonly phrases: readonly string[] },
): StoredBrand {
  const start = markdown.indexOf(brand.name);
  return {
    position,
    brand_id: brand.id,
    name: brand.name,
    role: brand.role,
    first_offset: start,
    mention_count: 1,
    spans: [{ alias: brand.name, start, end: start + brand.name.length }],
    sentiment: about.sentiment,
    phrases: [...about.phrases],
    found_by: brand.id ? 'both' : 'llm',
  };
}

const MODELS: Readonly<Record<Engine, string | null>> = {
  chatgpt: 'gpt-6',
  gemini: 'gemini-3.1-flash',
  ai_overview: null,
  ai_mode: null,
};

function sampleRuns(): AuditRun[] {
  const cited = citationsBySlot();
  const about = new Map(
    (Object.keys(BRANDS) as Letter[]).map((letter) => [letter, describe(letter)] as const),
  );
  const runs = slots.map((slot): AuditRun => {
    const base = {
      prompt_id: questionId(slot.question),
      engine: slot.engine,
      run: slot.run,
      model_label: MODELS[slot.engine],
    };
    if (slot.letters === null)
      return { ...base, status: null, extraction: null, claims: [], markdown: null, captured_at: null };
    const described = slot.letters.map((letter) => ({
      letter,
      name: BRANDS[letter].name,
      ...about.get(letter)!(slot),
    }));
    const markdown = isExact(slot) ? SAMPLE_EXACT : writeAnswer(described);
    return {
      ...base,
      status: 'ok',
      extraction: {
        status: 'complete',
        brands: described.map((brand, index) =>
          storedBrand(markdown, index + 1, BRANDS[brand.letter], brand),
        ),
        citations: cited.get(slot) ?? [],
      },
      claims: [],
      markdown,
      captured_at: new Date(
        Date.parse(STARTED_AT) + (READY[slot.engine] + (isExact(slot) ? 1 : 0)) * MINUTE,
      ).toISOString(),
    };
  });
  // The one question that names Corvana: 12 of 12 answers name it, 8 of them positively, and ChatGPT
  // gives the old price every time.
  const branded = ENGINES.flatMap((engine, at) =>
    Array.from({ length: RUNS_PER_CHECK }, (_, index): AuditRun => {
      const wrong = engine === 'chatgpt';
      const markdown = wrong
        ? `${WRONG_PRICE.quote} A free trial is available.`
        : 'Corvana’s Starter plan costs ₹799 a month, and a free trial is available.';
      return {
        prompt_id: questionId(QUESTIONS.length - 1),
        engine,
        run: index + 1,
        status: 'ok',
        model_label: MODELS[engine],
        extraction: {
          status: 'complete',
          brands: [
            storedBrand(markdown, 1, BRANDS.C, {
              sentiment: (at * RUNS_PER_CHECK + index) % 3 === 2 ? 'neutral' : 'positive',
              phrases: [],
            }),
          ],
          citations: [],
        },
        claims: wrong ? [WRONG_PRICE] : [],
        markdown,
        captured_at: new Date(Date.parse(STARTED_AT) + READY[engine] * MINUTE).toISOString(),
      };
    }),
  );
  return [...runs, ...branded];
}

// The site and the pages --------------------------------------------------------------------------

const SITE = 'https://corvana.com';
const KEY_PAGES: readonly KeyPageText[] = [
  { page: 'home', url: `${SITE}/`, text: 'Corvana CRM keeps small sales teams on top of every lead.' },
  {
    page: 'about',
    url: `${SITE}/about`,
    text: 'Corvana was founded in 2019 and has offices in Pune and Bengaluru. Plans start at ₹499 a month.',
  },
  {
    page: 'pricing',
    url: `${SITE}/pricing`,
    text: 'Starter ₹799 a month. Growth ₹1,499 a month. Every plan has a 14-day free trial.',
  },
];

export const sampleSite: SiteRead = {
  crawlers: crawlerAccess(
    'read',
    ['/', '/about', '/pricing'],
    (token) => token !== 'OAI-SearchBot' && token !== 'GPTBot',
  ),
  llmsTxt: 'absent',
  pages: KEY_PAGES,
  facts: siteFacts(
    [
      { field: 'price', value: '₹799 a month', sourceUrl: `${SITE}/pricing`, sure: true },
      { field: 'price', value: '₹499 a month', sourceUrl: `${SITE}/about`, sure: true },
      { field: 'founding_year', value: '2019', sourceUrl: `${SITE}/about`, sure: true },
      { field: 'location', value: 'Pune', sourceUrl: `${SITE}/about`, sure: true },
      { field: 'location', value: 'Bengaluru', sourceUrl: `${SITE}/about`, sure: true },
    ],
    KEY_PAGES,
  ),
  factsCheckedAt: STARTED_AT,
  pricing: { state: 'read', hasFaq: false },
};

const read = (title: string, text: string): PageText => ({ status: 'ok', title, text, truncated: false });

const PAGE_TEXTS: Readonly<Record<string, PageText>> = {
  [SAMPLE_PAGES.topTen]: read(
    'Top 10 CRM tools for Indian SMEs',
    'Top 10 CRM tools for Indian SMEs\n#1 PipeLoop, best for growing sales teams…\n#2 Briskly, best free plan\n#3 Salesmint, GST invoicing built in\n#4 Ledgerly, for accounts teams',
  ),
  [SAMPLE_PAGES.alternatives]: read(
    'PipeLoop alternatives',
    'Looking for something else?\nBriskly and Salesmint are the closest picks…',
  ),
  [SAMPLE_PAGES.thread]: read(
    'Which CRM do you use for a small sales team?',
    'Which CRM do you use for a small sales team?\nWe moved from spreadsheets to PipeLoop…\nBriskly works for us.',
  ),
  'https://crmratings.in/crm': read('CRM ratings', 'Ratings for Corvana, PipeLoop and Briskly.'),
  'https://startupstack.in/crm': read('Startup stack', 'Corvana: an affordable CRM for startups.'),
  // One page that could not be read: it says so, and counts for nothing.
  'https://crmdigest.in/crm': { status: 'not_checked', title: null, text: null, truncated: false },
};

const PLAIN_PAGE = read(
  'Choosing a CRM',
  'What to look for in a CRM: price, support and how it fits your team.',
);

const runs = sampleRuns();

/** Everything a real audit has when its answers are in. */
export const corvanaAudit: AuditData = {
  brand: 'Corvana CRM',
  short: 'Corvana',
  domain: 'corvana.com',
  category: 'CRM software',
  market: 'IN',
  language: 'en',
  startedAt: STARTED_AT,
  prospect: {
    id: SAMPLE_BRANDS.corvana,
    name: 'Corvana CRM',
    role: 'client',
    aliases: [{ alias: 'Corvana' }, { alias: 'corvana.com' }],
  },
  rivals: (['P', 'B', 'S'] as const).map((letter) => ({
    id: BRANDS[letter].id!,
    name: BRANDS[letter].name,
    role: 'rival' as const,
    aliases: [],
    found: false,
  })),
  questions: sampleQuestions,
  runs,
  site: sampleSite,
  pages: pagesToCheck(sampleQuestions, runs, (url) => url, 60).map((page) => ({
    page,
    stored: PAGE_TEXTS[page.url] ?? PLAIN_PAGE,
  })),
};

export const corvanaReport = auditReport(corvanaAudit, analyseAudit(corvanaAudit));
