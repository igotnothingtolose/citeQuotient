import {
  numberValue,
  storedMetricValue,
  type CellBrand,
  type Engine,
  type MetricRow,
  type MetricState,
  type ModelLabel,
} from '@cq/core';
import type { AgencyCard, SharedView } from '../../lib/supabase/database';
import { addWeeks } from '../../lib/tracking/filters';
import {
  BRISKLY,
  CORVANA,
  PIPELOOP,
  SALESMINT,
  WEEK,
  corvanaTiles,
  rate,
  row,
  state,
} from '../tracking/rows';

/*
 * A client's live view as `shared_view` gives it: step 08 section 5's Corvana week, the eleven weeks
 * before it, four questions and what the brands are said to be. The database's side is in packages/db.
 */

export type OpenView = SharedView & { state: 'open' };

export const AGENCY: AgencyCard = {
  name: 'Northlight',
  white_label: true,
  branding: {
    display_name: 'Northlight Digital',
    accent: '#3a49b8',
    logo: null,
    footer: null,
    cta_label: 'Book a call',
    cta_url: 'https://northlight.example/call',
  },
  contact: 'hello@northlight.example',
};
export const PATH = 'northlight-digital';

export const MODELS: readonly ModelLabel[] = [
  { engine: 'chatgpt', label: 'gpt-6' },
  { engine: 'gemini', label: 'gemini-3-pro' },
  { engine: 'ai_overview', label: null },
  { engine: 'ai_mode', label: null },
];

export const stored = (each: MetricRow): OpenView['rows'][number] =>
  storedMetricValue({ workspace_id: '', project_id: '' }, each);

const question = (id: number, text: string, language: 'en' | 'hi' | 'hinglish' = 'en') =>
  ({ id: `0a0a0a0a-0000-4000-8000-00000000000${id}`, text, language, intent: 'discovery' }) as const;
export const QUESTIONS = [
  question(1, 'best crm for small business in india'),
  question(2, 'छोटे व्यापार के लिए सबसे अच्छा सीआरएम', 'hi'),
  question(3, 'crm with whatsapp'),
  question(4, 'cheapest crm for freelancers'),
];

const brand = (id: string, name: string, k: number, average_position: number): CellBrand => ({
  key: id,
  brand_id: id,
  name,
  role: id === CORVANA ? 'client' : 'rival',
  k,
  average_position,
});

/** One question's four cells: the runs naming Corvana and PipeLoop on each engine, or why there are none. */
function cells(
  prompt: number,
  counts: Readonly<Record<Engine, readonly [corvana: number, pipeloop: number] | MetricState>>,
): MetricRow[] {
  const at = {
    grain: 'prompt' as const,
    prompt_id: QUESTIONS[prompt - 1]!.id,
    check_id: `check-${prompt}`,
    checked_on: '2026-12-03',
    intent: 'discovery',
    language: 'en',
  };
  return Object.entries(counts).flatMap(([key, count]) => {
    const engine = key as Engine;
    if (typeof count === 'string')
      return [
        row('mention_rate', state(count), { ...at, engine }),
        row('cell', state(count), { ...at, engine, brand_id: null, detail: { runs: 0, brands: [] } }),
      ];
    const [corvana, pipeloop] = count;
    const named = [
      ...(corvana > 0 ? [brand(CORVANA, 'Corvana', corvana, 2)] : []),
      ...(pipeloop > 0 ? [brand(PIPELOOP, 'PipeLoop', pipeloop, 1.3)] : []),
    ];
    return [
      row('mention_rate', rate(corvana, 3), { ...at, engine }),
      row('cell', rate(3, 3), { ...at, engine, brand_id: null, detail: { runs: 3, brands: named } }),
    ];
  });
}

const VOICE = [0.096, 0.099, 0.104, 0.107, null, 0.113, 0.119, 0.131, 0.142, 0.15] as const;

const said = (id: string, voice: number, positive: number, phrases: readonly [string, number][]) => [
  ...(id === CORVANA ? [] : [row('share_of_voice', rate(voice, 789), { brand_id: id })]),
  row('sentiment_positive', rate(positive, 100), { brand_id: id }),
  row('sentiment_neutral', rate(90 - positive, 100), { brand_id: id }),
  row('sentiment_negative', rate(10, 100), { brand_id: id }),
  row('phrases', numberValue({ value: phrases.length }), {
    brand_id: id,
    detail: { phrases: phrases.map(([text, count]) => ({ text, count })) },
  }),
];

export function rows(): MetricRow[] {
  return [
    ...corvanaTiles().map((each) => ({
      ...each,
      result: { ...each.result, model_labels: each.week === WEEK ? MODELS : [] },
    })),
    // The weeks before: the first two were not tracked, and one in the middle had no check.
    ...VOICE.flatMap((value, index) => {
      const week = addWeeks(WEEK, index - 11);
      if (index > 9 || value === null) return [];
      return [row('share_of_voice', numberValue({ value, range: [value - 0.01, value + 0.012] }), { week })];
    }),
    row('model_label_changed', numberValue({ value: 1 }), {
      week: addWeeks(WEEK, -2),
      brand_id: null,
      engine: 'gemini',
      detail: { labels: ['gemini-3-pro'], previous: ['gemini-2.5-pro'] },
    }),
    row('branded_remarked', numberValue({ value: 1 }), {
      week: addWeeks(WEEK, -1),
      brand_id: null,
      detail: { left: ['0b0b0b0b-0000-4000-8000-000000000001'], joined: [] },
    }),
    ...said(CORVANA, 112, 71, [
      ['easy to set up', 14],
      ['WhatsApp built in', 9],
    ]),
    ...said(PIPELOOP, 222, 64, [['powerful pipelines', 21]]),
    row('share_of_voice', rate(163, 789), { brand_id: BRISKLY }),
    ...(['positive', 'neutral', 'negative'] as const).map((kind) =>
      row(`sentiment_${kind}`, state('not_enough_mentions'), { brand_id: BRISKLY }),
    ),
    // Named nowhere this week.
    row('share_of_voice', rate(0, 789), { brand_id: SALESMINT }),
    ...cells(1, { chatgpt: [2, 3], gemini: [0, 3], ai_overview: 'no_ai_overview', ai_mode: [1, 1] }),
    ...cells(2, { chatgpt: [3, 0], gemini: [2, 1], ai_overview: [3, 0], ai_mode: [0, 0] }),
    ...cells(3, { chatgpt: [3, 0], gemini: [1, 2], ai_overview: 'no_ai_overview', ai_mode: 'not_checked' }),
  ];
}

export const openView = (over: Partial<OpenView> = {}): OpenView => ({
  state: 'open',
  path: PATH,
  agency: AGENCY,
  sections: ['tiles', 'trend', 'prompts', 'perception', 'matrix', 'fixes'],
  name: 'Corvana CRM',
  market: 'IN',
  client: { id: CORVANA, name: 'Corvana' },
  week: WEEK,
  checked_on: '2026-12-03',
  questions: QUESTIONS,
  brands: [
    { id: CORVANA, name: 'Corvana', role: 'client' },
    { id: BRISKLY, name: 'Briskly', role: 'rival' },
    { id: PIPELOOP, name: 'PipeLoop', role: 'rival' },
    { id: SALESMINT, name: 'Salesmint', role: 'rival' },
  ],
  fixes: [
    { title: 'Add FAQ schema to corvana.com/pricing', status: 'in_progress' },
    { title: 'Publish a Corvana vs PipeLoop comparison page', status: 'todo' },
    { title: 'Get listed on bestcrmguide.in', status: 'won' },
  ],
  rows: rows().map(stored),
  ...over,
});
