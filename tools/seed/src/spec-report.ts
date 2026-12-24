import { addDays, ENGINES, seededRandom, type Engine } from '@cq/core';
import type { Claim, ProjectExtractor } from '@cq/extraction';
import { NORTHLIGHT, type WorkspaceSpec } from './data';
import {
  answerText,
  CORVANA_KEY,
  CORVANA_OTHERS,
  describeBrand,
  nameBrands,
  seedOf,
  shuffled,
  SPEC_MODEL_LABELS,
  specAnswer,
  TONE_WORDS,
  type BrandsNamed,
  type Described,
  type PhrasePlan,
  type Sentiments,
  type SpecAnswer,
  type SpecAnswerCitation,
  type SpecBrandRef,
  type SpecCheck,
} from './spec';
import type { FixPlan } from './spec-sources';

/*
 * Step 13's acceptance fixture (section 5; `pnpm seed:spec`): Corvana CRM's eleven weekly checks up to
 * 26 November 2026, from which the metric layer and the report make F6's own example, the November report
 * that Northlight Digital sends on 1 December. The plans below say how many answers name each brand,
 * how they speak of it and what they cite. Nothing here states a metric.
 */

/** The weeks, by their Mondays: two of September, five of October and four of November. */
export const REPORT_WEEKS: readonly string[] = Array.from({ length: 11 }, (_, nth) =>
  addDays('2026-09-14', nth * 7),
);
/** Each is checked on its Thursday. */
export const askedOn = (week: string): string => addDays(week, 3);

/** When the November report is made: two hours before 9:00 on 1 December in India. */
export const REPORT_MADE_AT = new Date('2026-12-01T01:30:00Z');

const corvana = NORTHLIGHT.projects.find((project) => project.brandName === 'Corvana CRM')!;

/**
 * A workspace of its own: Northlight's own Corvana holds the weeks of steps 08 and 11, whose numbers
 * these answers would change. Its reports go out under Northlight's name all the same.
 */
export const REPORT_WORKSPACE: WorkspaceSpec = {
  type: 'agency',
  name: 'Northlight Digital (November report)',
  billingCountry: 'IN',
  plan: 'starter',
  owner: 'priya',
  members: [
    { person: 'arjun', role: 'admin' },
    { person: 'sana', role: 'member' },
  ],
  pendingInvites: [],
  projects: [corvana],
};
export const REPORT_PROJECT = corvana;

// Who names Corvana ---------------------------------------------------------------------------------

/**
 * How many of a question's 3 runs name Corvana: a group for each week, and in it a digit each for ChatGPT,
 * Gemini, AI Overviews and AI Mode. Where only two runs came back it is a letter, a, b or c for none, one
 * or both of them, and "-" where none did.
 */
