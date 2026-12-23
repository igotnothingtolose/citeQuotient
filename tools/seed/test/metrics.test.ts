import { EMPTY_BASIS, numberValue, stateValue, type MetricRow } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { REAL_DATA_CLIENTS } from '../src/data';
import {
  DEMO_PROJECT_NAMES,
  cellCounts,
  compareWithSummary,
  describeRate,
  describeSigma,
  headlineRow,
  modelAnnotations,
  readStoredSummary,
  readSummary,
  storedAnswersWeek,
  type BrandCounts,
  type ProjectRow,
} from '../src/metrics';

// `pnpm metrics:recompute` and `pnpm noise:estimate` (step 06 section 8): what they read from the
// stored answers and how they set the stored values beside run_test.py's summary.csv.

const B01 = 'best crm software for small business in india';

const row = (overrides: Partial<MetricRow>): MetricRow => ({
  grain: 'prompt',
  week: '2026-11-30',
  check_id: 'check-1',
  checked_on: '2026-12-04',
  prompt_id: 'prompt-1',
  engine: 'gemini',
  intent: 'discovery',
  language: 'en',
  branded: false,
  brand_id: null,
  model_label: null,
  metric: 'cell',
  result: numberValue({ value: 3 }),
  noise_band: null,
  detail: null,
  ...overrides,
});

describe('summary.csv of the stored answers', () => {
  const summary = readStoredSummary();

  it('reads 30 prompts on 4 engines, with the answers present and the runs naming each brand', () => {
    expect(summary).toHaveLength(120);
    const gemini = summary.find((cell) => cell.promptId === 'B01' && cell.engine === 'gemini');
    expect(gemini).toMatchObject({ prompt: B01, runs: 3 });
    expect(gemini?.brands.get('LeadSquared')).toBe(3);
    expect(gemini?.brands.get('Salesforce')).toBe(2);
    expect(gemini?.brands.get('Bitrix24')).toBe(1);
    expect(gemini?.brands.has('Pipeline CRM')).toBe(false);
  });

  it('reads the names it left for review, brands and noise alike', () => {
    const names = (promptId: string, engine: string) =>
      summary.find((cell) => cell.promptId === promptId && cell.engine === engine)?.toReview;
    expect(names('A01', 'ai_overview')).toEqual(['Google Ads', ', and', ',']);
    expect(new Set(summary.flatMap((cell) => cell.toReview))).toContain('AiSensy');
  });

  it('were captured in the week of 30 November 2026', () => {
    expect(storedAnswersWeek()).toBe('2026-11-30');
  });

  it('refuses a surface or a count it cannot read', () => {
    const header = 'prompt_id,prompt,surface,answers_present,brands_by_frequency\n';
    expect(() => readSummary(`${header}B01,${B01},perplexity,3/3,\n`)).toThrow(
      /unknown surface "perplexity"/,
    );
    expect(() => readSummary(`${header}B01,${B01},gemini,3/3,Kylas three\n`)).toThrow(
      /cannot read "Kylas three"/,
    );
    expect(readSummary(`${header}B01,${B01},ai_overview,0/3,\n`)).toEqual([
      { promptId: 'B01', prompt: B01, engine: 'ai_overview', runs: 0, brands: new Map(), toReview: [] },
    ]);
  });
});

describe('the stored cells against summary.csv', () => {
  const summary = readSummary(
    'prompt_id,prompt,surface,answers_present,brands_by_frequency\n' +
      `B01,${B01},gemini,3/3,LeadSquared (3/3); Salesforce (2/3)\n` +
      `B01,${B01},chatgpt,3/3,LeadSquared (3/3)\n` +
      `B01,${B01},ai_overview,2/3,Kylas (1/2)\n` +
      'A01,best marketing agency in noida,gemini,3/3,ROI Hunt (3/3)\n',
  );
  const cell = (engine: BrandCounts['engine'], runs: number, brands: [string, number][]): BrandCounts => ({
    prompt: B01,
    engine,
    runs,
    brands: new Map(brands),
  });

  it('agrees where the valid runs and every brand count match, and names each brand that differs', () => {
    const compared = compareWithSummary(
      [
        cell('gemini', 3, [
          ['LeadSquared', 3],
          ['Salesforce', 1],
        ]),
        cell('chatgpt', 3, [['LeadSquared', 3]]),
      ],
      summary,
    );
    // A01 is not a prompt of this project; B01 on AI Overviews has no stored cell.
    expect(compared.map((c) => [c.promptId, c.engine, c.agrees])).toEqual([
      ['B01', 'gemini', false],
      ['B01', 'chatgpt', true],
      ['B01', 'ai_overview', false],
    ]);
    expect(compared[0]?.brands).toEqual([
      { name: 'LeadSquared', ours: 3, summary: 3 },
      { name: 'Salesforce', ours: 1, summary: 2 },
    ]);
    expect(compared[2]?.runs).toEqual({ ours: null, summary: 2 });
  });

  it('reads the latest check of each prompt and engine from the cell rows, and nothing else', () => {
    const detail = (k: number) => ({ runs: 3, brands: [{ name: 'LeadSquared', k }] });
    const rows: ProjectRow[] = [
      { row: row({ checked_on: '2026-12-01', detail: detail(1) }), prompt: B01 },
      { row: row({ checked_on: '2026-12-04', detail: detail(2) }), prompt: B01 },
      { row: row({ checked_on: '2026-12-02', detail: detail(3) }), prompt: B01 },
      { row: row({ metric: 'mention_rate', detail: null }), prompt: B01 },
      { row: row({ engine: null, detail: detail(3) }), prompt: B01 },
      { row: row({ grain: 'week', check_id: null, prompt_id: null, detail: detail(3) }), prompt: null },
    ];
    expect(cellCounts(rows)).toEqual([cell('gemini', 3, [['LeadSquared', 2]])]);
  });
});

