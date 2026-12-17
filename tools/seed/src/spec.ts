import {
  ENGINES,
  isBrandedPrompt,
  seededRandom,
  type AnswerStatus,
  type CitationClass,
  type Engine,
  type NoiseParams,
  type Sentiment,
  type SourceSubtype,
  type StoredBrand,
  type StoredCitation,
  type StoredDomain,
} from '@cq/core';
import type { ProjectSpec } from './data';

/*
 * The acceptance fixtures of step 08 (section 5; `pnpm seed:spec`): two weeks of answers for
 * Northlight Digital's four clients, fictional like the clients themselves, built so that the
 * metric layer turns them into exactly the numbers section 5 lists. Nothing here states a metric:
 * the plans below say which answers name which brand, where, with which sentiment and phrases, and
 * which cite which sites; `materialiseWeek` does the counting, as it does for real answers.
 */

/** The fixture's weeks: the week before, then the week of 30 November 2026 that section 5 shows. */
export const SPEC_WEEKS = ['2026-11-23', '2026-11-30'] as const;
export type SpecWeek = (typeof SPEC_WEEKS)[number];

/** The runs of a weekly check, in run order. */
export type Runs = readonly [number, number, number];
/** Positive, neutral and negative mentions. */
export type Sentiments = readonly [number, number, number];

/** A phrase, the answers that use it about the brand, and the sentiment it goes with. */
export type PhrasePlan = readonly [phrase: string, answers: number, tone?: Sentiment];

/** What one scope (the headline prompts, or the branded ones) holds in one week. */
export interface ScopePlan {
  /** Runs that came back without an answer: they leave every denominator (F2-20). */
  readonly invalid?: readonly {
    readonly prompt: string;
    readonly engine: Engine;
    readonly runs: readonly number[];
    readonly status: 'no_answer' | 'no_ai_overview';
  }[];
  /** Prompt cells fixed by section 5: how many of a prompt's valid runs on an engine name the client. */
  readonly cells?: Readonly<Record<string, Partial<Record<Engine, number>>>>;
  /** Valid answers naming the client, per run. */
  readonly named: Runs;
  /** The client's positions added up over those answers, per run. */
  readonly positionSum: Runs;
  /** Brands named, each once per answer, the client and untracked brands included, per run. */
  readonly mentions: Runs;
  /** Valid answers showing sources, per run. */
  readonly withSources: Runs;
  /** Of those, answers citing the client's own site, per run. */
  readonly cited: Runs;
  /** Answers naming each rival over the week. */
  readonly rivals: Readonly<Record<string, number>>;
  /** Each brand's mentions by sentiment over the week, the client's included. */
  readonly sentiment: Readonly<Record<string, Sentiments>>;
  readonly phrases?: Readonly<Record<string, readonly PhrasePlan[]>>;
}

export interface SpecClient {
  /** The project's brand name in the seed (`data.ts`). */
  readonly project: string;
  /** Brands the answers name that the project does not track. */
  readonly others: readonly string[];
  /** Sites cited beside the brands' own, by class. */
  readonly sources: readonly SpecSource[];
  readonly weeks: Readonly<Record<SpecWeek, { readonly headline: ScopePlan; readonly branded: ScopePlan }>>;
}

export interface SpecSource {
  readonly host: string;
  readonly title: string;
  readonly class: Extract<CitationClass, 'community' | 'third_party'>;
  readonly subtype?: SourceSubtype;
}

/** The model labels the fixture's answers carry (SP-36): the ones the stored answers report. */
export const SPEC_MODEL_LABELS: Readonly<Record<Engine, string | null>> = {
  chatgpt: 'gpt-6',
  gemini: '4 Hydrogen',
  ai_overview: null,
  ai_mode: null,
};

/**
 * σ for the fixture's verdicts. Noise parameters are global and measured from the 4-week repeat
 * (step 06), so the fixture brings its own instead of storing any: in percentage-point fractions
 * for rates and shares, places for average position. Without σ a significant move reads "baseline".
 */
export const SPEC_SIGMA: Readonly<Record<string, number>> = {
  mention_rate: 0.03,
  share_of_voice: 0.02,
  average_position: 0.25,
  citation_rate: 0.04,
  citation_share: 0.03,
  sentiment_positive: 0.05,
  sentiment_neutral: 0.05,
  sentiment_negative: 0.03,
};

/** ρ as the requirements' default (design effect 2.2), σ from `SPEC_SIGMA` for every engine. */
export const SPEC_NOISE: NoiseParams = { rho: {}, sigma: (_engine, metric) => SPEC_SIGMA[metric] ?? null };

// The fixtures --------------------------------------------------------------------------------------

const SOFTWARE_SOURCES: readonly SpecSource[] = [
  { host: 'g2.com', title: 'Best CRM software: reviews', class: 'third_party', subtype: 'review_site' },
  { host: 'capterra.in', title: 'CRM software in India', class: 'third_party', subtype: 'review_site' },
  {
    host: 'economictimes.indiatimes.com',
    title: 'CRM tools for SMEs',
    class: 'third_party',
    subtype: 'news',
  },
  { host: 'reddit.com', title: 'r/smallbusiness: which CRM?', class: 'community' },
  { host: 'quora.com', title: 'Which CRM is best for a small team?', class: 'community' },
];

