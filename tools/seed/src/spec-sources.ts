import { ENGINES, type Engine, type FixStatus, type FixType } from '@cq/core';
import type { LearnedSite } from '@cq/db/pipeline';
import type { ProjectExtractor } from '@cq/extraction';
import { FINDING } from '@cq/source-gaps/stored';
import { NORTHLIGHT, type Intent, type ProjectSpec, type WorkspaceSpec } from './data';
import {
  TONE_WORDS,
  answerText,
  specAnswer,
  type SpecAnswer,
  type SpecBrandRef,
  type SpecCheck,
} from './spec';

/*
 * The acceptance fixture of step 12 (section 5; `pnpm seed:spec`): twelve weeks of answers for Corvana
 * CRM, the pages they cite as their sites would serve them, Corvana's own site and its fix list. All of
 * it is invented, like Corvana. Nothing here states a count, a label, a score or a verdict: the tables
 * say which answers name whom and cite what, and what stands on each page; the metric layer counts, and
 * the worker's own checks read the pages.
 *
 * It has a workspace of its own, because steps 08 and 11 fix answers in Northlight's Corvana that cite
 * saasreviewhub.com beside Corvana, which this section says never happens (S12-44).
 */

const DAY_MS = 86_400_000;

/** When the fixture is looked at: its 30 days are 6 November to 5 December 2026. */
export const SOURCES_NOW = new Date('2026-12-05T10:00:00Z');
/** When its pages and its site were last checked, as in the prototype. */
export const PAGES_CHECKED = new Date('2026-12-01T06:00:00Z');

const FIRST_WEEK = Date.parse('2026-09-14T00:00:00Z');
/** The Mondays of its weekly checks, 14 September to 30 November 2026. */
export const SOURCES_WEEKS: readonly string[] = Array.from({ length: 12 }, (_, week) =>
  new Date(FIRST_WEEK + week * 7 * DAY_MS).toISOString().slice(0, 10),
);

// The questions -------------------------------------------------------------------------------------

interface Question {
  readonly text: string;
  readonly intent: Intent;
  /** A rival wins it: one stands first in every run of an engine, and Corvana behind two of them. */
  readonly lost: boolean;
  /** How many of its 12 answers name Corvana, week by week. */
  readonly named: readonly number[];
}

/**
 * The six questions of the startupstack.in fix name Corvana in 17 of 288 answers in the four weeks
 * before 14 October and in 49 of 288 in weeks two to five after it. The three about prices, which the
 * FAQ markup is for, do in 22 of 144 before 10 November; two of the four weeks after it are in.
 */