describe('what the commands print', () => {
  it('gives a rate with its runs, coverage, range and verdict, or its state (DR-02, SP-35)', () => {
    const basis = { ...EMPTY_BASIS, runs: 30, n_valid: 28, n_requested: 30, coverage: 28 / 30 };
    expect(
      describeRate({
        ...numberValue({ value: 0.25, numerator: 7, denominator: 28, range: [0.2, 0.3] }, basis),
        verdict: 'baseline',
      }),
    ).toBe('25% (28 of 30 runs valid, coverage 93.3%, lowest–highest run 20%–30%); baseline');
    expect(describeRate(stateValue('not_enough_runs', { ...basis, n_valid: 1, coverage: 1 / 30 }))).toBe(
      'Not enough runs (1 of 30 runs valid, coverage 3.3%)',
    );
  });

  it('finds the headline row of a brand: non-branded prompts, every engine, intent and language', () => {
    const week = { grain: 'week', check_id: null, checked_on: null, prompt_id: null } as const;
    const headline = row({ ...week, engine: null, intent: null, language: null, brand_id: 'client' });
    const rows: ProjectRow[] = [
      row({ ...week, engine: null, intent: null, language: null, brand_id: 'rival' }),
      row({ ...week, engine: 'gemini', intent: null, language: null, brand_id: 'client' }),
      row({ ...week, engine: null, intent: null, language: null, brand_id: 'client', branded: true }),
      headline,
    ].map((each) => ({ row: { ...each, metric: 'mention_rate' }, prompt: null }));
    expect(headlineRow(rows, 'mention_rate', 'client')).toEqual({ ...headline, metric: 'mention_rate' });
    expect(headlineRow(rows, 'share_of_voice', 'client')).toBeNull();
  });

  it("names a week's model-label annotations in words (SP-36)", () => {
    const week = { grain: 'week', check_id: null, checked_on: null, prompt_id: null } as const;
    const rows: ProjectRow[] = [
      row({
        ...week,
        engine: 'gemini',
        metric: 'model_two_labels',
        detail: { labels: ['3.5 Flash-Lite', '4 Hydrogen'], previous: [] },
      }),
      row({
        ...week,
        engine: 'chatgpt',
        metric: 'model_label_changed',
        detail: { labels: ['gpt-6.1'], previous: ['gpt-6'] },
      }),
      row({ ...week, engine: null, metric: 'mention_rate' }),
    ].map((each) => ({ row: each, prompt: null }));
    expect(modelAnnotations(rows)).toEqual([
      'gemini answered with two model labels this week (3.5 Flash-Lite, 4 Hydrogen): its numbers are also kept per label.',
      "chatgpt's model label changed from gpt-6 to gpt-6.1.",
    ]);
  });

  it('gives σ in points for rates and in places for position', () => {
    const estimate = { engine: 'chatgpt', rho: 0.4, rho_clusters: 90, sigma_changes: 60, weeks: 4 } as const;
    expect(describeSigma({ ...estimate, metric: 'mention_rate', sigma: 0.0423 })).toBe('4.2 points');
    expect(describeSigma({ ...estimate, metric: 'average_position', sigma: 0.456 })).toBe('0.46 places');
    expect(describeSigma({ ...estimate, metric: 'citation_share', sigma: null })).toBe('not enough changes');
  });

  it('knows the three real-data demo projects by name', () => {
    expect(Object.values(DEMO_PROJECT_NAMES).sort()).toEqual(Object.keys(REAL_DATA_CLIENTS).sort());
  });
});