const SKINCARE_SOURCES: readonly SpecSource[] = [
  { host: 'nykaa.com', title: 'Serums for sensitive skin', class: 'third_party', subtype: 'marketplace' },
  { host: 'vogue.in', title: 'Skincare brands to know', class: 'third_party', subtype: 'news' },
  { host: 'reddit.com', title: 'r/IndianSkincareAddicts', class: 'community' },
  { host: 'femina.in', title: 'Gentle skincare picks', class: 'third_party', subtype: 'news' },
];

const PET_SOURCES: readonly SpecSource[] = [
  { host: 'which.co.uk', title: 'Best dog food brands', class: 'third_party', subtype: 'review_site' },
  { host: 'reddit.com', title: 'r/DogAdvice: food recommendations', class: 'community' },
  { host: 'petsathome.com', title: 'Dog food', class: 'third_party', subtype: 'marketplace' },
];

const LEGAL_SOURCES: readonly SpecSource[] = [
  { host: 'avvo.com', title: 'Immigration lawyers', class: 'third_party', subtype: 'directory' },
  { host: 'reddit.com', title: 'r/immigration: finding a lawyer', class: 'community' },
  { host: 'martindale.com', title: 'Law firm ratings', class: 'third_party', subtype: 'directory' },
];

/**
 * Corvana CRM, section 5's overview, prompt table, brand descriptions and branded panel. The week
 * before gives the changes: mention rate 30.8%, share of voice 13.6%, average position 3.4 and
 * citation rate 12.9%.
 */
const CORVANA: SpecClient = {
  project: 'Corvana CRM',
  others: [
    'Zentrail',
    'Kestrel Sales',
    'Orbitly',
    'Dealhive',
    'Nimbus CRM',
    'Pathwise',
    'Clearbook',
    'Fernway',
  ],
  sources: SOFTWARE_SOURCES,
  weeks: {
    '2026-11-23': {
      headline: {
        invalid: [
          {
            prompt: 'CRM with WhatsApp integration',
            engine: 'ai_overview',
            runs: [1, 2, 3],
            status: 'no_ai_overview',
          },
          { prompt: 'CRM with GST invoicing', engine: 'gemini', runs: [1], status: 'no_answer' },
          { prompt: 'which CRM works with Tally', engine: 'chatgpt', runs: [2], status: 'no_answer' },
        ],
        named: [30, 31, 30],
        positionSum: [104, 103, 102],
        mentions: [223, 224, 222],
        withSources: [88, 88, 88],
        cited: [11, 12, 11],
        rivals: { PipeLoop: 190, Briskly: 140, Salesmint: 112 },
        sentiment: {
          Corvana: [36, 49, 6],
          PipeLoop: [120, 62, 8],
          Briskly: [80, 52, 8],
          Salesmint: [54, 50, 8],
        },
        phrases: {
          Corvana: [
            ['affordable', 17, 'positive'],
            ['basic reporting', 8, 'neutral'],
          ],
          PipeLoop: [
            ['simple pipeline', 35, 'positive'],
            ['WhatsApp integration', 30],
          ],
          Briskly: [
            ['easy to set up', 22, 'positive'],
            ['good mobile app', 15, 'positive'],
          ],
          Salesmint: [
            ['strong reporting', 19, 'positive'],
            ['pricey for small teams', 10, 'negative'],
          ],
        },
      },
      branded: {
        named: [11, 11, 11],
        positionSum: [15, 16, 15],
        mentions: [22, 23, 22],
        withSources: [11, 10, 11],
        cited: [5, 6, 5],
        rivals: { PipeLoop: 15, Briskly: 7, Salesmint: 5 },
        sentiment: { Corvana: [22, 9, 2], PipeLoop: [9, 5, 1], Briskly: [4, 3, 0], Salesmint: [3, 2, 0] },
        phrases: {
          Corvana: [
            ['WhatsApp integration', 12, 'positive'],
            ['good value', 8, 'positive'],
          ],
        },
      },
    },
    '2026-11-30': {
      headline: {
        invalid: [
          {
            prompt: 'CRM with WhatsApp integration',
            engine: 'ai_overview',
            runs: [1, 2, 3],
            status: 'no_ai_overview',
          },
          { prompt: 'CRM with GST invoicing', engine: 'gemini', runs: [1], status: 'no_answer' },
          { prompt: 'which CRM works with Tally', engine: 'chatgpt', runs: [2], status: 'no_answer' },
          { prompt: 'simple CRM with Hindi support', engine: 'ai_mode', runs: [3], status: 'no_answer' },
        ],
        cells: {
          'best CRM for small business in India': { chatgpt: 2, gemini: 0, ai_overview: 3, ai_mode: 1 },
          'CRM with WhatsApp integration': { chatgpt: 0, gemini: 0, ai_mode: 1 },
          'CRM under ₹1,000 a month': { chatgpt: 1, gemini: 0, ai_overview: 2, ai_mode: 0 },
        },
        named: [35, 38, 39],
        positionSum: [119, 110, 118],
        mentions: [267, 262, 260],
        withSources: [87, 87, 88],
        cited: [20, 24, 23],
        rivals: { PipeLoop: 220, Briskly: 162, Salesmint: 127 },
        sentiment: {
          Corvana: [46, 59, 7],
          PipeLoop: [141, 70, 9],
          Briskly: [94, 58, 10],
          Salesmint: [61, 57, 9],
        },
        phrases: {
          Corvana: [
            ['affordable', 21, 'positive'],
            ['basic reporting', 9, 'neutral'],
          ],
          PipeLoop: [
            ['simple pipeline', 41, 'positive'],
            ['WhatsApp integration', 37],
          ],
          Briskly: [
            ['easy to set up', 26, 'positive'],
            ['good mobile app', 18, 'positive'],
          ],
          Salesmint: [
            ['strong reporting', 22, 'positive'],
            ['pricey for small teams', 11, 'negative'],
          ],
        },
      },
      branded: {
        invalid: [
          { prompt: 'How much does Corvana CRM cost?', engine: 'gemini', runs: [3], status: 'no_answer' },
        ],
        cells: {
          'Corvana vs PipeLoop': { chatgpt: 3, gemini: 3, ai_overview: 3, ai_mode: 2 },
          'How much does Corvana CRM cost?': { chatgpt: 3, gemini: 2, ai_overview: 3, ai_mode: 3 },
          'Is Corvana CRM good for small teams?': { chatgpt: 3, gemini: 3, ai_overview: 3, ai_mode: 3 },
        },
        named: [12, 12, 10],
        positionSum: [16, 17, 14],
        mentions: [24, 25, 21],
        withSources: [11, 11, 10],
        cited: [6, 7, 5],
        rivals: { PipeLoop: 18, Briskly: 8, Salesmint: 6 },
        sentiment: { Corvana: [24, 8, 2], PipeLoop: [11, 6, 1], Briskly: [5, 3, 0], Salesmint: [3, 3, 0] },
        phrases: {
          Corvana: [
            ['WhatsApp integration', 14, 'positive'],
            ['good value', 9, 'positive'],
          ],
        },
      },
    },
  },
};

