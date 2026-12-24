import type { Compared, MetricLine, MonthlyReport, WeeklyReport } from './report';
import { clientReportBranding, type ClientReportBranding, type ReportSender } from './branding';

/*
 * F6's own example (step 13 section 5; the demo report's monthly pages): the November 2026 report for
 * Corvana CRM that Northlight Digital sends on 1 December, and the summary of its last week. The pages'
 * tests and the PDF's print test draw them. `pnpm seed:spec` has the worker make the same report from
 * answers, and the seed's tests hold the two equal: values here have three decimals.
 */

const better = { text: 'Real change', tone: 'better' } as const;
const swing = { text: 'Within normal swing', tone: 'swing' } as const;
const figure = (text: string, value: number | null, range: string | null = null) => ({ text, value, range });

const share = (
  now: number,
  before: number,
  real: boolean,
  range: string | null = null,
  beforeRange: string | null = null,
): Compared => {
  const difference = Math.round((now - before) * 10) / 10;
  return {
    now: figure(`${now.toFixed(1)}%`, now / 100, range),
    before: figure(`${before.toFixed(1)}%`, before / 100, beforeRange),
    change: `${difference < 0 ? '−' : '+'}${Math.abs(difference).toFixed(1)} points`,
    verdict: real ? 'real_change' : 'within_normal_swing',
    pill: real ? better : swing,
  };
};

const METRICS: readonly MetricLine[] = [
  {
    metric: 'share_of_voice',
    label: 'Share of voice',
    ...share(14, 11, true, '13.2% to 14.8%', '10.5% to 11.5%'),
    basis: '2,921 brand mentions',
  },
  {
    metric: 'mention_rate',
    label: 'Mention rate',
    ...share(34.8, 28, true, '33.2% to 37.0%', '26.1% to 30.6%'),
    basis: '1,176 valid answers of 1,200',
  },
  {
    metric: 'average_position',
    label: 'Average position',
    now: figure('3.2', 3.2, '3.0 to 3.5'),
    before: figure('3.4', 3.4, '3.3 to 3.5'),
    change: '0.2 places higher',
    verdict: 'within_normal_swing',
    pill: swing,
    basis: '409 answers naming Corvana',
  },
  {
    metric: 'citation_rate',
    label: 'Citation rate',
    ...share(13.4, 12.5, false, '11.3% to 14.8%', '10.1% to 16.2%'),
    basis: '940 answers that show sources',
  },
];

/** The band drawn is the interval over the questions; the range told is the lowest and highest run. */
const WEEKS: readonly (readonly [
  on: string,
  value: number,
  band: readonly [number, number],
  runs: string,
])[] = [
  ['2026-09-17', 9.6, [7.9, 11.1], '7.3% to 10.8%'],
  ['2026-09-24', 9.9, [8.2, 11.2], '8.6% to 10.6%'],
  ['2026-10-01', 10.4, [8.7, 11.8], '8.2% to 12.1%'],
  ['2026-10-08', 10.7, [9.1, 12.0], '10.1% to 11.7%'],
  ['2026-10-15', 10.9, [9.3, 12.4], '9.8% to 12.1%'],
  ['2026-10-22', 11.3, [9.8, 12.5], '10.7% to 11.7%'],
  ['2026-10-29', 11.9, [10.3, 13.3], '11.1% to 12.7%'],
  ['2026-11-05', 13.1, [11.8, 14.5], '11.6% to 14.8%'],
  ['2026-11-12', 14.2, [12.8, 15.6], '13.6% to 14.5%'],
  ['2026-11-19', 15.0, [13.4, 16.6], '14.1% to 16.1%'],
  ['2026-11-26', 13.6, [12.1, 14.9], '12.2% to 15.1%'],
];

const link = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