const NAMED: Readonly<Record<string, string>> = {
  'best CRM for small business in India': '0000 0000 0000 0000 0000 0100 0100 1010 2020 2021 2020',
  'top CRM tools for sales teams in India': '0001 0000 0000 0001 0000 0001 0000 1000 2010 2001 2010',
  'best alternative to Salesmint': '0111 011b 0b12 0111 0111 1b11 1111 1112 1b12 1112 1112',
  'PipeLoop vs Briskly for a small team': '0a11 0011 0011 0011 0b11 0011 0a11 0011 1011 1c11 1011',
  'CRM comparison for small teams in India': '0001 0001 0011 0001 0001 0001 1011 1010 0010 0010 0010',
  'software to automate lead follow-ups': '11-1 1111 1111 1a11 1111 111b 11-2 1112 1b12 1112 1112',
  'best free CRM for small business': '0211 0211 0211 0211 0211 0211 1211 1111 1111 1011 1011',
  'best Indian CRM software compared': '1111 1b11 1111 1111 1b11 1111 1111 1b12 2112 2112 2b12',
  'cheapest CRM for small business in India': '0001 1000 0010 0000 0010 1000 0101 1100 0100 0100 0010',
  'CRM for real estate agents in India': '1121 1121 1121 1121 1121 1121 1121 1122 1112 1102 1102',
  'CRM pricing for a 10-person team in India': '0000 0001 0001 0011 0011 0012 0021 0011 0011 1011 0011',
  'best CRM software for startups in India': '1000 1010 0010 0110 0010 0010 1010 1001 1002 0002 1002',
  'CRM under ₹1,000 a month': '0000 0000 0000 0001 0011 0001 0001 1010 0020 0021 0020',
  'CRM with WhatsApp integration': '1112 1112 1112 1122 1122 1122 1122 1122 2122 2122 1122',
  'CRM with GST invoicing': '1111 1111 1111 1111 1b11 1111 1111 1111 1111 2a11 1211',
  'how to manage leads from WhatsApp and Instagram': '1122 1112 1122 1122 11-2 1122 1122 1123 2123 2122 21-2',
  'best CRM for B2B sales in India': '0011 0a11 101b 1011 1011 1a11 1011 0011 1a11 1011 1b11',
  'easiest CRM to set up for a small team': '1111 1111 1b11 1111 111c 1011 1011 1b11 1111 2111 2111',
  'CRM with a mobile app for field sales': '1b11 1111 1112 1111 1b11 1111 1111 111c 1112 1b22 1112',
  'affordable CRM with email automation': '1111 1111 1112 1b12 1112 1112 1b22 1122 1122 2b22 1112',
  'CRM for a 5-person sales team': '1111 1b11 1111 1111 1111 1b11 1111 1112 1b12 1112 1112',
  'best CRM for service businesses in India': '1111 1111 1111 1b11 1111 1121 1121 1b21 1111 2121 1b11',
  'which CRM works with Tally': '0111 0111 11-1 1111 1111 1111 1111 1111 1112 11-1 1111',
  'sales pipeline software for small business': '0011 0a11 0011 b011 1011 1011 1a11 1011 101b 1011 1a11',
  'simple CRM with Hindi support': '1111 1112 1b12 1112 1112 1112 1112 1b12 2112 3122 2112',
};

/** The questions that name Corvana, in the same way, and the rival their answers set beside it. */
const BRANDED: Readonly<Record<string, readonly [named: string, beside: string | null]>> = {
  'Corvana vs PipeLoop': ['3333 3333 3323 3333 3333 3332 3333 3333 3332 3333 3333', 'PipeLoop'],
  'How much does Corvana CRM cost?': ['3c33 3333 3333 3332 3b33 3333 3333 3c33 3333 3c32 3b33', null],
  'Is Corvana CRM good for small teams?': [
    '3333 3332 3333 3333 3333 33c3 3333 3333 33c3 3333 3332',
    'Briskly',
  ],
};

/** The runs of each week in which ChatGPT still gives the price Corvana dropped long ago. */
const OLD_PRICE = [3, 2, 3, 3, 3, 2, 3, 3, 2, 2, 0] as const;
const PRICE_ASKED = 'How much does Corvana CRM cost?';

// What else the answers say and cite ----------------------------------------------------------------

/**
 * November's answers that name each brand, by the tone they take (positive, neutral, negative), and those
 * that use a phrase about it. The months before keep the proportions.
 */
const BRANDS: Readonly<
  Record<string, { readonly tones: Sentiments; readonly phrases: readonly PhrasePlan[] }>
> = {
  Corvana: {
    tones: [168, 215, 26],
    phrases: [
      ['affordable', 83, 'positive'],
      ['basic reporting', 35, 'neutral'],
    ],
  },
  PipeLoop: {
    tones: [525, 262, 34],
    phrases: [
      ['simple pipeline', 162, 'positive'],
      ['WhatsApp integration', 147, 'positive'],
    ],
  },
  Briskly: {
    tones: [349, 217, 36],
    phrases: [
      ['generous free plan', 205, 'positive'],
      ['easy to set up', 90, 'positive'],
    ],
  },
  Salesmint: {
    tones: [225, 219, 35],
    phrases: [
      ['GST-ready invoicing', 151, 'positive'],
      ['built for Indian SMEs', 74, 'neutral'],
    ],
  },
};
/** November's mentions of brands that Corvana's agency does not track. */
const UNTRACKED = 610;
/** The same of Corvana, in the answers to the questions that name it. */
const BRANDED_TALK: { readonly tones: Sentiments; readonly phrases: readonly PhrasePlan[] } = {
  tones: [97, 33, 6],
  phrases: [
    ['WhatsApp integration', 55, 'positive'],
    ['good value', 36, 'positive'],
  ],
};