/** Halvora Skincare: section 5's real drop, mention rate 33.3% to 21.4%. */
const HALVORA: SpecClient = {
  project: 'Halvora Skincare',
  others: ['Mistral Glow', 'Pureleaf', 'Velora', 'Amberly', 'Neemora', 'Kaya Dew', 'Lumen Botanica'],
  sources: SKINCARE_SOURCES,
  weeks: {
    '2026-11-23': {
      headline: {
        named: [40, 40, 40],
        positionSum: [104, 106, 102],
        mentions: [280, 276, 279],
        withSources: [101, 99, 100],
        cited: [20, 19, 21],
        rivals: { Dewvale: 220, 'Saffra Skin': 185, 'Oriel Botanics': 150 },
        sentiment: {
          Halvora: [70, 43, 7],
          Dewvale: [125, 82, 13],
          'Saffra Skin': [98, 77, 10],
          'Oriel Botanics': [80, 61, 9],
        },
        phrases: {
          Halvora: [
            ['gentle on sensitive skin', 25, 'positive'],
            ['pricey', 6, 'negative'],
          ],
          Dewvale: [
            ['dermatologist recommended', 38, 'positive'],
            ['fragrance-free', 30],
          ],
        },
      },
      branded: {
        named: [8, 8, 8],
        positionSum: [9, 10, 9],
        mentions: [17, 17, 16],
        withSources: [8, 7, 7],
        cited: [4, 4, 3],
        rivals: { Dewvale: 11, 'Saffra Skin': 6, 'Oriel Botanics': 4 },
        sentiment: {
          Halvora: [18, 5, 1],
          Dewvale: [6, 4, 1],
          'Saffra Skin': [3, 3, 0],
          'Oriel Botanics': [2, 2, 0],
        },
        phrases: { Halvora: [['gentle on sensitive skin', 8, 'positive']] },
      },
    },
    '2026-11-30': {
      headline: {
        named: [25, 26, 26],
        positionSum: [70, 72, 75],
        mentions: [270, 265, 268],
        withSources: [100, 98, 101],
        cited: [18, 17, 19],
        rivals: { Dewvale: 230, 'Saffra Skin': 190, 'Oriel Botanics': 150 },
        sentiment: {
          Halvora: [40, 31, 6],
          Dewvale: [130, 85, 15],
          'Saffra Skin': [100, 80, 10],
          'Oriel Botanics': [80, 62, 8],
        },
        phrases: {
          Halvora: [
            ['gentle on sensitive skin', 14, 'positive'],
            ['pricey', 8, 'negative'],
          ],
          Dewvale: [
            ['dermatologist recommended', 40, 'positive'],
            ['fragrance-free', 31],
          ],
        },
      },
      branded: {
        named: [8, 8, 7],
        positionSum: [10, 9, 9],
        mentions: [17, 16, 15],
        withSources: [7, 7, 8],
        cited: [4, 3, 4],
        rivals: { Dewvale: 10, 'Saffra Skin': 6, 'Oriel Botanics': 4 },
        sentiment: {
          Halvora: [16, 6, 1],
          Dewvale: [6, 3, 1],
          'Saffra Skin': [3, 3, 0],
          'Oriel Botanics': [2, 2, 0],
        },
        phrases: { Halvora: [['gentle on sensitive skin', 7, 'positive']] },
      },
    },
  },
};

