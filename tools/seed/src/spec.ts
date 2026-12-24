import {
  ENGINES,
  isBrandedPrompt,
  seededRandom,
  type AnswerStatus,
  type CitationKind,
  type Engine,
  type NoiseParams,
  type Sentiment,
  type SourceSubtype,
} from '@cq/core';
import type { LearnedSite } from '@cq/db/pipeline';
import {
  ProjectExtractor,
  extractionRecord,
  type Claim,
  type ExtractionProject,
  type ExtractionRecord,
} from '@cq/extraction';
import type { ProjectSpec } from './data';

/*
 * The acceptance fixtures of steps 08 and 11 (section 5 of each; `pnpm seed:spec`): two weeks of
 * answers for Northlight Digital's four clients, fictional like the clients themselves, built so
 * that the metric layer turns them into exactly the numbers section 5 lists. Nothing here states a
 * metric: the plans below say which answers name which brand, where, with which sentiment and
 * phrases, and which cite which sites. The project's own extractor reads each answer and
 * `materialiseWeek` does the counting, as they do for real answers.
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
  /**
   * Every answer written out, where section 5 fixes who wins which question (step 11); drawn at
   * random without it. Per prompt, its engines in order, split by "|", each with its three runs. A
   * run is the brands it names, in order, a colon, and the sites it cites: a letter each, from the
   * client's `key`. "-" is a run without an answer. The totals above must still hold.
   */
  readonly answers?: Readonly<Record<string, string>>;
}

export interface SpecClient {
  /** The project's brand name in the seed (`data.ts`). */
  readonly project: string;
  /** Brands the answers name that the project does not track. */
  readonly others: readonly string[];
  /** Of the names above, those the agency took off its new-brand queue as brands it does not track. */
  readonly setAside?: readonly string[];
  /** Sites cited beside the brands' own. */
  readonly sources: readonly SpecSource[];
  /** What the letters of the written-out answers stand for. */
  readonly key?: SpecKey;
  readonly weeks: Readonly<Record<SpecWeek, { readonly headline: ScopePlan; readonly branded: ScopePlan }>>;
}

export interface SpecSource {
  readonly host: string;
  readonly title: string;
  /** The page cited; without it, one named after the question. */
  readonly path?: string;
  /** What the per-domain classifier says of a site the fixed lists do not know (F3-12). */
  readonly learned?: SourceSubtype | null;
}

export interface SpecKey {
  /** A brand, or a brand and how the answer writes its name: PipeLoop as "PipeLoop CRM". */
  readonly brands: Readonly<Record<string, string | readonly [brand: string, writtenAs: string]>>;
  /** A brand's own site, by its name, or another site. */
  readonly sites: Readonly<Record<string, string | SpecSource>>;
  /** Names that are not options but sites the answer's last line recommends, so always named last. */
  readonly publishers: readonly string[];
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
  { host: 'g2.com', title: 'Best CRM software: reviews' },
  { host: 'capterra.in', title: 'CRM software in India' },
  { host: 'economictimes.indiatimes.com', title: 'CRM tools for SMEs' },
  { host: 'reddit.com', title: 'r/smallbusiness: which CRM?' },
  { host: 'quora.com', title: 'Which CRM is best for a small team?' },
];

const SKINCARE_SOURCES: readonly SpecSource[] = [
  { host: 'nykaa.com', title: 'Serums for sensitive skin' },
  { host: 'vogue.in', title: 'Skincare brands to know' },
  { host: 'reddit.com', title: 'r/IndianSkincareAddicts' },
  { host: 'femina.in', title: 'Gentle skincare picks' },
];

const PET_SOURCES: readonly SpecSource[] = [
  { host: 'which.co.uk', title: 'Best dog food brands', learned: 'review_site' },
  { host: 'reddit.com', title: 'r/DogAdvice: food recommendations' },
  { host: 'petsathome.com', title: 'Dog food', learned: 'marketplace' },
];