/** What answers cite of Corvana's own, and the engines that do. */
const OWN = [
  { path: 'features/whatsapp', engines: ENGINES },
  { path: 'pricing', engines: ['chatgpt', 'ai_overview', 'ai_mode'] },
  { path: 'blog/crm-for-real-estate', engines: ['ai_mode'] },
  // Its Google Business Profile, which is no page.
  { path: null, engines: ['ai_overview', 'ai_mode'] },
] as const satisfies readonly { path: string | null; engines: readonly Engine[] }[];

interface MonthPlan {
  /** Brands named, Corvana included, in each week's answers. */
  readonly weekly: readonly number[];
  /** The same mentions by engine, over the month. */
  readonly byEngine: readonly number[];
  /** Corvana's places in the answers that name it, added up. */
  readonly places: number;
  /** Answers that show sources, by engine. */
  readonly sourced: readonly number[];
  /** Citations in them, of anybody. */
  readonly citations: number;
  /** Answers that cite each of `OWN`. */
  readonly own: readonly number[];
}

const MONTHS: readonly MonthPlan[] = [
  {
    weekly: [740, 738],
    byEngine: [369, 355, 374, 380],
    places: 490,
    sourced: [64, 76, 110, 114],
    citations: 1395,
    own: [16, 12, 4, 13],
  },
  {
    weekly: [753, 750, 745, 746, 751],
    byEngine: [936, 900, 950, 959],
    places: 1401,
    sourced: [160, 190, 275, 287],
    citations: 3455,
    own: [42, 32, 9, 31],
  },
  {
    weekly: [731, 731, 731, 728],
    byEngine: [728, 690, 740, 763],
    places: 1309,
    sourced: [180, 205, 274, 281],
    citations: 3600,
    own: [64, 41, 6, 15],
  },
];

/** Gemini's label in the weeks before its model changed; the check of 19 November reports the new one. */
const GEMINI_BEFORE = '3.5 Flash-Lite';
const GEMINI_CHANGED = '2026-11-16';

// The fix list --------------------------------------------------------------------------------------

/** The questions Corvana hopes to win by being listed. */
const LISTED: readonly string[] = [
  'best CRM for small business in India',
  'top CRM tools for sales teams in India',
  'best CRM software for startups in India',
  'cheapest CRM for small business in India',
  'CRM under ₹1,000 a month',
  'CRM comparison for small teams in India',
];

export type ReportFixPlan = Omit<FixPlan, 'questions' | 'finding'> & {
  readonly questions: readonly string[];
};

export const REPORT_FIXES: readonly ReportFixPlan[] = [
  {
    type: 'get_listed',
    title: 'Get listed on “Top 10 CRM tools for Indian SMEs”',
    page: 'bestcrmguide.in/top-crm-india',
    status: 'won',
    ownerRole: 'Agency content lead',
    dueOn: null,
    questions: LISTED,
    createdAt: '2026-10-01T09:00:00Z',
    doneAt: '2026-10-14T09:00:00Z',
    won: { at: '2026-11-13T09:00:00Z', note: 'The list names Corvana, and so do more answers since.' },
  },
  {
    type: 'update_fact',
    title: 'Remove the old ₹499 price from the About page',
    page: 'corvana.com/about',
    status: 'done',
    ownerRole: 'Client',
    dueOn: '2026-11-06',
    questions: [PRICE_ASKED],
    createdAt: '2026-10-26T09:00:00Z',
    doneAt: '2026-11-03T09:00:00Z',
    won: null,
  },
  {
    type: 'add_schema',
    title: 'Add FAQ schema to the pricing page',
    page: 'corvana.com/pricing',
    status: 'done',
    ownerRole: 'Agency developer',
    dueOn: '2026-11-10',
    questions: [
      'cheapest CRM for small business in India',
      'CRM under ₹1,000 a month',
      'CRM pricing for a 10-person team in India',
    ],
    createdAt: '2026-11-01T06:00:00Z',
    doneAt: '2026-11-10T09:00:00Z',
    won: null,
  },
  {
    type: 'comparison_page',
    title: 'Publish a Corvana vs PipeLoop comparison page',
    page: null,
    status: 'todo',
    ownerRole: 'Client marketing',
    dueOn: '2027-01-10',
    questions: ['PipeLoop vs Briskly for a small team', 'best alternative to Salesmint'],
    createdAt: '2026-11-01T06:01:00Z',
    doneAt: null,
    won: null,
  },
  {
    type: 'unblock_crawler',
    title: 'Let OAI-SearchBot in through robots.txt',
    page: 'corvana.com/robots.txt',
    status: 'done',
    ownerRole: 'Client developer',
    dueOn: '2026-11-20',
    questions: [
      'best free CRM for small business',
      'CRM with WhatsApp integration',
      'how to manage leads from WhatsApp and Instagram',
      'which CRM works with Tally',
    ],
    createdAt: '2026-11-01T06:02:00Z',
    doneAt: '2026-11-16T09:00:00Z',
    won: null,
  },
  {
    type: 'get_listed',
    title: 'Get listed on “PipeLoop alternatives”',
    page: 'saasreviewhub.com/pipeloop-alternatives',
    status: 'in_progress',
    ownerRole: 'Agency content lead',
    dueOn: '2026-12-20',
    questions: ['PipeLoop vs Briskly for a small team', 'best alternative to Salesmint'],
    createdAt: '2026-11-24T09:00:00Z',
    doneAt: null,
    won: null,
  },
];