/** Brindle Pet Foods: 20 non-branded prompts, steady from one week to the next. */
const BRINDLE: SpecClient = {
  project: 'Brindle Pet Foods',
  others: ['Harrow & Hound', 'Meadowpaw', 'Fetchwell', 'Oakbarn', 'Pawsome Kitchen', 'Greyford'],
  sources: PET_SOURCES,
  weeks: {
    '2026-11-23': {
      headline: {
        named: [33, 33, 32],
        positionSum: [80, 82, 78],
        mentions: [190, 188, 186],
        withSources: [60, 62, 61],
        cited: [12, 13, 12],
        rivals: { Tailwell: 140, Kibblecraft: 120, 'Barkley & Bone': 100 },
        sentiment: {
          Brindle: [55, 38, 5],
          Tailwell: [80, 52, 8],
          Kibblecraft: [66, 48, 6],
          'Barkley & Bone': [50, 44, 6],
        },
        phrases: { Brindle: [['grain-free recipes', 20, 'positive']] },
      },
      branded: {
        named: [8, 8, 8],
        positionSum: [9, 9, 10],
        mentions: [15, 16, 15],
        withSources: [6, 6, 7],
        cited: [3, 3, 3],
        rivals: { Tailwell: 8, Kibblecraft: 6, 'Barkley & Bone': 3 },
        sentiment: {
          Brindle: [17, 6, 1],
          Tailwell: [5, 3, 0],
          Kibblecraft: [3, 3, 0],
          'Barkley & Bone': [2, 1, 0],
        },
      },
    },
    '2026-11-30': {
      headline: {
        named: [33, 34, 33],
        positionSum: [81, 80, 82],
        mentions: [191, 189, 188],
        withSources: [61, 62, 60],
        cited: [12, 13, 13],
        rivals: { Tailwell: 141, Kibblecraft: 121, 'Barkley & Bone': 99 },
        sentiment: {
          Brindle: [56, 39, 5],
          Tailwell: [81, 52, 8],
          Kibblecraft: [67, 48, 6],
          'Barkley & Bone': [49, 44, 6],
        },
        phrases: { Brindle: [['grain-free recipes', 21, 'positive']] },
      },
      branded: {
        named: [8, 8, 8],
        positionSum: [9, 10, 9],
        mentions: [15, 15, 16],
        withSources: [6, 7, 6],
        cited: [3, 3, 4],
        rivals: { Tailwell: 8, Kibblecraft: 5, 'Barkley & Bone': 4 },
        sentiment: {
          Brindle: [17, 6, 1],
          Tailwell: [5, 3, 0],
          Kibblecraft: [3, 2, 0],
          'Barkley & Bone': [2, 2, 0],
        },
      },
    },
  },
};

/** Quillmark Legal: 10 non-branded prompts, steady. */
const QUILLMARK: SpecClient = {
  project: 'Quillmark Legal',
  others: [
    'Harlan & Pike',
    'Stonebridge Law',
    'Calder Immigration',
    'Westvale Legal',
    'Brightline Visa',
    'Northgate Counsel',
  ],
  sources: LEGAL_SOURCES,
  weeks: {
    '2026-11-23': {
      headline: {
        named: [15, 15, 14],
        positionSum: [36, 35, 34],
        mentions: [95, 94, 93],
        withSources: [32, 31, 32],
        cited: [6, 6, 5],
        rivals: { 'Lexora Law': 70, 'Ashgrove Legal': 60, 'Merriwell Law': 50 },
        sentiment: {
          Quillmark: [24, 18, 2],
          'Lexora Law': [40, 27, 3],
          'Ashgrove Legal': [33, 24, 3],
          'Merriwell Law': [26, 21, 3],
        },
        phrases: { Quillmark: [['clear fixed fees', 9, 'positive']] },
      },
      branded: {
        named: [4, 4, 4],
        positionSum: [5, 4, 5],
        mentions: [8, 7, 8],
        withSources: [3, 3, 3],
        cited: [2, 1, 2],
        rivals: { 'Lexora Law': 4, 'Ashgrove Legal': 3, 'Merriwell Law': 2 },
        sentiment: {
          Quillmark: [9, 3, 0],
          'Lexora Law': [2, 2, 0],
          'Ashgrove Legal': [2, 1, 0],
          'Merriwell Law': [1, 1, 0],
        },
      },
    },
    '2026-11-30': {
      headline: {
        named: [15, 16, 15],
        positionSum: [37, 36, 35],
        mentions: [96, 95, 94],
        withSources: [32, 32, 31],
        cited: [6, 6, 6],
        rivals: { 'Lexora Law': 71, 'Ashgrove Legal': 60, 'Merriwell Law': 49 },
        sentiment: {
          Quillmark: [25, 19, 2],
          'Lexora Law': [41, 27, 3],
          'Ashgrove Legal': [33, 24, 3],
          'Merriwell Law': [25, 21, 3],
        },
        phrases: { Quillmark: [['clear fixed fees', 10, 'positive']] },
      },
      branded: {
        named: [4, 4, 4],
        positionSum: [4, 5, 5],
        mentions: [8, 8, 7],
        withSources: [3, 3, 3],
        cited: [1, 2, 2],
        rivals: { 'Lexora Law': 4, 'Ashgrove Legal': 3, 'Merriwell Law': 2 },
        sentiment: {
          Quillmark: [9, 3, 0],
          'Lexora Law': [2, 2, 0],
          'Ashgrove Legal': [2, 1, 0],
          'Merriwell Law': [1, 1, 0],
        },
      },
    },
  },
};