export const SAMPLE_MONTHLY: MonthlyReport = {
  version: 1,
  kind: 'monthly',
  from: '2026-11-01',
  to: '2026-12-01',
  soFar: false,
  baseline: false,
  madeAt: '2026-12-01T01:30:00.000Z',
  title: 'November 2026 report',
  client: 'Corvana CRM',
  short: 'Corvana',
  market: 'IN',
  eyebrow: 'Monthly report · November 2026',
  headline: 'Share of voice rose from 11% to 14% in November',
  subline: 'Corvana CRM · 28 tracked questions · 4 engines · India, English',
  asked: '25 questions that don’t name Corvana, on 4 engines, 3 runs each',
  summary: {
    by: 'model',
    sentences: [
      'Corvana’s share of voice rose from 11.0% in October to 14.0% in November, a real change.',
      'ChatGPT drove most of the gain, up from 8.5% to 14.8%.',
      'On the 6 questions targeted by “Get listed on ‘Top 10 CRM tools for Indian SMEs’”, Corvana was named in 17.0% of runs, up from 5.9%.',
      'Gemini stayed within normal swing at 9.3%.',
      'Corvana won 5 question-engine pairs and lost 2.',
    ],
    instead: null,
  },
  periods: { now: 'November', before: 'October' },
  metrics: METRICS,
  basis:
    'Based on 1,176 of 1,200 answers in November and 1,471 of 1,500 answers in October, from 3 runs per question on each engine every week.',
  trend: {
    weeks: WEEKS.map(([on, value, [low, high], range]) => ({
      on,
      value: value / 100,
      low: low / 100,
      high: high / 100,
      text: `${value.toFixed(1)}%`,
      range,
    })),
    from: '2026-11-01',
    to: '2026-11-26',
    period: 'November',
    band: 'Line: the week’s value over 3 runs. Band: the 95% interval over the questions.',
    label:
      'Weekly share of voice for Corvana from 17 Sep 2026 to 26 Nov 2026: 9.6% at the start, 13.6% at the end and 15.0% at its highest, on 19 Nov.',
  },
  events: [
    {
      letter: 'A',
      on: '2026-10-14',
      day: '14 Oct',
      text: 'Action done: Get listed on “Top 10 CRM tools for Indian SMEs”. It targets 6 tracked questions.',
    },
    {
      letter: 'B',
      on: '2026-11-03',
      day: '3 Nov',
      text: 'Action done: Remove the old ₹499 price from the About page.',
    },
    {
      letter: 'C',
      on: '2026-11-10',
      day: '10 Nov',
      text: 'Action done: Add FAQ schema to the pricing page. It targets 3 tracked questions.',
    },
    {
      letter: 'D',
      on: '2026-11-16',
      day: '16 Nov',
      text: 'Action done: Let OAI-SearchBot in through robots.txt. It targets 4 tracked questions.',
    },
    {
      letter: 'E',
      on: '2026-11-19',
      day: '19 Nov',
      text: 'Gemini’s model label changed from 3.5 Flash-Lite to 4 Hydrogen.',
    },
    {
      letter: 'F',
      on: '2026-11-19',
      day: '19 Nov',
      text: 'The last day ChatGPT gave a wrong price, “₹499 a month”.',
    },
  ],
  engines: [
    { engine: 'chatgpt', ...share(14.8, 8.5, true, '12.9% to 16.6%', '7.1% to 9.4%') },
    { engine: 'gemini', ...share(9.3, 9.1, false, '6.4% to 10.6%', '8.7% to 9.8%') },
    { engine: 'ai_overview', ...share(14.6, 12.4, false, '14.0% to 15.3%', '11.7% to 13.3%') },
    { engine: 'ai_mode', ...share(16.9, 13.8, false, '15.8% to 17.4%', '12.6% to 14.3%') },
  ],
  engineNote: 'A real change on ChatGPT. The others stayed within normal swing.',
  moves: {
    compared: 98,
    won: 5,
    lost: 2,
    unsettled: 25,
    wins: [
      {
        text: 'best CRM for small business in India',
        language: 'en',
        engines: [
          { engine: 'chatgpt', answer: link(1) },
          { engine: 'ai_overview', answer: link(2) },
        ],
      },
      {
        text: 'top CRM tools for sales teams in India',
        language: 'en',
        engines: [{ engine: 'chatgpt', answer: link(3) }],
      },
      {
        text: 'best CRM software for startups in India',
        language: 'en',
        engines: [{ engine: 'ai_mode', answer: link(4) }],
      },
      {
        text: 'CRM under ₹1,000 a month',
        language: 'en',
        engines: [{ engine: 'ai_overview', answer: link(5) }],
      },
    ],
    losses: [
      {
        text: 'best free CRM for small business',
        language: 'en',
        engines: [{ engine: 'gemini', answer: link(6) }],
      },
      {
        text: 'CRM for real estate agents in India',
        language: 'en',
        engines: [{ engine: 'ai_overview', answer: link(7) }],
      },
    ],
  },
  brands: [
    {
      name: 'PipeLoop',
      client: false,
      share: figure('28.1%', 0.281, '27.8% to 28.4%'),
      positive: figure('64%', 0.639, '61.7% to 65.8%'),
      phrases: [
        { text: 'simple pipeline', count: 162 },
        { text: 'WhatsApp integration', count: 147 },
      ],
    },
    {
      name: 'Briskly',
      client: false,
      share: figure('20.6%', 0.206, '20.3% to 21.0%'),
      positive: figure('58%', 0.58, '54.8% to 60.5%'),
      phrases: [
        { text: 'generous free plan', count: 205 },
        { text: 'easy to set up', count: 90 },
      ],
    },
    {
      name: 'Salesmint',
      client: false,
      share: figure('16.4%', 0.164, '14.3% to 17.6%'),
      positive: figure('47%', 0.47, '39.9% to 54.7%'),
      phrases: [
        { text: 'GST-ready invoicing', count: 151 },
        { text: 'built for Indian SMEs', count: 74 },
      ],
    },
    {
      name: 'Corvana',
      client: true,
      share: figure('14.0%', 0.14, '13.2% to 14.8%'),
      positive: figure('41%', 0.411, '34.1% to 45.0%'),
      phrases: [
        { text: 'affordable', count: 83 },
        { text: 'basic reporting', count: 35 },
      ],
    },
  ],
  brandNote:
    'Positive is the share of a brand’s mentions that speak well of it. The number after a phrase counts the answers that use it.',
  branded: {
    questions: [
      { text: 'Corvana vs PipeLoop', language: 'en' },
      { text: 'How much does Corvana CRM cost?', language: 'en' },
      { text: 'Is Corvana CRM good for small teams?', language: 'en' },
    ],
    named: figure('136 of 140', 136 / 140, '95.7% to 97.9%'),
    namedShare: '97%',
    positive: figure('71%', 0.713, '66.0% to 75.0%'),
    phrases: [
      { text: 'WhatsApp integration', count: 55 },
      { text: 'good value', count: 36 },
    ],
    wrong: [
      {
        field: 'Price',
        claim: '₹499 a month',
        engine: 'chatgpt',
        gone: true,
        note: 'not seen on ChatGPT since 19 Nov',
        answer: link(8),
      },
    ],
  },
  cited: {
    share: share(3.5, 3.3, false, '3.0% to 3.8%', '2.6% to 4.3%'),
    pages: [
      {
        url: 'https://corvana.com/features/whatsapp',
        label: 'corvana.com/features/whatsapp',
        answers: 64,
        engines: 4,
        change: 22,
        verdict: 'real_change',
      },
      {
        url: 'https://corvana.com/pricing',
        label: 'corvana.com/pricing',
        answers: 41,
        engines: 3,
        change: 9,
        verdict: 'within_normal_swing',
      },
      {
        url: 'https://corvana.com/blog/crm-for-real-estate',
        label: 'corvana.com/blog/crm-for-real-estate',
        answers: 6,
        engines: 1,
        change: -3,
        verdict: 'within_normal_swing',
      },
    ],
    more: 0,
  },
  actions: {
    done: 3,
    won: 1,
    lines: [
      {
        title: 'Remove the old ₹499 price from the About page',
        owner: 'Client',
        done: '3 Nov',
        status: 'done',
        note: null,
      },
      {
        title: 'Add FAQ schema to the pricing page',
        owner: 'Agency developer',
        done: '10 Nov',
        status: 'measuring',
        note: 'Until 20 Dec',
      },
      {
        title: 'Let OAI-SearchBot in through robots.txt',
        owner: 'Client developer',
        done: '16 Nov',
        status: 'measuring',
        note: 'Until 27 Dec',
      },
      {
        title: 'Get listed on “Top 10 CRM tools for Indian SMEs”',
        owner: 'Agency content lead',
        done: '14 Oct',
        status: 'won',
        note: 'Confirmed 13 Nov',
      },
    ],
    more: 0,
    next: [
      'Get listed on “PipeLoop alternatives” (in progress, due 20 Dec)',
      'Publish a Corvana vs PipeLoop comparison page (to do, due 10 Jan 2027)',
    ],
  },
  beforeAfter: [
    {
      title: 'Get listed on “Top 10 CRM tools for Indian SMEs”',
      done: '14 Oct',
      questions: 6,
      before: '17 of 288 runs (5.9%)',
      after: '49 of 288 runs (17.0%)',
      verdict: 'real_change',
      pill: better,
      shares: { before: '5.9%', after: '17.0%' },
    },
    {
      title: 'Add FAQ schema to the pricing page',
      done: '10 Nov',
      questions: 3,
      before: '22 of 144 runs (15.3%)',
      after: 'Measuring until 20 Dec',
      verdict: 'too_early_to_tell',
      pill: { text: 'Too early to tell', tone: 'none' },
      shares: null,
    },
    {
      title: 'Let OAI-SearchBot in through robots.txt',
      done: '16 Nov',
      questions: 4,
      before: '86 of 192 runs (44.8%)',
      after: 'Measuring until 27 Dec',
      verdict: 'too_early_to_tell',
      pill: { text: 'Too early to tell', tone: 'none' },
      shares: null,
    },
  ],
  method: [
    '25 questions that don’t name Corvana × 4 engines × 3 runs, checked every Thursday: 5, 12, 19 and 26 November 2026. 1,176 of 1,200 answers returned: ChatGPT 300, Gemini 284, AI Overviews 294 and AI Mode 298. Asked from India, desktop, in English. 3 questions that name Corvana are tracked too and reported on page 3, outside the headline numbers. Models as the engines name them: ChatGPT gpt-6; Gemini 3.5 Flash-Lite and 4 Hydrogen. AI Overviews and AI Mode do not say which model answers.',
    'Ranges show the lowest and highest of the 3 runs. The band on the chart is a 95% bootstrap interval, from drawing the questions again at random 1,000 times. A change is called real only when a statistical test of November against October, adjusted for repeat runs (design effect 2.2), clears 95% confidence; anything less is within normal swing. Before and after shows what moved on an action’s target questions; it does not prove the action alone caused it.',
  ],
  evidence: [1, 2, 3, 4, 5, 6, 7, 8].map(link),
};