// The generator -------------------------------------------------------------------------------------

/** One run as it is planned: whom it names and how, and what it cites. */
interface Planned extends BrandsNamed {
  /** Its week, by its place in `REPORT_WEEKS`. */
  readonly week: number;
  readonly question: string;
  readonly engine: Engine;
  readonly run: number;
  /** An answer came back. */
  readonly answered: boolean;
  readonly said: Map<string, Described>;
  /** The addresses it cites, Corvana's own first; null while it shows no sources. */
  cites: Cited[] | null;
  /** What it cites of Corvana's own. */
  own: Cited | null;
}

type Cited = Omit<SpecAnswerCitation, 'position'>;

const RUNS = [1, 2, 3] as const;
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** Whole numbers in the proportions given that add up to a total: what is left over goes to the largest parts. */
export function portions(total: number, weights: readonly number[]): number[] {
  const whole = sum(weights);
  const exact = weights.map((weight) => (whole === 0 ? 0 : (total * weight) / whole));
  const out = exact.map(Math.floor);
  const byRest = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { index } of byRest.slice(0, total - sum(out))) out[index]! += 1;
  return out;
}

/** A table whose rows and columns both add up to what is given, each row in proportion to what is left. */
export function table(rows: readonly number[], columns: readonly number[]): number[][] {
  if (sum(rows) !== sum(columns))
    throw new Error(`The rows add up to ${sum(rows)} and the columns to ${sum(columns)}`);
  let left = [...columns];
  return rows.map((row) => {
    const cells = portions(row, left);
    left = left.map((value, index) => value - cells[index]!);
    return cells;
  });
}

/** The runs of a question's cell in one week: which came back, and which of those name Corvana. */
function plannedCell(
  cell: Pick<Planned, 'week' | 'question' | 'engine'>,
  code: string,
  random: () => number,
): Planned[] {
  const letter = 'abc'.indexOf(code);
  const [missing, naming] = code === '-' ? [3, 0] : letter >= 0 ? [1, letter] : [0, Number(code)];
  const order = shuffled(RUNS, random);
  return RUNS.map((run) => {
    const nth = order.indexOf(run);
    return {
      ...cell,
      run,
      answered: nth >= missing,
      named: nth >= missing && nth < missing + naming,
      position: 0,
      others: 0,
      brands: [],
      said: new Map(),
      cites: null,
      own: null,
    };
  });
}

/** Every run of the questions of a table, in week, question, engine and run order. */
const plannedRuns = (questions: readonly (readonly [string, string])[], random: () => number): Planned[] =>
  REPORT_WEEKS.flatMap((_, week) =>
    questions.flatMap(([question, named]) =>
      ENGINES.flatMap((engine, index) =>
        plannedCell({ week, question, engine }, named.split(' ')[week]![index]!, random),
      ),
    ),
  );

/** Notes what each answer says of a brand: November's tones and phrases, scaled to these answers. */
function talkAbout(
  answers: readonly Planned[],
  brand: string,
  { tones, phrases }: { readonly tones: Sentiments; readonly phrases: readonly PhrasePlan[] },
): void {
  const naming = answers.filter((answer) => answer.brands.includes(brand));
  const said = naming.map((answer): Described => {
    const described: Described = { sentiment: 'neutral', phrases: [] };
    answer.said.set(brand, described);
    return described;
  });
  const share = naming.length / sum(tones);
  const [positive, neutral, negative] = portions(naming.length, tones);
  describeBrand(
    brand,
    said,
    [positive!, neutral!, negative!],
    phrases.map(([phrase, count, tone]) => [phrase, Math.round(count * share), tone]),
  );
}