/** Northlight Digital's four clients, in the order section 5 lists them. */
export const SPEC_CLIENTS: readonly SpecClient[] = [HALVORA, CORVANA, BRINDLE, QUILLMARK];

// The generator -------------------------------------------------------------------------------------

/** The most brands one answer names, and the lowest place the client takes in one. */
const MAX_BRANDS = 6;
const MAX_POSITION = 6;

/** A cited source as `answers.citations` stores it (the adapters' common record, SP-13). */
export interface SpecAnswerCitation {
  readonly url: string;
  readonly domain: string;
  readonly title: string;
  readonly kind: 'website';
  readonly position: number;
}

export interface SpecExtraction {
  readonly brands: readonly StoredBrand[];
  readonly citations: readonly StoredCitation[];
  readonly domains: readonly StoredDomain[];
  readonly no_sources: boolean;
  readonly cited_not_named: boolean;
  readonly named_not_cited: boolean;
}

export interface SpecAnswer {
  readonly engine: Engine;
  readonly run: number;
  readonly status: AnswerStatus;
  readonly modelLabel: string | null;
  readonly markdown: string;
  readonly citations: readonly SpecAnswerCitation[];
  /** Null for a run that came back without an answer: there is nothing to extract. */
  readonly extraction: SpecExtraction | null;
}

export interface SpecCheck {
  readonly week: SpecWeek;
  readonly prompt: string;
  readonly branded: boolean;
  /** Every engine × run, in engine then run order. */
  readonly answers: readonly SpecAnswer[];
}

/** A brand of the project with the id the database (or a test) gave it. */
export interface SpecBrandRef {
  readonly id: string;
  readonly name: string;
  readonly role: 'client' | 'rival';
  /** Its own sites; the client's first is the one cited. */
  readonly domains: readonly string[];
}

interface Slot {
  readonly prompt: string;
  readonly promptIndex: number;
  readonly engine: Engine;
  readonly run: number;
  readonly status: AnswerStatus;
  named: boolean;
  position: number;
  /** How many brands other than the client the answer names. */
  others: number;
  readonly brands: string[];
  sources: boolean;
  cited: boolean;
}

interface Mention {
  readonly slot: Slot;
  readonly brand: string;
  sentiment: Sentiment;
  readonly phrases: string[];
}

class PlanError extends Error {}

function fail(message: string): never {
  throw new PlanError(message);
}

/** A stable seed from text, so every project, week and scope draws its own repeatable numbers. */
function seedOf(text: string): number {
  let hash = 2_166_136_261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [copy[index], copy[other]] = [copy[other]!, copy[index]!];
  }
  return copy;
}

/** `count` items spread evenly through the list, so a quota does not bunch up in the first prompts. */
function spread<T>(items: readonly T[], count: number): T[] {
  if (count > items.length) fail(`asked for ${count} of ${items.length}`);
  const picked: T[] = [];
  for (let index = 0; index < count; index += 1)
    picked.push(items[Math.floor(((index + 0.5) * items.length) / count)]!);
  return picked;
}

/** A weekly total split over the 3 runs as evenly as it goes. */
function perRun(total: number): Runs {
  const base = Math.floor(total / 3);
  const extra = total % 3;
  return [base + (extra > 0 ? 1 : 0), base + (extra > 1 ? 1 : 0), base];
}

/** Labels for `counts` items, interleaved so each label spreads through the list. */
function interleaved(counts: Sentiments): Sentiment[] {
  const labels: readonly Sentiment[] = ['positive', 'neutral', 'negative'];
  const total = counts[0] + counts[1] + counts[2];
  const given = [0, 0, 0];
  const out: Sentiment[] = [];
  for (let index = 0; index < total; index += 1) {
    let best = -1;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let label = 0; label < 3; label += 1) {
      if (given[label]! >= counts[label]!) continue;
      const score = (given[label]! + 1) / counts[label]!;
      if (score < bestScore) {
        best = label;
        bestScore = score;
      }
    }
    given[best]! += 1;
    out.push(labels[best]!);
  }
  return out;
}