const LEGAL_SOURCES: readonly SpecSource[] = [
  { host: 'avvo.com', title: 'Immigration lawyers', learned: 'directory' },
  { host: 'reddit.com', title: 'r/immigration: finding a lawyer' },
  { host: 'martindale.com', title: 'Law firm ratings', learned: 'directory' },
];

/** Real brands to Corvana's agency, which chose not to track them. */
export const CORVANA_OTHERS = [
  'Zentrail',
  'Kestrel Sales',
  'Orbitly',
  'Dealhive',
  'Nimbus CRM',
  'Pathwise',
  'Clearbook',
  'Fernway',
] as const;

/**
 * Corvana's written-out answers. The two last brands and Q reach the new-brand queue: Ledgerly, a
 * new rival; SaaSReviewHub, a review site that answers name; and PipeLoop by its product name.
 */
export const CORVANA_KEY: SpecKey = {
  brands: {
    C: 'Corvana',
    P: 'PipeLoop',
    Q: ['PipeLoop', 'PipeLoop CRM'],
    B: 'Briskly',
    S: 'Salesmint',
    a: 'Zentrail',
    b: 'Kestrel Sales',
    c: 'Orbitly',
    d: 'Dealhive',
    e: 'Nimbus CRM',
    f: 'Pathwise',
    g: 'Clearbook',
    h: 'Fernway',
    L: 'Ledgerly',
    H: 'SaaSReviewHub',
  },
  sites: {
    o: 'Corvana',
    p: 'PipeLoop',
    b: 'Briskly',
    s: 'Salesmint',
    g: { host: 'g2.com', title: 'Best CRM software: reviews', path: 'categories/crm' },
    k: { host: 'capterra.in', title: 'CRM software in India', path: 'directory/crm' },
    u: {
      host: 'saasreviewhub.com',
      title: 'PipeLoop alternatives',
      path: 'pipeloop-alternatives',
      learned: 'review_site',
    },
    l: {
      host: 'bestcrmguide.in',
      title: 'Top 10 CRM tools for Indian SMEs',
      path: 'top-crm-india',
      learned: null,
    },
    m: {
      host: 'smbtools.in',
      title: 'Best CRM software for Indian startups (2026)',
      path: 'best-crm-startups-india',
      learned: null,
    },
    n: { host: 'economictimes.indiatimes.com', title: 'CRM tools for SMEs', path: 'small-biz/crm-tools' },
    y: { host: 'youtube.com', title: 'Top 5 CRMs for small business (video)', path: 'watch?v=top5crms' },
    d: { host: 'reddit.com', title: 'r/smallbusiness: which CRM?', path: 'r/smallbusiness/which-crm' },
    q: { host: 'quora.com', title: 'Which CRM is best for a small team?', path: 'best-crm-small-team' },
  },
  publishers: ['SaaSReviewHub'],
};

/**
 * Corvana CRM. Step 08's section 5: the overview, prompt table, brand descriptions and branded
 * panel; the week before gives the changes (mention rate 30.8%, share of voice 13.6%, average
 * position 3.4, citation rate 12.9%). Step 11's section 5: the Competitors page of 30 November, whose
 * answers are written out because it fixes who wins which question.
 */