/** One month's answers to the questions that do not name Corvana. */
function fillMonth(plan: MonthPlan, runs: readonly Planned[], random: () => number): void {
  const answers = runs.filter((run) => run.answered);
  const weeks = [...new Set(answers.map((answer) => answer.week))];
  const groups = weeks.flatMap((week) =>
    ENGINES.map((engine) => answers.filter((answer) => answer.week === week && answer.engine === engine)),
  );
  const naming = groups.map((group) => group.filter((answer) => answer.named).length);
  const mentions = table(plan.weekly, plan.byEngine).flat();
  const places = portions(plan.places, naming);
  const rivals = Object.keys(BRANDS).filter((name) => name !== 'Corvana');
  const others = mentions.map((count, index) => count - naming[index]!);
  const quotas = table(
    others,
    portions(sum(others), [...rivals.map((name) => sum(BRANDS[name]!.tones)), UNTRACKED]),
  );
  groups.forEach((group, index) => {
    const { week, engine } = group[0]!;
    nameBrands(
      group,
      {
        where: `${REPORT_WEEKS[week]} on ${engine}`,
        client: 'Corvana',
        places: places[index]!,
        mentions: mentions[index]!,
        rivals: rivals.map((name, nth) => [name, quotas[index]![nth]!]),
        others: CORVANA_OTHERS,
      },
      random,
    );
  });
  for (const [name, talk] of Object.entries(BRANDS)) talkAbout(answers, name, talk);
  cite(plan, groups, random);
}

const SITES: readonly Cited[] = Object.values(CORVANA_KEY.sites).flatMap((site) =>
  typeof site === 'string'
    ? []
    : [{ url: `https://${site.host}/${site.path}`, domain: site.host, title: site.title, kind: 'website' }],
);

/** Which of a month's answers show sources, which of those cite Corvana's own, and what else they cite. */
function cite(plan: MonthPlan, groups: readonly (readonly Planned[])[], random: () => number): void {
  const weeks = groups.length / ENGINES.length;
  const everyWeek = Array.from({ length: weeks }, () => 1);
  const sourced = table(portions(sum(plan.sourced), everyWeek), plan.sourced).flat();
  const showing = groups.flatMap((group, index) => {
    const shown = shuffled(group, random).slice(0, sourced[index]);
    if (shown.length < sourced[index]!) throw new Error('More answers with sources than answers');
    return shown;
  });

  OWN.forEach(({ path, engines }, page) => {
    const host = corvana.domains[0]!;
    const own: Cited =
      path === null
        ? {
            url: 'https://www.google.com/maps/place/corvana-crm',
            domain: 'google.com',
            title: 'Corvana CRM',
            kind: 'business_profile',
          }
        : { url: `https://${host}/${path}`, domain: host, title: 'Corvana', kind: 'website' };
    // Evenly over the weeks, and rather in an answer that names Corvana.
    for (let nth = 0; nth < plan.own[page]!; nth += 1) {
      const week = showing[0]!.week + ((nth + page) % weeks);
      const [chosen] = showing
        .filter(
          (answer) =>
            answer.week === week && !answer.own && (engines as readonly Engine[]).includes(answer.engine),
        )
        .map((answer) => ({ answer, rank: random() * (answer.named ? 0.5 : 1) }))
        .sort((a, b) => a.rank - b.rank);
      if (!chosen) throw new Error(`No answer is left to cite ${own.url}`);
      chosen.answer.own = own;
    }
  });

  const lengths = portions(
    plan.citations,
    showing.map(() => 3 + 2 * random()),
  );
  showing.forEach((answer, index) => {
    const rivals = corvana.rivals
      .filter((rival) => answer.brands.includes(rival.name) && random() < 0.4)
      .map((rival): Cited => ({
        url: `https://${rival.domains![0]}/features`,
        domain: rival.domains![0]!,
        title: rival.name,
        kind: 'website',
      }));
    answer.cites = shuffled(
      [...(answer.own ? [answer.own] : []), ...rivals, ...shuffled(SITES, random)].slice(0, lengths[index]),
      random,
    );
  });
}