/** The client's places in a run's answers naming it, adding up to `sum`. */
function positionsFor(count: number, sum: number, random: () => number): number[] {
  if (count === 0) return sum === 0 ? [] : fail('positions without answers naming the client');
  if (sum < count || sum > count * MAX_POSITION)
    fail(`no ${count} places from 1 to ${MAX_POSITION} add up to ${sum}`);
  const places = Array.from({ length: count }, () => 1 + Math.floor(random() * 5));
  let difference = sum - places.reduce((total, place) => total + place, 0);
  for (let index = 0; difference !== 0; index = (index + 1) % count) {
    const place = places[index]!;
    if (difference > 0 && place < MAX_POSITION) {
      places[index] = place + 1;
      difference -= 1;
    } else if (difference < 0 && place > 1) {
      places[index] = place - 1;
      difference += 1;
    }
  }
  return places;
}

interface ScopeInput {
  readonly key: string;
  readonly prompts: readonly string[];
  readonly plan: ScopePlan;
  readonly client: SpecBrandRef;
  readonly rivals: readonly SpecBrandRef[];
  readonly others: readonly string[];
}

/** Builds one scope's answers: which brands each names, in which order, how, and what it cites. */
function scopeSlots(input: ScopeInput): { slots: Slot[]; mentions: Mention[] } {
  const { plan, prompts } = input;
  const random = seededRandom(seedOf(input.key));
  const invalid = new Map<string, 'no_answer' | 'no_ai_overview'>();
  for (const entry of plan.invalid ?? []) {
    if (!prompts.includes(entry.prompt)) fail(`${input.key}: no prompt "${entry.prompt}"`);
    for (const run of entry.runs)
      invalid.set(`${entry.prompt}\u0000${entry.engine}\u0000${run}`, entry.status);
  }
  const slots: Slot[] = [];
  prompts.forEach((prompt, promptIndex) => {
    for (const engine of ENGINES)
      for (let run = 1; run <= 3; run += 1)
        slots.push({
          prompt,
          promptIndex,
          engine,
          run,
          status: invalid.get(`${prompt}\u0000${engine}\u0000${run}`) ?? 'ok',
          named: false,
          position: 0,
          others: 0,
          brands: [],
          sources: false,
          cited: false,
        });
  });
  const valid = slots.filter((slot) => slot.status === 'ok');

  // Which answers name the client: section 5's fixed cells first, the rest drawn per run.
  const locked = new Set<Slot>();
  for (const [prompt, engines] of Object.entries(plan.cells ?? {})) {
    if (!prompts.includes(prompt)) fail(`${input.key}: no prompt "${prompt}"`);
    for (const [engine, count] of Object.entries(engines)) {
      const cell = valid.filter((slot) => slot.prompt === prompt && slot.engine === engine);
      if (count > cell.length) fail(`${input.key}: ${prompt} on ${engine} has ${cell.length} valid runs`);
      cell.forEach((slot, index) => {
        slot.named = index < count;
        locked.add(slot);
      });
    }
  }
  for (let run = 1; run <= 3; run += 1) {
    const inRun = valid.filter((slot) => slot.run === run);
    const fixed = inRun.filter((slot) => locked.has(slot) && slot.named).length;
    const need = plan.named[run - 1]! - fixed;
    const free = inRun.filter((slot) => !locked.has(slot));
    if (need < 0 || need > free.length)
      fail(`${input.key}: run ${run} cannot name the client ${plan.named[run - 1]} times`);
    for (const slot of shuffled(free, random).slice(0, need)) slot.named = true;

    // The client's place, and room for the brands before and after it.
    const named = inRun.filter((slot) => slot.named);
    positionsFor(named.length, plan.positionSum[run - 1]!, random).forEach((place, index) => {
      named[index]!.position = place;
      named[index]!.others = place - 1;
    });
    let left = plan.mentions[run - 1]! - named.length - named.reduce((total, slot) => total + slot.others, 0);
    if (left < 0) fail(`${input.key}: run ${run} has too few mentions for the client's places`);
    while (left > 0) {
      const open = shuffled(
        inRun.filter((slot) => slot.others + (slot.named ? 1 : 0) < MAX_BRANDS),
        random,
      );
      if (open.length === 0) fail(`${input.key}: run ${run} cannot hold ${plan.mentions[run - 1]} mentions`);
      for (const slot of open) {
        if (left === 0) break;
        slot.others += 1;
        left -= 1;
      }
    }

    // Rivals into the answers with the most room left; untracked brands fill the rest.
    const room = (slot: Slot) => slot.others - slot.brands.length;
    for (const rival of input.rivals) {
      const quota = perRun(plan.rivals[rival.name] ?? 0)[run - 1]!;
      const candidates = shuffled(inRun, random)
        .filter((slot) => room(slot) > 0)
        .sort((a, b) => room(b) - room(a));
      if (quota > candidates.length)
        fail(`${input.key}: run ${run} has no room for ${quota} × ${rival.name}`);
      for (const slot of candidates.slice(0, quota)) slot.brands.push(rival.name);
    }
    for (const slot of inRun) {
      const names = shuffled(input.others, random).slice(0, room(slot));
      if (names.length < room(slot)) fail(`${input.key}: too few untracked brands`);
      slot.brands.push(...names);
    }
    for (const slot of inRun) {
      const order = shuffled(slot.brands, random);
      if (slot.named) order.splice(slot.position - 1, 0, input.client.name);
      slot.brands.splice(0, slot.brands.length, ...order);
    }

    // Sources: answers citing the client's site lean towards those naming it.
    const bySources = inRun
      .map((slot) => ({ slot, rank: random() * (slot.named ? 0.6 : 1) }))
      .sort((a, b) => a.rank - b.rank)
      .map((entry) => entry.slot);
    const cited = plan.cited[run - 1]!;
    const withSources = plan.withSources[run - 1]!;
    if (cited > withSources || withSources > inRun.length)
      fail(`${input.key}: run ${run} sources do not fit`);
    bySources.slice(0, cited).forEach((slot) => {
      slot.sources = true;
      slot.cited = true;
    });
    for (const slot of shuffled(bySources.slice(cited), random).slice(0, withSources - cited))
      slot.sources = true;
  }

  // Sentiments and phrases, brand by brand over the week.
  const mentions: Mention[] = [];
  for (const slot of valid)
    for (const brand of slot.brands) mentions.push({ slot, brand, sentiment: 'neutral', phrases: [] });
  for (const brand of [input.client, ...input.rivals]) {
    const own = mentions.filter((mention) => mention.brand === brand.name);
    const counts = input.plan.sentiment[brand.name] ?? fail(`${input.key}: no sentiment for ${brand.name}`);
    const labels = interleaved(counts);
    if (labels.length !== own.length)
      fail(`${input.key}: ${brand.name} has ${own.length} mentions, sentiment for ${labels.length}`);
    own.forEach((mention, index) => {
      mention.sentiment = labels[index]!;
    });
    for (const [phrase, count, tone] of input.plan.phrases?.[brand.name] ?? []) {
      const open = own.filter((mention) => mention.phrases.length < 3);
      const matching = open.filter((mention) => tone === undefined || mention.sentiment === tone);
      const rest = open.filter((mention) => !matching.includes(mention));
      const chosen =
        count <= matching.length
          ? spread(matching, count)
          : [...matching, ...spread(rest, count - matching.length)];
      for (const mention of chosen) mention.phrases.push(phrase);
    }
  }
  return { slots, mentions };
}