/** The summary of the last week of November, from the same weeks. */
export const SAMPLE_WEEKLY: WeeklyReport = {
  version: 1,
  kind: 'weekly',
  from: '2026-11-23',
  to: '2026-11-30',
  soFar: false,
  baseline: false,
  madeAt: '2026-11-30T01:30:00.000Z',
  title: 'Weekly summary · week of 23 Nov',
  client: 'Corvana CRM',
  short: 'Corvana',
  market: 'IN',
  eyebrow: 'Weekly summary · 23 to 29 Nov 2026',
  headline: 'No real changes this week; every metric is within normal swing',
  subline:
    'Corvana CRM · 25 questions that don’t name Corvana · 4 engines × 3 runs · checked Thursday, 26 November 2026',
  asked: '25 questions that don’t name Corvana, on 4 engines, 3 runs each',
  summary: {
    by: 'template',
    sentences: [
      'Corvana’s share of voice was 13.6% this week against 15.0% last week, within normal swing.',
      'Its mention rate was 33.8% this week against 37.5% last week, within normal swing.',
      'Corvana won 1 question-engine pair and lost 1.',
    ],
    instead: 'no_model',
  },
  periods: { now: 'This week', before: 'Last week' },
  metrics: [
    {
      metric: 'mention_rate',
      label: 'Mention rate',
      ...share(33.8, 37.5, false, '29.9% to 39.4%', '31.3% to 46.9%'),
      basis: '293 valid answers of 300',
    },
    {
      metric: 'share_of_voice',
      label: 'Share of voice',
      ...share(13.6, 15, false, '12.2% to 15.1%', '14.1% to 16.1%'),
      basis: '728 brand mentions',
    },
    {
      metric: 'average_position',
      label: 'Average position',
      now: figure('3.2', 3.192, '3.1 to 3.5'),
      before: figure('3.2', 3.209, '3.0 to 3.4'),
      change: 'no change',
      verdict: 'within_normal_swing',
      pill: swing,
      basis: '99 answers naming Corvana',
    },
    {
      metric: 'citation_rate',
      label: 'Citation rate',
      ...share(13.6, 13.2, false, '13.0% to 14.1%', '11.8% to 13.9%'),
      basis: '235 answers that show sources',
    },
  ],
  trend: { ...SAMPLE_MONTHLY.trend, from: '2026-11-23', to: '2026-11-26', period: 'This week' },
  events: [
    {
      letter: 'A',
      on: '2026-11-16',
      day: '16 Nov',
      text: 'Action done: Let OAI-SearchBot in through robots.txt. It targets 4 tracked questions.',
    },
    {
      letter: 'B',
      on: '2026-11-19',
      day: '19 Nov',
      text: 'Gemini’s model label changed from 3.5 Flash-Lite to 4 Hydrogen.',
    },
  ],
  evidence: [],
  counts: { won: 1, lost: 1, done: 0 },
  liveView: '/live/northlight-digital/sample',
};

/** What Northlight has set, as the prototype's Branding page shows it. */
export const SAMPLE_SENDER: ReportSender = {
  display_name: 'Northlight Digital',
  accent: '#3a49b8',
  logo: null,
  footer: 'Northlight Digital · Pune · northlight.example',
  cta_label: 'Book a call',
  cta_url: 'https://northlight.example/call',
  sender_name: 'Northlight Digital',
  reply_to: 'hello@northlight.example',
};

export const SAMPLE_BRANDING: ClientReportBranding = clientReportBranding({
  whiteLabel: true,
  workspaceName: 'Northlight Digital',
  branding: SAMPLE_SENDER,
  ownerEmail: null,
  product: { name: 'Example Product', url: 'https://product.example' },
});