const CORVANA: SpecClient = {
  project: 'Corvana CRM',
  others: CORVANA_OTHERS,
  setAside: CORVANA_OTHERS,
  sources: SOFTWARE_SOURCES,
  key: CORVANA_KEY,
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
        answers: {
          'best CRM for small business in India':
            'PbBgC:pg BPC:k Pg:pg | PB:bd S:d B:lm | CBPc:ok PCScB:pu PBSC:ku | PB:yq PSBeH:gu PeCB:py',
          'top CRM tools for sales teams in India':
            'PBL: BSP:bgd P:ld | Ce:o Bg: P:ldq | PLBC:ogk SfBdPC:pbk PdcBC:bg | QB:k Q:kq QLBS:pg',
          'best alternative to Salesmint':
            'BedSC:o a:o P: | P:pkl SBPe:p PhSC:pgq | SBbPC:ob bBSPC:l BbPC:od | BgCP:od SPBgC:mq BCPf:bl',
          'PipeLoop vs Briskly for a small team':
            'SBP:bm B:b B: | SBP:gmd cB: B:d | PSBC:og CPSf:ok CSbP:o | P:p Pe:ul P:pk',
          'CRM comparison for small teams in India':
            'BCS:gd CB:ogk SCBP:o | B:bm P:l BSfH: | S:s SB:s P:k | S:sgn S:sny BP:n',
          'software to automate lead follow-ups':
            'SP:sgq SPB:s PSC:osn | BCP:o S:o C:o | PSB:smn SBPC:os SP:sy | fSCe:o eCPf:ogl Cf:og',
          'best free CRM for small business':
            'QS:pkm Q:pgk QB:p | PcBdC:b SBPC:pkm PdcBC:gky | P:l P:gky PB:p | B:l PB:k B:l',
          'best Indian CRM software compared':
            'BS:q CH: P:d | P:pky P:pg P:pu | cP:pd P:pgy Pbca:l | PSegC:on a:o B:l',
          'cheapest CRM for small business in India':
            'SP:d BLPCS: BPS:bld | P:py SP: PL:pg | LSPB:pgk PCB:k PCB:opy | P: BP:pgk P:pk',
          'CRM for real estate agents in India':
            'PCB:o Be:ogy CS:ogy | P:py BP:py PS:gk | gPBCb:m bBPC:m BSgCP:gd | BP:pgk P:gk fP:gy',
          'CRM pricing for a 10-person team in India':
            'BP:l BSP:d PCBS: | PaCgB:pgu PSaBC:pgk PSgaC:u | SbLCP:y PCbB:pu PBC: | SBCf:ok Cf:o PLC:okd',
          'best CRM software for startups in India':
            'bP:m PB:lmd BP:bm | P:p SPB:pk P:g | P:y B:ld B:l | SBCP:ol BSP:bl CPBS:op',
          'CRM under ₹1,000 a month':
            'PSH:psn SBaCP:sd PBH:n | BP:d d:g b: | BCPH: CPf:op Pf:o | S:sd S:s SPB:kn',
          'CRM with WhatsApp integration': 'P: Bg:l B: | aS: B: P:d | - - - | BP:m PBS:l BPSC:obd',
          'CRM with GST invoicing':
            'PhS:sdq SB:s S:s | - hcB:d PbB:pl | PBgS:gn PgB:pgk BP:k | PBbf:bd B:l fBS:b',
          'how to manage leads from WhatsApp and Instagram':
            'BSCP:op CSLBP:okl PCB:opk | PaB:ld BCPga:o BP:pm | gSC:s PaBC:o S:sln | S:sgl S:sn BPd:y',
          'best CRM for B2B sales in India':
            'P:g BePC:p CP:op | PB:g P:pkd P:pgu | Qfgb: bSQfB:gy gQH:u | S: CB:o Phb:',
          'easiest CRM to set up for a small team':
            'P:pgy PB:gky hSP:pgk | PBC:og P:p PS:gk | BbC:b PCBSc: BbShC:m | P:p BP:g SP:ky',
          'CRM with a mobile app for field sales':
            'PCBb:ob BCPS:op SbCBP:o | SPBbC:u PbBC:k PSBC:opy | P: Pg:puy P:pg | SBP:pg P: gPBSC:opg',
          'affordable CRM with email automation':
            'PS: P:g P:pg | PSeBC:o CBPSe:ok CSeP:o | S: a: bPBC:o | PCS:o CSPB:oy P:gl',
          'CRM for a 5-person sales team':
            'PBLCb:n ePgBC: PgbBC:pkd | cSaCL:ogk BCP:ol eCad:o | BPg:m SPLCg:m BdPgS:bkd | PdBSC:ky CP:ok PBSC:guy',
          'best CRM for service businesses in India':
            'bdPB:g hfC:o S:g | hPBCH: SBCP:osn PSCB:s | SBP:l BP:b BPSC:bmd | BP:n PS:sgd SCPB:psn',
          'which CRM works with Tally':
            'g:q - PcfSC:n | SPCcg:pgk BPSC:op cPCgS:ony | SBP:y P:p P: | S:slm d:q BSPdg:s',
          'sales pipeline software for small business':
            'fQSC:ud QLSfC:ogk QSdCL:ogy | LPCS:od BSeC:obg C:od | PLS:pg P:p PB:pk | P:p SBP:p P:u',
          'simple CRM with Hindi support': 'PBS:lm B:bk B:bl | B:bgd BSg:d PS: | B:n SH: S:syd | S:sm PS:s -',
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
        answers: {
          'Corvana vs PipeLoop': 'CP:op CP:o CP:op | CP:o PC:op CP:g | CP:pk CP:o PC:o | PC:p PC:pg PB:pk',
          'How much does Corvana CRM cost?': 'CB:o CPS:o CS:o | C:o SC:o - | BC:g C:o PC:o | CSP:k CgS:g BC:',
          'Is Corvana CRM good for small teams?':
            'BCP:o C:o C:o | C:g SC: CBP:g | BCd: Cf:g PC:k | C:o hCB:k C:d',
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

/** The fixtures' sites that no fixed list knows, as the per-domain classifier caches them (F3-12). */
export const SPEC_LEARNED_SITES: readonly LearnedSite[] = SPEC_CLIENTS.flatMap((client) => [
  ...client.sources,
  ...Object.values(client.key?.sites ?? {}).filter((site) => typeof site !== 'string'),
]).flatMap(({ host, learned }): LearnedSite[] =>
  learned === undefined ? [] : [{ site: host, class: 'third_party', subtype: learned }],
);

// The generator -------------------------------------------------------------------------------------

/** The most brands one answer names, and the lowest place the client takes in one. */
const MAX_BRANDS = 6;
const MAX_POSITION = 6;

/** A cited source as `answers.citations` stores it (the adapters' common record, SP-13). */
export interface SpecAnswerCitation {
  readonly url: string;
  readonly domain: string;
  readonly title: string;
  readonly kind: CitationKind;
  readonly position: number;
}

export interface SpecAnswer {
  readonly engine: Engine;
  readonly run: number;
  readonly status: AnswerStatus;
  readonly modelLabel: string | null;
  readonly markdown: string;
  readonly citations: readonly SpecAnswerCitation[];
  /** What the project's extractor stores for it; null for a run without an answer. */
  readonly extraction: ExtractionRecord | null;
}

export interface SpecCheck {
  /** The Monday it belongs to, `YYYY-MM-DD`. */
  readonly week: string;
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

interface Slot extends BrandsNamed {
  readonly prompt: string;
  readonly promptIndex: number;
  readonly engine: Engine;
  readonly run: number;
  readonly status: AnswerStatus;
  named: boolean;
  /** How the answer writes a brand, when not by the brand's own name. */
  readonly writtenAs: Map<string, string>;
  sources: boolean;
  cited: boolean;
  /** The sites a written-out answer cites, by their letters; null where they are drawn. */
  sites: readonly string[] | null;
}

interface Mention extends Described {
  readonly slot: Slot;
  readonly brand: string;
}

class PlanError extends Error {}

function fail(message: string): never {
  throw new PlanError(message);
}

/** A stable seed from text, so every project, week and scope draws its own repeatable numbers. */
export function seedOf(text: string): number {
  let hash = 2_166_136_261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

export function shuffled<T>(items: readonly T[], random: () => number): T[] {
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

/** The client's places in the answers naming it, adding up to `sum`. */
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

/** An answer whose brands `nameBrands` fills in. */
export interface BrandsNamed {
  /** It names the client. */
  readonly named: boolean;
  /** The client's place in it. */
  position: number;
  /** How many brands other than the client it names. */
  others: number;
  /** All of them, in the answer's order. */
  readonly brands: string[];
}

/**
 * Names the brands of some answers: the client in those that name it, at places that add up; each rival
 * in as many as its quota says, where there is most room; and untracked brands for the other mentions.
 */
export function nameBrands(
  answers: readonly BrandsNamed[],
  plan: {
    readonly where: string;
    readonly client: string;
    /** The client's places, added up. */
    readonly places: number;
    /** Brands named, each once per answer, the client included. */
    readonly mentions: number;
    readonly rivals: readonly (readonly [name: string, answers: number])[];
    readonly others: readonly string[];
  },
  random: () => number,
): void {
  // The client's place, and room for the brands before and after it.
  const named = answers.filter((answer) => answer.named);
  positionsFor(named.length, plan.places, random).forEach((place, index) => {
    named[index]!.position = place;
    named[index]!.others = place - 1;
  });
  let left = plan.mentions - named.length - named.reduce((total, answer) => total + answer.others, 0);
  if (left < 0) fail(`${plan.where} has too few mentions for the client's places`);
  while (left > 0) {
    const open = shuffled(
      answers.filter((answer) => answer.others + (answer.named ? 1 : 0) < MAX_BRANDS),
      random,
    );
    if (open.length === 0) fail(`${plan.where} cannot hold ${plan.mentions} mentions`);
    for (const answer of open) {
      if (left === 0) break;
      answer.others += 1;
      left -= 1;
    }
  }

  // Rivals into the answers with the most room left; untracked brands fill the rest.
  const room = (answer: BrandsNamed) => answer.others - answer.brands.length;
  for (const [rival, quota] of plan.rivals) {
    const candidates = shuffled(answers, random)
      .filter((answer) => room(answer) > 0)
      .sort((a, b) => room(b) - room(a));
    if (quota > candidates.length) fail(`${plan.where} has no room for ${quota} × ${rival}`);
    for (const answer of candidates.slice(0, quota)) answer.brands.push(rival);
  }
  for (const answer of answers) {
    const names = shuffled(plan.others, random).slice(0, room(answer));
    if (names.length < room(answer)) fail(`${plan.where}: too few untracked brands`);
    answer.brands.push(...names);
  }
  for (const answer of answers) {
    const order = shuffled(answer.brands, random);
    if (answer.named) order.splice(answer.position - 1, 0, plan.client);
    answer.brands.splice(0, answer.brands.length, ...order);
  }
}

/** What an answer says of a brand it names. */
export interface Described {
  sentiment: Sentiment;
  readonly phrases: string[];
}

/** Gives one brand's mentions their tones, interleaved, and each phrase its answers, spread among them. */
export function describeBrand(
  where: string,
  own: readonly Described[],
  tones: Sentiments,
  phrases: readonly PhrasePlan[] = [],
): void {
  const labels = interleaved(tones);
  if (labels.length !== own.length)
    fail(`${where} has ${own.length} mentions, sentiment for ${labels.length}`);
  own.forEach((mention, index) => {
    mention.sentiment = labels[index]!;
  });
  for (const [phrase, count, tone] of phrases) {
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

interface ScopeInput {
  readonly key: string;
  readonly prompts: readonly string[];
  readonly plan: ScopePlan;
  readonly client: SpecBrandRef;
  readonly rivals: readonly SpecBrandRef[];
  readonly others: readonly string[];
  readonly answerKey: SpecKey | undefined;
}

/** Builds one scope's answers: which brands each names, in which order, how, and what it cites. */
function scopeSlots(input: ScopeInput): { slots: Slot[]; mentions: Mention[] } {
  const { plan, prompts } = input;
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
          writtenAs: new Map(),
          sources: false,
          cited: false,
          sites: null,
        });
  });
  const valid = slots.filter((slot) => slot.status === 'ok');
  if (plan.answers) writeOut(input, plan.answers, slots);
  else draw(input, valid);

  // Sentiments and phrases, brand by brand over the week.
  const mentions: Mention[] = [];
  for (const slot of valid)
    for (const brand of slot.brands) mentions.push({ slot, brand, sentiment: 'neutral', phrases: [] });
  for (const brand of [input.client, ...input.rivals]) {
    describeBrand(
      `${input.key}: ${brand.name}`,
      mentions.filter((mention) => mention.brand === brand.name),
      input.plan.sentiment[brand.name] ?? fail(`${input.key}: no sentiment for ${brand.name}`),
      input.plan.phrases?.[brand.name],
    );
  }
  return { slots, mentions };
}

/** Fills the answers from the plan's totals: who is named where is drawn, the same every time. */
function draw(input: ScopeInput, valid: readonly Slot[]): void {
  const { plan, prompts } = input;
  const random = seededRandom(seedOf(input.key));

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

    nameBrands(
      inRun,
      {
        where: `${input.key}: run ${run}`,
        client: input.client.name,
        places: plan.positionSum[run - 1]!,
        mentions: plan.mentions[run - 1]!,
        rivals: input.rivals.map((rival) => [rival.name, perRun(plan.rivals[rival.name] ?? 0)[run - 1]!]),
        others: input.others,
      },
      random,
    );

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
}

/** Fills the answers a plan writes out, and checks that they add up to the plan's totals. */
function writeOut(
  input: ScopeInput,
  answers: Readonly<Record<string, string>>,
  slots: readonly Slot[],
): void {
  const { plan, client } = input;
  const key = input.answerKey ?? fail(`${input.key}: written-out answers need a key`);
  const unknown = Object.keys(answers).filter((prompt) => !input.prompts.includes(prompt));
  if (unknown.length > 0) fail(`${input.key}: no prompt "${unknown[0]}"`);
  for (const slot of slots) {
    const where = `${input.key}: ${slot.prompt} on ${slot.engine}, run ${slot.run}`;
    const run = answers[slot.prompt]?.split(' | ')[ENGINES.indexOf(slot.engine)]?.split(' ')[slot.run - 1];
    if (run === undefined) fail(`${where} is missing`);
    if ((run === '-') !== (slot.status !== 'ok')) fail(`${where}: "-" stands for a run without an answer`);
    if (run === '-') continue;
    const [brands = '', sites = ''] = run.split(':');
    for (const letter of brands) {
      const entry = key.brands[letter] ?? fail(`${where}: no brand "${letter}"`);
      const [brand, writtenAs] = typeof entry === 'string' ? [entry, undefined] : entry;
      if (slot.brands.includes(brand)) fail(`${where} names ${brand} twice`);
      slot.brands.push(brand);
      if (writtenAs !== undefined) slot.writtenAs.set(brand, writtenAs);
    }
    const firstPublisher = slot.brands.findIndex((brand) => key.publishers.includes(brand));
    if (
      firstPublisher >= 0 &&
      slot.brands.slice(firstPublisher).some((brand) => !key.publishers.includes(brand))
    )
      fail(`${where} names a brand after a publisher`);
    slot.sites = [...sites];
    slot.sources = slot.sites.length > 0;
    slot.cited = slot.sites.some((letter) => key.sites[letter] === client.name);
    slot.position = slot.brands.indexOf(client.name) + 1;
    slot.named = slot.position > 0;
    slot.others = slot.brands.length - (slot.named ? 1 : 0);
  }

  const expect = (what: string, found: number, planned: number) => {
    if (found !== planned) fail(`${input.key}: ${what} add up to ${found}, not ${planned}`);
  };
  const sum = (of: readonly Slot[], count: (slot: Slot) => number) =>
    of.reduce((total, slot) => total + count(slot), 0);
  for (let run = 1; run <= 3; run += 1) {
    const inRun = slots.filter((slot) => slot.run === run);
    const totals = [
      ['answers naming the client', plan.named, (slot: Slot) => Number(slot.named)],
      ['the client’s places', plan.positionSum, (slot: Slot) => slot.position],
      ['mentions', plan.mentions, (slot: Slot) => slot.brands.length],
      ['answers with sources', plan.withSources, (slot: Slot) => Number(slot.sources)],
      ['answers citing the client', plan.cited, (slot: Slot) => Number(slot.cited)],
    ] as const;
    for (const [what, planned, count] of totals)
      expect(`run ${run}: ${what}`, sum(inRun, count), planned[run - 1]!);
  }
  for (const [rival, planned] of Object.entries(plan.rivals))
    expect(
      `answers naming ${rival}`,
      sum(slots, (slot) => Number(slot.brands.includes(rival))),
      planned,
    );
  for (const [prompt, engines] of Object.entries(plan.cells ?? {}))
    for (const [engine, planned] of Object.entries(engines)) {
      const cell = slots.filter((slot) => slot.prompt === prompt && slot.engine === engine);
      expect(
        `${prompt} on ${engine}: runs naming the client`,
        sum(cell, (slot) => Number(slot.named)),
        planned,
      );
    }
}

const INTROS: Readonly<Record<Engine, string>> = {
  chatgpt: 'Here is a short list to start from.',
  gemini: 'These are worth comparing:',
  ai_overview: 'Popular options include:',
  ai_mode: 'People often compare these:',
};

export const TONE_WORDS: Readonly<Record<Sentiment, string>> = {
  positive: 'well reviewed by its users',
  neutral: 'a common choice',
  negative: 'mixed reviews on support',
};

/** An answer's text: the options in order, each with what it says of it, then what follows them. */
export const answerText = (
  engine: Engine,
  options: readonly { readonly name: string; readonly words: string }[],
  after = '',
): string =>
  `${INTROS[engine]}\n\n${options
    .map(({ name, words }, index) => `${index + 1}. **${name}**: ${words}.\n`)
    .join('')}\n${after}Check current prices before deciding.`;

/** The answer's text: the brands as a list, in order, then the sites it recommends by name. */
function writeAnswer(
  slot: Slot,
  mentions: ReadonlyMap<string, Mention>,
  publishers: readonly string[],
): string {
  if (slot.brands.length === 0)
    return 'It depends on what you need and your budget. Compare a few options before choosing.';
  const options = slot.brands
    .filter((brand) => !publishers.includes(brand))
    .map((brand) => {
      const mention = mentions.get(brand)!;
      const words = mention.phrases.length > 0 ? mention.phrases.join(', ') : TONE_WORDS[mention.sentiment];
      return { name: slot.writtenAs.get(brand) ?? brand, words };
    });
  const compared = slot.brands
    .filter((brand) => publishers.includes(brand))
    .map((brand) => `${brand} compares them side by side. `);
  return answerText(slot.engine, options, compared.join(''));
}

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

function citationsOf(
  slot: Slot,
  brands: readonly SpecBrandRef[],
  spec: SpecClient,
  random: () => number,
): SpecAnswerCitation[] {
  const siteOf = (name: string): SpecSource => {
    const brand = brands.find((each) => each.name === name);
    const host = brand?.domains[0] ?? fail(`${name} has no site`);
    return { host, title: brand?.role === 'client' ? `${name}: plans and features` : name };
  };
  let picked: SpecSource[] = [];
  if (slot.sites !== null)
    picked = slot.sites.map((letter) => {
      const site = spec.key?.sites[letter] ?? fail(`${spec.project}: no site "${letter}"`);
      return typeof site === 'string' ? siteOf(site) : site;
    });
  else if (slot.sources) {
    if (slot.cited) picked.push(siteOf(brands.find((brand) => brand.role === 'client')!.name));
    const rival = brands.find(
      (brand) => brand.role === 'rival' && slot.brands.includes(brand.name) && brand.domains.length > 0,
    );
    if (rival) picked.push(siteOf(rival.name));
    const extra = picked.length === 0 ? 2 : 1;
    picked.push(...shuffled(spec.sources, random).slice(0, extra));
  }
  return picked.map(({ host, title, path }, index) => ({
    url: `https://${host}/${path ?? slug(slot.prompt)}`,
    domain: host,
    title,
    kind: 'website',
    position: index + 1,
  }));
}

/**
 * The project as extraction reads it: its brands with their names, facts and sites, and the names
 * its agency took off the queue (`projectForExtraction` reads the same from the database).
 */
export function specProject(
  client: Pick<SpecClient, 'setAside'>,
  project: ProjectSpec,
  brands: readonly SpecBrandRef[],
): ExtractionProject {
  const specs = [project.client, ...project.rivals];
  return {
    brands: brands.map((brand) => {
      const spec = specs.find((each) => each.name === brand.name) ?? fail(`no brand ${brand.name}`);
      return {
        id: brand.id,
        name: brand.name,
        role: brand.role,
        aliases: spec.aliases.map((alias) => ({ alias, matchCase: spec.matchCase ?? false })),
      };
    }),
    facts: project.facts,
    ownDomains: project.domains,
    rivalDomains: brands
      .filter((brand) => brand.role === 'rival')
      .flatMap((brand) => brand.domains.map((domain) => ({ brandId: brand.id, domain }))),
    labels: [],
    ignored: (client.setAside ?? []).map((name) => ({ name, notABrand: false })),
  };
}

/** The project's extractor, knowing the fixture's sites as the classifier would have cached them. */
export const specExtractor = (
  project: ExtractionProject,
  sites: readonly LearnedSite[] = SPEC_LEARNED_SITES,
): ProjectExtractor => {
  const learned = new Map(sites.map((site) => [site.site, site]));
  return new ProjectExtractor(project, {
    learned: (host) => {
      const site = learned.get(host);
      return site && { class: 'third_party', subtype: site.subtype };
    },
  });
};

/** An answer that came back, with what a model would have said of it, read by the project's extractor. */
export function specAnswer(
  extractor: ProjectExtractor,
  answer: Pick<SpecAnswer, 'engine' | 'run' | 'markdown' | 'citations'> &
    Partial<Pick<SpecAnswer, 'modelLabel'>>,
  day: string,
  said: readonly {
    readonly name: string;
    readonly brandId: string | null;
    readonly sentiment: Sentiment;
    readonly phrases: readonly string[];
  }[],
  claims: readonly Claim[] = [],
): SpecAnswer {
  const { engine, markdown, citations } = answer;
  const extraction = extractor.remap(
    { engine, markdown, citations, providerBrandEntities: [], capturedOn: day },
    {
      skipped: false,
      calls: [],
      output: { brands: said, claims },
      factsHash: extractor.factsHash,
      failure: null,
      answeredBy: null,
    },
    'complete',
  );
  return {
    modelLabel: SPEC_MODEL_LABELS[engine],
    ...answer,
    status: 'ok',
    extraction: extractionRecord(extraction),
  };
}

/**
 * Every check of one client's fixture: both weeks, every prompt, every engine and run. Each answer
 * is stored with what a model would have said of it, read by the project's extractor: the seed
 * passes the one the workers would build, so a recompute changes nothing.
 */
export function specChecks(
  client: SpecClient,
  project: ProjectSpec,
  brands: readonly SpecBrandRef[],
  extractor: ProjectExtractor = specExtractor(specProject(client, project, brands)),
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
        answerKey: client.key,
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
            const markdown = writeAnswer(slot, own, client.key?.publishers ?? []);
            const citations = citationsOf(slot, brands, client, random);
            const said = slot.brands.map((name) => {
              const { sentiment, phrases } = own.get(name)!;
              const brandId = brands.find((brand) => brand.name === name)?.id ?? null;
              return { name: slot.writtenAs.get(name) ?? name, brandId, sentiment, phrases };
            });
            return specAnswer(
              extractor,
              { engine: slot.engine, run: slot.run, markdown, citations },
              week,
              said,
            );
          });
        checks.push({ week, prompt, branded: scope === 'branded', answers });
      }
    }
  }
  return checks;
}