const INTROS: Readonly<Record<Engine, string>> = {
  chatgpt: 'Here is a short list to start from.',
  gemini: 'These are worth comparing:',
  ai_overview: 'Popular options include:',
  ai_mode: 'People often compare these:',
};

const TONE_WORDS: Readonly<Record<Sentiment, string>> = {
  positive: 'well reviewed by its users',
  neutral: 'a common choice',
  negative: 'mixed reviews on support',
};

/** The answer's text, and where each brand appears in it (UTF-16 offsets, as extraction stores them). */
function writeAnswer(
  slot: Slot,
  mentions: ReadonlyMap<string, Mention>,
): { markdown: string; spans: Map<string, { start: number; end: number }> } {
  const spans = new Map<string, { start: number; end: number }>();
  if (slot.brands.length === 0)
    return {
      markdown: 'It depends on what you need and your budget. Compare a few options before choosing.',
      spans,
    };
  let markdown = `${INTROS[slot.engine]}\n\n`;
  slot.brands.forEach((brand, index) => {
    const mention = mentions.get(brand)!;
    markdown += `${index + 1}. **`;
    const start = markdown.length;
    markdown += brand;
    spans.set(brand, { start, end: markdown.length });
    const words = mention.phrases.length > 0 ? mention.phrases.join(', ') : TONE_WORDS[mention.sentiment];
    markdown += `**: ${words}.\n`;
  });
  markdown += '\nCheck current prices before deciding.';
  return { markdown, spans };
}