export const QUESTIONS: readonly Question[] = [
  {
    text: 'best CRM for small business in India',
    intent: 'discovery',
    lost: true,
    named: [0, 1, 0, 1, 1, 1, 1, 2, 2, 2, 2, 2],
  },
  {
    text: 'top CRM tools for sales teams in India',
    intent: 'discovery',
    lost: true,
    named: [1, 0, 1, 0, 1, 1, 2, 1, 2, 1, 2, 2],
  },
  {
    text: 'best CRM software for startups in India',
    intent: 'discovery',
    lost: true,
    named: [0, 1, 0, 1, 0, 1, 2, 2, 2, 3, 2, 2],
  },
  {
    text: 'cheapest CRM for small business in India',
    intent: 'price',
    lost: true,
    named: [2, 1, 2, 2, 2, 1, 2, 2, 2, 2, 3, 3],
  },
  {
    text: 'CRM under ₹1,000 a month',
    intent: 'price',
    lost: true,
    named: [2, 2, 1, 2, 2, 2, 1, 2, 2, 3, 3, 3],
  },
  {
    text: 'CRM pricing for a 10-person team in India',
    intent: 'price',
    lost: true,
    named: [1, 2, 2, 2, 2, 2, 2, 2, 3, 2, 3, 3],
  },
  {
    text: 'PipeLoop vs Briskly for a small team',
    intent: 'comparison',
    lost: true,
    named: [1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  },
  {
    text: 'best alternative to Salesmint',
    intent: 'comparison',
    lost: true,
    named: [1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 1, 2],
  },
  {
    text: 'CRM comparison for small teams in India',
    intent: 'comparison',
    lost: false,
    named: [1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 3, 3],
  },
  {
    text: 'best Indian CRM software compared',
    intent: 'comparison',
    lost: false,
    named: [1, 1, 0, 1, 2, 1, 2, 2, 2, 3, 2, 3],
  },
  {
    text: 'CRM for real estate agents in India',
    intent: 'discovery',
    lost: false,
    named: [1, 1, 1, 1, 1, 2, 2, 3, 2, 3, 3, 3],
  },
  {
    text: 'CRM with WhatsApp integration',
    intent: 'problem',
    lost: false,
    named: [5, 5, 6, 5, 6, 6, 6, 7, 7, 7, 8, 8],
  },
];

/** They name Corvana, so no answer to them may reach a count (F2-04). */
const BRANDED = ['Corvana vs PipeLoop', 'How much does Corvana CRM cost?'] as const;

const corvana = NORTHLIGHT.projects.find((project) => project.brandName === 'Corvana CRM')!;

export const SOURCES_PROJECT: ProjectSpec = {
  ...corvana,
  prompts: [
    ...QUESTIONS.map(({ text, intent }) => ({ text, intent, language: 'en' as const })),
    { text: BRANDED[0], intent: 'comparison', language: 'en' },
    { text: BRANDED[1], intent: 'price', language: 'en' },
  ],
};

export const SOURCES_WORKSPACE: WorkspaceSpec = {
  type: 'agency',
  name: 'Lanternfish Digital',
  billingCountry: 'IN',
  plan: 'starter',
  owner: 'priya',
  members: [
    { person: 'arjun', role: 'admin' },
    { person: 'sana', role: 'member' },
  ],
  pendingInvites: [],
  projects: [SOURCES_PROJECT],
};

// The pages -----------------------------------------------------------------------------------------

/** What its site serves when the worker asks for a page. */
export interface PageCopy {
  readonly status: 'ok' | 'video' | 'not_checked';
  /** Why the page fetcher could not read it. */
  readonly reason: string | null;
  readonly title: string | null;
  readonly text: string | null;
  /** What stands around the main text, and a thread's replies. */
  readonly otherText: string;
  readonly jsonLd: readonly unknown[];
  readonly lastModified: string | null;
}

const copyOf = (title: string | null, text: string | null, more: Partial<PageCopy> = {}): PageCopy => ({
  status: 'ok',
  reason: null,
  title,
  text,
  otherText: '',
  jsonLd: [],
  lastModified: null,
  ...more,
});

const unread = (reason: string): PageCopy => copyOf(null, null, { status: 'not_checked', reason });

/** Which of a page's answers name Corvana: all, none, or as it comes. */
type Naming = 'all' | 'none' | 'mixed';

/** Answers that cite a page in each four weeks. */
interface Cited {
  readonly answers: readonly [first: number, second: number, last: number];
  readonly naming: Naming;
  readonly engines: readonly Engine[];
  /** Any of these questions, by their place above, evenly; or, with `each`, one answer to each entry. */
  readonly questions: readonly number[];
  readonly each?: boolean;
}

export interface SourcePlan {
  /** Its address, without https://. */
  readonly at: string;
  /** The title the engines give it. */
  readonly title: string;
  readonly cited: readonly Cited[];
  /** Null for a page the worker has no reason to read. */
  readonly copy: PageCopy | null;
}

const ALL = QUESTIONS.map((_, index) => index);
const LOST = ALL.filter((index) => QUESTIONS[index]!.lost);

const always = (answers: number): Cited['answers'] => [answers, answers, answers];
const evenly = (
  answers: number,
  naming: Naming,
  questions: readonly number[] = ALL,
  engines: readonly Engine[] = ENGINES,
): Cited => ({ answers: always(answers), naming, questions, engines });
/** The questions of a page's answers, one by one. */
const exactly = (questions: readonly number[], engines: readonly Engine[]): Cited => ({
  answers: always(questions.length),
  naming: 'none',
  questions,
  engines,
  each: true,
});

type Row = readonly [path: string, title: string, answers: number, says: string];

/** A site's articles, none of them cited beside Corvana. */
const articles = (host: string, rows: readonly Row[]): SourcePlan[] =>
  rows.map(([path, title, answers, says]) => ({
    at: `${host}/${path}`,
    title,
    cited: [evenly(answers, 'none')],
    copy: copyOf(title, says),
  }));

/** Threads: the question, and the replies that stand below it. */
const threads = (rows: readonly Row[]): SourcePlan[] =>
  articles('reddit.com', rows).map((page) => ({
    ...page,
    copy: copyOf(page.title, page.title, { otherText: page.copy!.text ?? '' }),
  }));

export const LISTICLE = 'bestcrmguide.in/top-crm-india';
export const ALTERNATIVES = 'saasreviewhub.com/pipeloop-alternatives';
export const THREAD = 'reddit.com/r/smallbusiness/comments/which_crm_small_sales_team';
export const DIRECTORY = 'startupstack.in/tools/crm';

/** What startupstack.in's page said before Corvana was listed there. */
const DIRECTORY_BEFORE = copyOf(
  'Startup Stack: CRM tools',
  'CRM tools founders use, by votes.\nPipeLoop: pipelines for growing sales teams.\nBriskly: quick to set up.',
);
/** When that page was read: before Corvana's listing, and the day it was there. */
export const DIRECTORY_READ = [new Date('2026-10-01T06:00:00Z'), new Date('2026-10-14T06:00:00Z')] as const;

const THIRD_PARTY: readonly SourcePlan[] = [
  {
    at: LISTICLE,
    title: 'Top 10 CRM tools for Indian SMEs',
    cited: [exactly([0, 0, 1, 1, 2, 3, 4, 4, 8], ['chatgpt', 'gemini', 'ai_overview'])],
    copy: copyOf(
      'Top 10 CRM tools for Indian SMEs',
      [
        'We asked forty small firms which CRM they would buy again.',
        '#1 PipeLoop, best for growing sales teams',
        '#2 Briskly, the quickest to set up',
        '#3 Salesmint, good value for the basics',
        '#4 Ledgerly, for firms that invoice from the same tool',
        'The other six come from readers’ votes and change every quarter.',
      ].join('\n'),
    ),
  },
  {
    at: ALTERNATIVES,
    title: 'PipeLoop alternatives',
    cited: [exactly([6, 6, 7, 7, 8, 9], ['chatgpt', 'ai_mode'])],
    copy: copyOf(
      'PipeLoop alternatives',
      'Briskly and Salesmint are the closest picks for small teams.\nBoth import contacts from a spreadsheet and offer a free trial.',
    ),
  },
  {
    at: THREAD,
    title: 'Which CRM do you use for a small sales team?',
    cited: [exactly([0, 0, 6, 6, 8], ['gemini', 'ai_mode'])],
    copy: copyOf(
      'Which CRM do you use for a small sales team?',
      'Five of us, mostly calls and WhatsApp. What do you use?',
      {
        otherText:
          'We moved from spreadsheets to PipeLoop last year and would not go back.\nBriskly here. It took an afternoon to set up.',
      },
    ),
  },
  ...articles('saasreviewhub.com', [
    // Five that name Corvana, though no answer that cites them does.
    [
      'crm-for-small-business-india',
      'CRM for small business in India, compared',
      3,
      'Corvana suits teams that sell on WhatsApp; PipeLoop suits longer deals.',
    ],
    ['crm-with-whatsapp', 'CRMs that work with WhatsApp', 3, 'Corvana has a shared WhatsApp inbox.'],
    [
      'crm-pricing-india',
      'CRM pricing in India, plan by plan',
      3,
      'Corvana starts at ₹799 a month and Briskly at ₹899.',
    ],
    ['free-crm-trials', 'CRM free trials, compared', 2, 'Corvana’s trial lasts 14 days and needs no card.'],
    ['crm-for-real-estate', 'CRM software for real estate', 2, 'Corvana reminds agents of site visits.'],
    // Nine that name a rival and not Corvana.
    ['briskly-review', 'Briskly review', 3, 'Briskly is quick to set up, though its reports are thin.'],
    ['salesmint-review', 'Salesmint review', 3, 'Salesmint covers the basics well for a small team.'],
    ['pipeloop-review', 'PipeLoop review', 3, 'PipeLoop handles long sales cycles better than most.'],
    ['briskly-vs-salesmint', 'Briskly vs Salesmint', 3, 'Briskly wins on speed; Salesmint wins on price.'],
    [
      'pipeloop-vs-briskly',
      'PipeLoop vs Briskly',
      3,
      'PipeLoop suits larger teams, while Briskly is easier to start with.',
    ],
    [
      'salesmint-alternatives',
      'Salesmint alternatives',
      3,
      'PipeLoop and Briskly are the two that come up most.',
    ],
    ['cheapest-crm-india', 'The cheapest CRM plans in India', 2, 'Salesmint has the lowest first plan.'],
    ['crm-for-startups', 'CRM software for startups', 2, 'Most founders we asked began with Briskly.'],
    ['crm-for-field-sales', 'CRM apps for field sales', 2, 'PipeLoop’s app works without a connection.'],
    // Six that name nobody Corvana tracks.
    ['what-is-a-crm', 'What is a CRM?', 3, 'A CRM keeps every contact, deal and follow-up in one place.'],
    ['crm-checklist', 'A checklist for choosing a CRM', 3, 'Write down who will use it before you compare.'],
    ['crm-migration', 'Moving from spreadsheets to a CRM', 3, 'Clean the sheet first; import it once.'],
    ['crm-cost-guide', 'What a CRM should cost', 2, 'Count the seats you need this year, not next year.'],
    ['crm-for-sales-teams', 'How sales teams use a CRM', 2, 'The best teams log a call as it ends.'],
    ['lead-follow-up', 'Following up leads faster', 2, 'Reply within the hour, then set the next date.'],
  ]),
  ...threads([
    [
      'r/IndianStartups/comments/crm_recommendations',
      'CRM recommendations for a 6-person startup',
      3,
      'We tried PipeLoop first, then settled on Corvana.',
    ],
    [
      'r/smallbusiness/comments/whatsapp_crm',
      'Anyone using a CRM with WhatsApp?',
      2,
      'Corvana’s shared inbox has worked for us.',
    ],
    [
      'r/realestateindia/comments/crm_for_agents',
      'A CRM for a small property agency?',
      2,
      'Corvana, for the site-visit reminders.',
    ],
    [
      'r/sales/comments/pipeloop_or_briskly',
      'PipeLoop or Briskly for five people?',
      3,
      'Briskly, unless your deals take months.',
    ],
    [
      'r/smallbusiness/comments/cheap_crm',
      'Cheapest CRM that is not terrible',
      3,
      'Salesmint is cheap and does the job.',
    ],
    [
      'r/IndianStartups/comments/crm_under_1000',
      'A CRM for under ₹1,000 a month?',
      3,
      'Briskly’s first plan fits that.',
    ],
    [
      'r/sales/comments/leaving_salesmint',
      'Leaving Salesmint: what next?',
      3,
      'We moved to PipeLoop and have not looked back.',
    ],
    [
      'r/smallbusiness/comments/crm_for_two',
      'A CRM for a two-person business',
      2,
      'Briskly was the easiest to start with.',
    ],
    ['r/startups/comments/first_crm', 'What was your first CRM?', 2, 'PipeLoop, for about a year.'],
    [
      'r/sales/comments/crm_for_calls',
      'A CRM for a team that calls all day',
      2,
      'Salesmint logs calls without any set-up.',
    ],
    [
      'r/smallbusiness/comments/do_i_need_a_crm',
      'Do I even need a CRM?',
      3,
      'A shared sheet was enough for us until ten clients.',
    ],
    [
      'r/Entrepreneur/comments/crm_or_spreadsheet',
      'CRM or spreadsheet?',
      3,
      'Whichever one the team opens every morning.',
    ],
    [
      'r/sales/comments/pipeline_stages',
      'How many pipeline stages do you use?',
      3,
      'Five. Any more and nobody keeps them up to date.',
    ],
    [
      'r/IndianStartups/comments/gst_invoices',
      'Keeping leads and GST invoices together',
      2,
      'Two tools and a weekly export, sadly.',
    ],
    [
      'r/smallbusiness/comments/lead_follow_up',
      'How do you remember to follow up?',
      2,
      'A calendar reminder for every open quote.',
    ],
    [
      'r/sales/comments/crm_adoption',
      'Getting a team to use the CRM',
      2,
      'Our manager reads it out every Monday.',
    ],
    [
      'r/startups/comments/when_to_buy_crm',
      'When did you start paying for a CRM?',
      2,
      'When two of us called the same lead.',
    ],
  ]),
  ...articles('smbtools.in', [
    [
      'best-crm-startups-india',
      'Best CRM software for Indian startups (2026)',
      4,
      'Ledgerly is the newest name worth a look, alongside PipeLoop and Briskly.',
    ],
    [
      'whatsapp-tools',
      'WhatsApp tools for small business',
      3,
      'Corvana is the one CRM here with a shared inbox.',
    ],
  ]),
  {
    at: 'smbtools.in/crm-directory',
    title: 'CRM tools, listed',
    cited: [evenly(3, 'none')],
    copy: copyOf('CRM tools, listed', 'PipeLoop, Briskly and Salesmint are listed this month.', {
      otherText: 'Get listed here from ₹4,999 a month.',
    }),
  },
  ...articles('toolscout.in', [
    [
      'crm/top-rated',
      'Top-rated CRM tools',
      4,
      'PipeLoop leads our readers’ votes, with Briskly close behind.',
    ],
    ['crm/indian-tools', 'CRM tools made in India', 3, 'Corvana, from Pune, is built around WhatsApp.'],
    [
      'crm/how-we-test',
      'How we test CRM tools',
      3,
      'Two of us use each tool for a week with the same leads.',
    ],
  ]),
  {
    at: 'youtube.com/watch?v=k3Crm5Tools',
    title: 'Top 5 CRMs for small business',
    cited: [evenly(4, 'none', [0, 1, 8], ['ai_overview'])],
    copy: copyOf(
      'Top 5 CRMs for small business',
      'PipeLoop, Briskly and Salesmint side by side, and which one we would buy.',
      { status: 'video' },
    ),
  },
  // What nobody could read is "not checked", with why (F5-14).
  {
    at: 'crmcompare.co/salesmint-review',
    title: 'Salesmint review: pros and cons',
    cited: [evenly(3, 'none', [5, 7])],
    copy: unread('blocked'),
  },
  {
    at: 'suitefinder.in/crm',
    title: 'Find your CRM',
    cited: [evenly(4, 'none', [1, 2, 9])],
    copy: unread('robots'),
  },
  {
    at: 'techledger.news/india-crm-market-2026',
    title: 'India’s CRM market in 2026',
    cited: [evenly(3, 'none', [1, 2])],
    copy: copyOf(
      'India’s CRM market in 2026',
      'Spending on CRM grew again this year, and PipeLoop took most of it.',
      { jsonLd: [{ '@type': 'NewsArticle', isAccessibleForFree: false }] },
    ),
  },
  // Cited in two answers: too few for a label (F5-02).
  { at: 'indiestack.dev/crm', title: 'Small tools for small teams', cited: [evenly(2, 'none')], copy: null },
  // Sites that name Corvana already, always or at times: their pages are not read.
  {
    at: DIRECTORY,
    title: 'Startup Stack: CRM tools',
    cited: [
      { ...evenly(12, 'none', [0, 1, 2, 8, 9, 10]), answers: [12, 6, 0] },
      { ...evenly(21, 'all', [0, 1, 2, 8, 9, 10]), answers: [0, 9, 21] },
    ],
    copy: copyOf(
      'Startup Stack: CRM tools',
      'CRM tools founders use, by votes.\nCorvana: a WhatsApp inbox with a pipeline behind it.\nPipeLoop: pipelines for growing sales teams.\nBriskly: quick to set up.',
    ),
  },
  {
    at: 'crmratings.in/best-crm-small-business',
    title: 'Best CRM for small business, rated',
    cited: [evenly(10, 'all'), evenly(12, 'none')],
    copy: null,
  },
  {
    at: 'crmratings.in/crm-prices',
    title: 'CRM prices in India, rated',
    cited: [evenly(7, 'all'), evenly(7, 'none')],
    copy: null,
  },
  { at: 'g2.com/categories/crm', title: 'Best CRM software', cited: [evenly(30, 'mixed')], copy: null },
  {
    at: 'capterra.in/directory/crm',
    title: 'CRM software in India',
    cited: [evenly(27, 'mixed')],
    copy: null,
  },
  {
    at: 'economictimes.indiatimes.com/small-biz/crm-tools',
    title: 'CRM tools for SMEs',
    cited: [evenly(16, 'mixed')],
    copy: null,
  },
  {
    at: 'quora.com/What-is-the-best-CRM-for-small-business-in-India',
    title: 'What is the best CRM for small business in India?',
    cited: [evenly(14, 'mixed')],
    copy: null,
  },
];

export const WHATSAPP = 'corvana.com/features/whatsapp';
export const PRICING = 'corvana.com/pricing';
export const REAL_ESTATE = 'corvana.com/blog/crm-for-real-estate';
const PRICES = [3, 4, 5];
const NOT_AI_OVERVIEW: readonly Engine[] = ['chatgpt', 'gemini', 'ai_mode'];

const BRAND_SITES: readonly SourcePlan[] = [
  {
    at: WHATSAPP,
    title: 'WhatsApp CRM: one inbox for the whole team | Corvana',
    cited: [
      { ...evenly(0, 'mixed', [11]), answers: [22, 26, 36] },
      { ...evenly(0, 'all', [0, 1, 2, 8, 9, 10]), answers: [14, 16, 28] },
    ],
    copy: copyOf(
      'WhatsApp CRM: one inbox for the whole team | Corvana',
      'One WhatsApp inbox for the whole team.\nEvery chat becomes a lead, with its next follow-up.',
    ),
  },
  {
    at: PRICING,
    title: 'Plans and pricing | Corvana',
    cited: [
      { ...evenly(0, 'mixed', PRICES, NOT_AI_OVERVIEW), answers: [22, 24, 30] },
      { ...evenly(0, 'all', [0, 8, 9, 11], NOT_AI_OVERVIEW), answers: [6, 8, 11] },
    ],
    copy: copyOf(
      'Plans and pricing | Corvana',
      'Starter: ₹799 a month.\nGrowth: ₹1,499 a month.\nFrequently asked questions\nIs there a free trial?\nYes, 14 days, and no card is needed.',
      {
        jsonLd: [{ '@type': 'FAQPage', dateModified: '2026-11-10' }],
        lastModified: '2026-11-10T09:00:00Z',
      },
    ),
  },
  {
    at: REAL_ESTATE,
    title: 'A CRM for real estate agents | Corvana',
    cited: [{ ...evenly(0, 'mixed', [10], ['chatgpt']), answers: [8, 9, 6] }],
    copy: copyOf(
      'A CRM for real estate agents | Corvana',
      'Agents lose leads between the call and the site visit. Corvana reminds them of both.',
      { lastModified: '2025-11-01T09:00:00Z' },
    ),
  },
  { at: 'pipeloop.com/crm', title: 'PipeLoop', cited: [evenly(40, 'mixed', LOST)], copy: null },
  { at: 'brisklycrm.com/crm', title: 'Briskly', cited: [evenly(18, 'mixed', LOST)], copy: null },
  { at: 'salesmint.in/crm', title: 'Salesmint', cited: [evenly(14, 'mixed', LOST)], copy: null },
];

/** Every page the answers cite. */
export const SOURCE_PAGES: readonly SourcePlan[] = [...THIRD_PARTY, ...BRAND_SITES];

/** The rest of Corvana's site: what its monthly check reads beside the pages the answers cite. */
const OWN_SITE: readonly (readonly [at: string, copy: PageCopy])[] = [
  [
    'corvana.com/',
    copyOf(
      'Corvana: the CRM that lives in WhatsApp',
      'Corvana keeps every lead, chat and follow-up in one place.\nMade in Pune and Bengaluru since 2019.',
      { jsonLd: [{ '@type': 'Organization', name: 'Corvana' }], lastModified: '2026-11-18T09:00:00Z' },
    ),
  ],
  [
    'corvana.com/about',
    copyOf(
      'About Corvana',
      'Corvana started in Pune in 2019. Plans begin at ₹799 a month.\nOffices in Pune and Bengaluru.',
      { lastModified: '2026-10-19T09:00:00Z' },
    ),
  ],
  [
    'corvana.com/features',
    copyOf('Features | Corvana', 'A WhatsApp inbox, lead follow-ups and a mobile app.', {
      jsonLd: [{ '@type': 'SoftwareApplication', name: 'Corvana' }],
      lastModified: '2026-09-02T09:00:00Z',
    }),
  ],
  [
    'corvana.com/contact',
    copyOf('Contact Corvana', 'Write to us, or call the Pune office.', {
      lastModified: '2026-08-11T09:00:00Z',
    }),
  ],
];

const COPIES: ReadonlyMap<string, PageCopy> = new Map([
  ...SOURCE_PAGES.flatMap(({ at, copy }) => (copy ? [[at, copy] as const] : [])),
  ...OWN_SITE,
]);

/** A page as its site served it at a time, by its address with `https://`; null where there is none. */
export function pageCopy(url: string, at: Date): PageCopy | null {
  const address = url.replace(/^https:\/\//, '');
  if (address === DIRECTORY && at < DIRECTORY_READ[1]) return DIRECTORY_BEFORE;
  return COPIES.get(address) ?? null;
}

/**
 * robots.txt as Corvana's site serves it: GPTBot is kept out, which costs no search. The last two lines
 * keep the seed off the network: those files are read past the page fetcher's store.
 */
export const OWN_ROBOTS =
  'User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /llms.txt\nDisallow: /sitemap.xml\n';

/** The sites no fixed list knows, as the per-domain classifier caches them (F3-12). */
export const SOURCES_LEARNED: readonly LearnedSite[] = (
  [
    ['bestcrmguide.in', null],
    ['saasreviewhub.com', 'review_site'],
    ['smbtools.in', null],
    ['toolscout.in', 'review_site'],
    ['crmcompare.co', 'review_site'],
    ['suitefinder.in', 'directory'],
    ['techledger.news', 'news'],
    ['indiestack.dev', null],
    ['startupstack.in', 'directory'],
    ['crmratings.in', 'review_site'],
  ] as const
).map(([site, subtype]) => ({ site, class: 'third_party', subtype }));

// The fix list --------------------------------------------------------------------------------------

export interface FixPlan {
  readonly type: FixType;
  readonly title: string;
  /** The cited page it is about, or the client's own. */
  readonly page: string | null;
  /** What the site check calls it, and what it found. */
  readonly finding: readonly [key: string, note: string] | null;
  readonly status: FixStatus;
  readonly ownerRole: string;
  /** Null for a closed one. */
  readonly dueOn: string | null;
  /** The questions it should move, by their place above. */
  readonly questions: readonly number[];
  readonly createdAt: string;
  readonly doneAt: string | null;
  readonly won: { readonly at: string; readonly note: string } | null;
}

/** The fixes before the last site check, which adds one more: a page to refresh. */
export const FIXES: readonly FixPlan[] = [
  {
    type: 'get_listed',
    title: 'Get listed on “PipeLoop alternatives”',
    page: ALTERNATIVES,
    finding: null,
    status: 'in_progress',
    ownerRole: 'Agency content lead',
    dueOn: '2026-12-20',
    questions: [6, 7, 8, 9],
    createdAt: '2026-11-24T09:00:00Z',
    doneAt: null,
    won: null,
  },
  {
    type: 'comparison_page',
    title: 'Publish a Corvana vs PipeLoop comparison page',
    page: null,
    finding: [FINDING.comparison, 'No page on corvana.com compares Corvana with PipeLoop.'],
    status: 'todo',
    ownerRole: 'Client marketing',
    dueOn: '2027-01-10',
    questions: [6, 7, 8, 9],
    createdAt: '2026-11-01T06:00:00Z',
    doneAt: null,
    won: null,
  },
  {
    type: 'add_schema',
    title: 'Add FAQ schema to the pricing page',
    page: PRICING,
    finding: [
      FINDING.schema('FAQPage'),
      'corvana.com/pricing has questions and answers, and no FAQPage markup says so.',
    ],
    status: 'done',
    ownerRole: 'Agency developer',
    dueOn: '2026-11-10',
    questions: PRICES,
    createdAt: '2026-11-01T06:00:00Z',
    doneAt: '2026-11-10T09:00:00Z',
    won: null,
  },
  {
    type: 'update_fact',
    title: 'Correct the old ₹499 price on the About page',
    page: 'corvana.com/about',
    finding: null,
    status: 'won',
    ownerRole: 'Client',
    dueOn: null,
    questions: [3, 4],
    createdAt: '2026-10-01T09:00:00Z',
    doneAt: '2026-10-19T09:00:00Z',
    won: {
      at: '2026-11-24T09:00:00Z',
      note: 'The page shows ₹799 now, and no answer has repeated the old price since.',
    },
  },
  {
    type: 'get_listed',
    title: 'Get listed on “Startup Stack: CRM tools”',
    page: DIRECTORY,
    finding: null,
    status: 'done',
    ownerRole: 'Agency content lead',
    dueOn: '2026-10-15',
    questions: [0, 1, 2, 8, 9, 10],
    createdAt: '2026-10-01T09:00:00Z',
    doneAt: '2026-10-14T09:00:00Z',
    won: null,
  },
  {
    type: 'get_listed',
    title: 'Get listed on “Top 10 CRM tools for Indian SMEs”',
    page: LISTICLE,
    finding: null,
    status: 'todo',
    ownerRole: 'Agency content lead',
    dueOn: '2026-12-18',
    questions: [0, 1, 2, 3, 4, 8],
    createdAt: '2026-12-01T09:00:00Z',
    doneAt: null,
    won: null,
  },
];

// The answers ---------------------------------------------------------------------------------------

const RIVALS = ['PipeLoop', 'Briskly', 'Salesmint'] as const;
/** Named beside the rivals in some answers; Corvana's agency does not track it. */
const UNTRACKED = 'Ledgerly';
const RUNS = 3;

interface Planned {
  readonly week: number;
  readonly question: number;
  readonly engine: Engine;
  readonly run: number;
  /** Its place among the 576 answers of its four weeks. */
  readonly place: number;
  readonly named: boolean;
  readonly cites: SourcePlan[];
}

class FixtureError extends Error {}

const hostOf = (at: string): string => at.slice(0, at.indexOf('/'));

/** The answers of a question's week that name Corvana: spread over the engines, then over the runs. */
function namedIn(count: number, question: number, week: number): Set<string> {
  return new Set(
    Array.from({ length: count }, (_, nth) => {
      const engine = (nth + question + week) % ENGINES.length;
      const run = (Math.floor(nth / ENGINES.length) + question + week + engine) % RUNS;
      return `${engine}|${run + 1}`;
    }),
  );
}

function plannedAnswers(): Planned[] {
  return SOURCES_WEEKS.flatMap((_, week) =>
    QUESTIONS.flatMap(({ named }, question) => {
      const naming = namedIn(named[week] ?? 0, question, week);
      return ENGINES.flatMap((engine, at) =>
        Array.from({ length: RUNS }, (__, index): Planned => {
          const run = index + 1;
          const place = (((week % 4) * QUESTIONS.length + question) * ENGINES.length + at) * RUNS + index;
          return { week, question, engine, run, place, named: naming.has(`${at}|${run}`), cites: [] };
        }),
      );
    }),
  );
}

/**
 * Gives each page its citations in each four weeks, evenly over the questions, the engines and the
 * weeks, to answers that cite little so far. An answer cites somebody else's site once at most.
 */
function cite(answers: readonly Planned[]): void {
  const own = hostOf(WHATSAPP);
  for (const block of [0, 1, 2] as const) {
    const inBlock = answers.filter((answer) => Math.floor(answer.week / 4) === block);
    const quotas = SOURCE_PAGES.flatMap((page) => page.cited.map((cited) => ({ page, cited })))
      // Those with the least choice first.
      .sort((a, b) => rank(a.cited) - rank(b.cited));
    for (const { page, cited } of quotas) {
      const used = {
        question: new Map<number, number>(),
        engine: new Map<Engine, number>(),
        week: new Map<number, number>(),
      };
      const count = <K>(map: Map<K, number>, key: K) => map.get(key) ?? 0;
      const add = <K>(map: Map<K, number>, key: K) => map.set(key, count(map, key) + 1);
      for (let nth = 0; nth < cited.answers[block]; nth += 1) {
        const asked = cited.each ? [cited.questions[nth]!] : cited.questions;
        const free = inBlock.filter(
          (answer) =>
            asked.includes(answer.question) &&
            cited.engines.includes(answer.engine) &&
            (cited.naming === 'mixed' || answer.named === (cited.naming === 'all')) &&
            !answer.cites.some((other) =>
              hostOf(page.at) === own ? other === page : hostOf(other.at) === hostOf(page.at),
            ),
        );
        const next = lowest(free, (answer) => [
          count(used.question, answer.question),
          count(used.engine, answer.engine),
          // A page of the client's own is cited first where the client is named.
          hostOf(page.at) === own && !answer.named ? 1 : 0,
          answer.cites.length,
          count(used.week, answer.week),
          (answer.place * 211 + page.at.length * 97) % 576,
        ]);
        if (!next) throw new FixtureError(`${page.at}: no answer left for citation ${nth + 1} of ${block}`);
        next.cites.push(page);
        add(used.question, next.question);
        add(used.engine, next.engine);
        add(used.week, next.week);
      }
    }
  }
}

const rank = (cited: Cited): number =>
  cited.each ? 0 : cited.naming === 'all' ? 1 : cited.naming === 'none' ? 2 : 3;

/** The one whose key comes first. */
function lowest<T>(items: readonly T[], keyOf: (item: T) => readonly number[]): T | undefined {
  let best: { readonly item: T; readonly key: readonly number[] } | undefined;
  for (const item of items) {
    const key = keyOf(item);
    const at = best ? key.findIndex((value, index) => value !== best!.key[index]) : 0;
    if (!best || (at >= 0 && key[at]! < best.key[at]!)) best = { item, key };
  }
  return best?.item;
}

/**
 * Whom an answer names, in order. On a question a rival wins, the same rival stands first in every run
 * of an engine and Corvana comes third; on the others no rival is in two runs of the three.
 */
function brandsOf({ question, engine, run, week, named }: Planned): string[] {
  const at = ENGINES.indexOf(engine);
  if (!QUESTIONS[question]!.lost)
    return [...(named ? ['Corvana'] : []), RIVALS[(run + at + week) % RIVALS.length]!];
  // PipeLoop leads on ChatGPT and Gemini, one of the other two elsewhere.
  const leader = engine === 'chatgpt' || engine === 'gemini' ? 0 : 1 + ((question + at) % 2);
  const others = RIVALS.filter((_, index) => index !== leader);
  const behind = (question + run) % 4 === 0 ? [UNTRACKED] : [];
  return [RIVALS[leader]!, others[0]!, ...(named ? ['Corvana'] : []), others[1]!, ...behind];
}

/** Every check of the fixture, its answers read by the project's own extractor, as in `specChecks`. */
export function sourceChecks(brands: readonly SpecBrandRef[], extractor: ProjectExtractor): SpecCheck[] {
  const ids = new Map(brands.map((brand) => [brand.name, brand.id]));
  const answer = (
    week: string,
    { engine, run }: Pick<Planned, 'engine' | 'run'>,
    names: readonly string[],
    cites: readonly Pick<SourcePlan, 'at' | 'title'>[],
  ): SpecAnswer => {
    const said = names.map((name, place) => ({
      name,
      brandId: ids.get(name) ?? null,
      sentiment: place === 0 ? ('positive' as const) : ('neutral' as const),
      phrases: [],
    }));
    return specAnswer(
      extractor,
      {
        engine,
        run,
        markdown: answerText(
          engine,
          said.map(({ name, sentiment }) => ({ name, words: TONE_WORDS[sentiment] })),
        ),
        citations: cites.map(({ at, title }, index) => ({
          url: `https://${at}`,
          domain: hostOf(at),
          title,
          kind: 'website',
          position: index + 1,
        })),
      },
      week,
      said,
    );
  };
  const planned = plannedAnswers();
  cite(planned);
  const pricing = SOURCE_PAGES.find((page) => page.at === PRICING)!;
  return SOURCES_WEEKS.flatMap((week, index): SpecCheck[] => [
    ...QUESTIONS.map(({ text }, question): SpecCheck => ({
      week,
      prompt: text,
      branded: false,
      answers: planned
        .filter((each) => each.week === index && each.question === question)
        .map((each) => answer(week, each, brandsOf(each), each.cites)),
    })),
    // Each of these cites the pricing page: counted by mistake, they would show.
    ...BRANDED.map((text): SpecCheck => ({
      week,
      prompt: text,
      branded: true,
      answers: ENGINES.flatMap((engine) =>
        Array.from({ length: RUNS }, (_, run) =>
          answer(week, { engine, run: run + 1 }, ['Corvana', 'PipeLoop'], [pricing]),
        ),
      ),
    })),
  ]);
}