/** One month's answers to the questions that name Corvana. */
function fillBranded(runs: readonly Planned[]): void {
  const answers = runs.filter((run) => run.answered);
  for (const answer of answers) {
    const beside = BRANDED[answer.question]![1];
    answer.brands.push(...(answer.named ? ['Corvana'] : []), ...(beside === null ? [] : [beside]));
    if (beside !== null) answer.said.set(beside, { sentiment: 'neutral', phrases: [] });
    answer.cites = [
      { url: 'https://corvana.com/pricing', domain: 'corvana.com', title: 'Corvana', kind: 'website' },
      SITES[0]!,
    ];
  }
  talkAbout(answers, 'Corvana', BRANDED_TALK);
}

const NOTHING_NAMED = 'It depends on what you need and your budget. Compare a few options before choosing.';

/** An answer as it is stored, with what a model would have said of it, read by the project's extractor. */
function written(answer: Planned, brands: readonly SpecBrandRef[], extractor: ProjectExtractor): SpecAnswer {
  const { engine, run } = answer;
  // An error of the provider's: nothing came back, which is not the same as an engine with no answer.
  if (!answer.answered)
    return {
      engine,
      run,
      status: 'error',
      modelLabel: null,
      markdown: '',
      citations: [],
      extraction: null,
    };
  const week = REPORT_WEEKS[answer.week]!;
  const modelLabel = engine === 'gemini' && week < GEMINI_CHANGED ? GEMINI_BEFORE : SPEC_MODEL_LABELS[engine];
  const claim = answer.question === PRICE_ASKED && answer.named ? priceIn(answer) : null;
  const said = answer.brands.map((name) => ({
    name,
    brandId: brands.find((brand) => brand.name === name)?.id ?? null,
    ...(answer.said.get(name) ?? { sentiment: 'neutral' as const, phrases: [] }),
  }));
  const options = said.map(({ name, sentiment, phrases }) => ({
    name,
    words: phrases.length > 0 ? phrases.join(', ') : TONE_WORDS[sentiment],
  }));
  return specAnswer(
    extractor,
    {
      engine,
      run,
      modelLabel,
      markdown:
        options.length === 0 ? NOTHING_NAMED : answerText(engine, options, claim ? `${claim.quote} ` : ''),
      citations: (answer.cites ?? []).map((site, index) => ({ ...site, position: index + 1 })),
    },
    askedOn(week),
    said,
    claim ? [claim] : [],
  );
}

/** What an answer says Corvana costs: ChatGPT gave the old price in some runs until 19 November. */
function priceIn({ engine, run, week }: Planned): Claim {
  const old = engine === 'chatgpt' && run <= OLD_PRICE[week]!;
  const price = old ? '₹499 a month' : '₹799 a month';
  return {
    factField: 'price',
    claimedValue: price,
    contradicts: old,
    quote: `Corvana starts at ${price}.`,
  };
}

/** Of 26 tried, the seed whose runs lie about as far apart as those of the demo report. */
const SEED = 'Corvana CRM, November 2026, 26';

/** Every check of the fixture, the same every time, read by the extractor the workers would build. */
export function reportChecks(brands: readonly SpecBrandRef[], extractor: ProjectExtractor): SpecCheck[] {
  const random = seededRandom(seedOf(SEED));
  const open = plannedRuns(Object.entries(NAMED), random);
  const branded = plannedRuns(
    Object.entries(BRANDED).map(([question, [named]]) => [question, named] as const),
    random,
  );
  let from = 0;
  for (const month of MONTHS) {
    const to = from + month.weekly.length;
    const inMonth = (answer: Planned) => answer.week >= from && answer.week < to;
    fillMonth(month, open.filter(inMonth), random);
    fillBranded(branded.filter(inMonth));
    from = to;
  }
  return REPORT_WEEKS.flatMap((week, nth) =>
    [open, branded].flatMap((answers) => {
      const ofWeek = answers.filter((answer) => answer.week === nth);
      return [...new Set(ofWeek.map((answer) => answer.question))].map((prompt): SpecCheck => ({
        week,
        prompt,
        branded: answers === branded,
        answers: ofWeek
          .filter((answer) => answer.question === prompt)
          .map((answer) => written(answer, brands, extractor)),
      }));
    }),
  );
}