function citationsOf(
  slot: Slot,
  client: SpecBrandRef,
  rivals: readonly SpecBrandRef[],
  sources: readonly SpecSource[],
  random: () => number,
): { stored: StoredCitation[]; answer: SpecAnswerCitation[] } {
  if (!slot.sources) return { stored: [], answer: [] };
  const picked: {
    host: string;
    title: string;
    class: CitationClass;
    brand_id: string | null;
    subtype: SourceSubtype | null;
  }[] = [];
  if (slot.cited) {
    const host = client.domains[0] ?? fail(`${client.name} has no site`);
    picked.push({
      host,
      title: `${client.name}: plans and features`,
      class: 'own',
      brand_id: client.id,
      subtype: null,
    });
  }
  const rival = rivals.find((each) => slot.brands.includes(each.name) && each.domains.length > 0);
  if (rival)
    picked.push({
      host: rival.domains[0]!,
      title: `${rival.name}`,
      class: 'rival',
      brand_id: rival.id,
      subtype: null,
    });
  const extra = picked.length === 0 ? 2 : 1;
  for (const source of shuffled(sources, random).slice(0, extra))
    picked.push({
      host: source.host,
      title: source.title,
      class: source.class,
      brand_id: null,
      subtype: source.subtype ?? null,
    });
  const stored: StoredCitation[] = [];
  const answer: SpecAnswerCitation[] = [];
  picked.forEach((entry, index) => {
    const url = `https://${entry.host}/${slot.prompt
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')}`;
    answer.push({ url, domain: entry.host, title: entry.title, kind: 'website', position: index + 1 });
    stored.push({
      position: index + 1,
      kind: 'website',
      title: entry.title,
      url,
      source_url: null,
      host: entry.host,
      site: entry.host,
      class: entry.class,
      brand_id: entry.brand_id,
      subtype: entry.subtype,
      by:
        entry.class === 'own'
          ? 'own_domain'
          : entry.class === 'rival'
            ? 'rival_domain'
            : entry.class === 'community'
              ? 'community_list'
              : 'source_list',
      review_brand_ids: null,
    });
  });
  return { stored, answer };
}

/** Every check of one client's fixture: both weeks, every prompt, every engine and run. */
export function specChecks(
  client: SpecClient,
  project: ProjectSpec,
  brands: readonly SpecBrandRef[],
): SpecCheck[] {
  const clientRef = brands.find((brand) => brand.role === 'client') ?? fail(`${client.project}: no client`);
  const rivals = brands.filter((brand) => brand.role === 'rival');
  const aliases = project.client.aliases.map((alias) => ({
    alias,
    matchCase: project.client.matchCase ?? false,
  }));
  const branded = (text: string) => isBrandedPrompt(text, aliases);
  const headlinePrompts = project.prompts.map((prompt) => prompt.text).filter((text) => !branded(text));
  const brandedPrompts = project.prompts.map((prompt) => prompt.text).filter(branded);
  const checks: SpecCheck[] = [];
  for (const week of SPEC_WEEKS) {
    for (const [scope, prompts] of [
      ['headline', headlinePrompts],
      ['branded', brandedPrompts],
    ] as const) {
      const key = `${client.project}|${week}|${scope}`;
      const { slots, mentions } = scopeSlots({
        key,
        prompts,
        plan: client.weeks[week][scope],
        client: clientRef,
        rivals,
        others: client.others,
      });
      const random = seededRandom(seedOf(`${key}|sources`));
      const bySlot = new Map<Slot, Map<string, Mention>>();
      for (const mention of mentions) {
        const own = bySlot.get(mention.slot) ?? new Map<string, Mention>();
        own.set(mention.brand, mention);
        bySlot.set(mention.slot, own);
      }
      for (const prompt of prompts) {
        const answers = slots
          .filter((slot) => slot.prompt === prompt)
          .map((slot): SpecAnswer => {
            if (slot.status !== 'ok')
              return {
                engine: slot.engine,
                run: slot.run,
                status: slot.status,
                modelLabel: SPEC_MODEL_LABELS[slot.engine],
                markdown: '',
                citations: [],
                extraction: null,
              };
            const own = bySlot.get(slot) ?? new Map<string, Mention>();
            const { markdown, spans } = writeAnswer(slot, own);
            const { stored, answer } = citationsOf(slot, clientRef, rivals, client.sources, random);
            const storedBrands = slot.brands.map((name, index): StoredBrand => {
              const span = spans.get(name)!;
              const ref = brands.find((brand) => brand.name === name);
              const mention = own.get(name)!;
              return {
                position: index + 1,
                brand_id: ref?.id ?? null,
                name,
                role: ref?.role ?? 'unknown',
                first_offset: span.start,
                mention_count: 1,
                spans: [{ alias: name, start: span.start, end: span.end }],
                sentiment: mention.sentiment,
                phrases: mention.phrases,
                found_by: ref ? 'both' : 'llm',
              };
            });
            const domains: StoredDomain[] = stored.map((citation) => ({
              host: citation.host!,
              site: citation.site!,
              class: citation.class,
              brand_id: citation.brand_id,
              subtype: citation.subtype,
              urls: 1,
            }));
            return {
              engine: slot.engine,
              run: slot.run,
              status: 'ok',
              modelLabel: SPEC_MODEL_LABELS[slot.engine],
              markdown,
              citations: answer,
              extraction: {
                brands: storedBrands,
                citations: stored,
                domains,
                no_sources: stored.length === 0,
                cited_not_named: slot.cited && !slot.named,
                named_not_cited: slot.named && stored.length > 0 && !slot.cited,
              },
            };
          });
        checks.push({ week, prompt, branded: scope === 'branded', answers });
      }
    }
  }
  return checks;
}
