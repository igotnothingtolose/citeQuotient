import { numberValue, type Engine } from '@cq/core';
import { describe, expect, it } from 'vitest';
import {
  HEADLINE,
  brandLines,
  brandedPanel,
  engineSplits,
  promptRow,
  supportingMeasures,
  tileViews,
  trendMarkers,
  trendPoints,
} from '../../lib/tracking/overview';
import {
  BRISKLY,
  CORVANA,
  LAST_WEEK,
  PIPELOOP,
  SALESMINT,
  WEEK,
  corvanaTiles,
  rate,
  row,
  state,
} from './rows';

const CLIENT = { id: CORVANA, name: 'Corvana' };

describe('the overview’s tiles (step 08 section 5, F2-11, F2-12, DR-02)', () => {
  it('shows each value with its runs’ range, its basis, last week and the change in words', () => {
    const tiles = tileViews(corvanaTiles(), HEADLINE, WEEK, LAST_WEEK, CLIENT);
    expect(
      tiles.map((tile) => [
        tile.label,
        tile.value,
        tile.range,
        tile.basis,
        tile.lastWeek,
        tile.change,
        tile.pill?.text,
      ]),
    ).toEqual([
      [
        'Mention rate',
        '38.1%',
        '35.7% to 39.8%',
        '294 valid answers of 300',
        '30.8%',
        '+7.3 points',
        'Within normal swing',
      ],
      [
        'Share of voice',
        '14.2%',
        '13.1% to 15.0%',
        '789 brand mentions',
        '13.6%',
        '+0.6 points',
        'Within normal swing',
      ],
      [
        'Average position',
        '3.1',
        '2.9 to 3.4',
        '112 answers naming Corvana',
        '3.4',
        '0.3 places higher',
        'Within normal swing',
      ],
      [
        'Citation rate',
        '25.6%',
        '23.0% to 27.6%',
        '262 answers that show sources',
        '12.9%',
        '+12.7 points',
        'Real change',
      ],
    ]);
    expect(tiles[3]?.pill?.tone).toBe('better');
  });

  it('says “not checked”, “not enough runs” or “no comparison” rather than a zero (SP-35)', () => {
    const rows = [
      row('mention_rate', state('not_enough_runs', { runs: 1, n_valid: 4, n_requested: 12 })),
      row('share_of_voice', rate(3, 20, { runs: 3 })),
    ];
    const [mention, voice, position] = tileViews(rows, HEADLINE, WEEK, LAST_WEEK, CLIENT);
    expect(mention).toMatchObject({ value: 'Not enough runs', hasValue: false, basis: null, change: null });
    expect(voice).toMatchObject({ value: '15.0%', lastWeek: null, change: null });
    expect(voice?.pill?.text).toBe('No comparison');
    expect(position).toMatchObject({ value: 'Not checked', hasValue: false, range: null, pill: null });
  });

  it('shows a change without a verdict for a partial week (F2-08)', () => {
    const rows = [
      row('mention_rate', rate(30, 100, { runs: 2 })),
      row('mention_rate', rate(25, 100), { week: LAST_WEEK }),
    ];
    const [mention] = tileViews(rows, HEADLINE, WEEK, LAST_WEEK, CLIENT);
    expect(mention).toMatchObject({ change: '+5.0 points', verdict: null, pill: null });
  });

  it('reads a single prompt’s latest check of the week, not its roll-up', () => {
    const prompt = '0d0d0d0d-0000-4000-8000-000000000001';
    const at = (day: string, check: string, named: number) =>
      row('mention_rate', rate(named, 3, { runs: 3 }), {
        grain: 'prompt',
        prompt_id: prompt,
        checked_on: day,
        check_id: check,
      });
    const rows = [at('2026-12-01', 'c2', 2), at('2026-11-30', 'c1', 1), at('2026-12-01', 'c1', 0)];
    expect(
      promptRow(rows, { week: WEEK, prompt, metric: 'mention_rate', engine: null, brand: CORVANA })?.check_id,
    ).toBe('c2');
    const [tile] = tileViews(rows, { ...HEADLINE, prompt }, WEEK, LAST_WEEK, CLIENT);
    expect(tile?.value).toBe('66.7%');
  });
});

describe('the weekly trend (F2-12, F2-19)', () => {
  it('draws the band from the bootstrap interval when there is one, else the runs, and breaks at a missing week', () => {
    const rows = [
      row('mention_rate', { ...rate(112, 294), bootstrap: [0.33, 0.43], range: [0.357, 0.398] }),
      row('mention_rate', rate(91, 295, { range: [0.29, 0.33] }), { week: LAST_WEEK }),
    ];
    const points = trendPoints(rows, HEADLINE, ['2026-11-16', LAST_WEEK, WEEK], 'mention_rate', CORVANA);
    expect(points.map((point) => [point.week, point.value === null ? null : point.text, point.band])).toEqual(
      [
        ['2026-11-16', null, null],
        [LAST_WEEK, '30.8%', 'runs'],
        [WEEK, '38.1%', 'bootstrap'],
      ],
    );
    expect(points[2]).toMatchObject({ low: 0.33, high: 0.43, range: '35.7% to 39.8%' });
    expect(points[0]?.text).toBe('Not checked');
  });

  it('letters model label changes and re-marked prompts in time order (F2-20, SP-36)', () => {
    const prompt = '0d0d0d0d-0000-4000-8000-000000000002';
    const markers = trendMarkers(
      [
        row('branded_remarked', numberValue({ value: 1 }), {
          brand_id: null,
          detail: { left: [prompt], joined: [] },
        }),
        row('model_label_changed', numberValue({ value: 1 }), {
          week: LAST_WEEK,
          brand_id: null,
          engine: 'gemini',
          detail: { labels: ['gemini-3-pro'], previous: ['gemini-2.5-pro'] },
        }),
        row('model_two_labels', numberValue({ value: 1 }), {
          week: '2026-01-05',
          brand_id: null,
          engine: 'chatgpt',
          detail: { labels: ['gpt-5', 'gpt-5.1'] },
        }),
      ],
      [LAST_WEEK, WEEK],
      (id) => (id === prompt ? 'Is Corvana good for small teams?' : undefined),
    );
    expect(markers).toEqual([
      {
        letter: 'A',
        week: LAST_WEEK,
        text: 'Gemini’s model label changed from gemini-2.5-pro to gemini-3-pro.',
      },
      {
        letter: 'B',
        week: WEEK,
        text: '“Is Corvana good for small teams?” now names the client and left the headline. The headline numbers restart here.',
      },
    ]);
  });

  it('counts the re-marked prompts it has no text for, and calls the client by its name', () => {
    const texts = (left: string[], joined: string[] = []) =>
      trendMarkers(
        [row('branded_remarked', numberValue({ value: 1 }), { brand_id: null, detail: { left, joined } })],
        [WEEK],
        (id) => (id === 'known' ? 'crm with whatsapp' : undefined),
        null,
        'Corvana',
      ).map((marker) => marker.text);
    const restart = 'The headline numbers restart here.';
    expect(texts(['a'])).toEqual([`1 question now names Corvana and left the headline. ${restart}`]);
    expect(texts(['known', 'a', 'b'], ['c', 'd'])).toEqual([
      `“crm with whatsapp” and 2 other questions now name Corvana and left the headline; 2 questions no longer name Corvana and joined it. ${restart}`,
    ]);
  });

  it('marks a week when every tracked brand moved at once, on its engine’s chart and on all engines’ (F2-20)', () => {
    const brands = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ brand_id: `b${index}`, previous: 0.4, value: 0.1 }));
    const annotations = [
      row('brands_moved', numberValue({ value: 3 }), {
        brand_id: null,
        engine: 'gemini',
        detail: { direction: 'down', brands: brands(3) },
      }),
      row('brands_moved', numberValue({ value: 3 }), {
        week: LAST_WEEK,
        brand_id: null,
        engine: null,
        detail: { direction: 'up', brands: brands(3) },
      }),
      row('model_label_changed', numberValue({ value: 1 }), {
        brand_id: null,
        engine: 'chatgpt',
        detail: { labels: ['gpt-6'], previous: ['gpt-5.1'] },
      }),
    ];
    const texts = (engine: Engine | null) =>
      trendMarkers(annotations, [LAST_WEEK, WEEK], () => undefined, engine).map((marker) => marker.text);
    expect(texts(null)).toEqual([
      'Every tracked brand’s mention rate rose at once across all engines (3 brands): most likely the engine changed, not the brands.',
      'ChatGPT’s model label changed from gpt-5.1 to gpt-6.',
      'Every tracked brand’s mention rate fell at once on Gemini (3 brands): most likely the engine changed, not the brands.',
    ]);
    expect(texts('gemini')).toEqual([
      'Every tracked brand’s mention rate fell at once on Gemini (3 brands): most likely the engine changed, not the brands.',
    ]);
    expect(texts('ai_mode')).toEqual([]);
  });
});

describe('the client by engine (F2-12, SP-36)', () => {
  it('shows each engine’s share of voice, mention rate, model label and coverage', () => {
    const gemini = { engine: 'gemini' as const };
    const labels = [{ engine: 'gemini' as const, label: 'gemini-3-pro' }];
    const rows = [
      row('share_of_voice', rate(30, 200), gemini),
      row('mention_rate', rate(28, 72, { n_valid: 72, model_labels: labels }), gemini),
      row('coverage', rate(72, 75), { ...gemini, brand_id: null }),
    ];
    const split = engineSplits(rows, HEADLINE, WEEK, CORVANA).find((entry) => entry.engine === 'gemini');
    expect(split).toMatchObject({
      label: 'Gemini',
      shareOfVoice: '15.0%',
      mentionRate: '38.9%',
      valid: 72,
      models: 'gemini-3-pro',
      coverage: '96%',
      byLabel: [],
    });
    const chatgpt = engineSplits(rows, HEADLINE, WEEK, CORVANA).find((entry) => entry.engine === 'chatgpt');
    expect(chatgpt).toMatchObject({
      shareOfVoice: 'Not checked',
      models: 'No model label disclosed',
      coverage: null,
    });
  });

  it('splits a week with two model labels into each label’s own numbers', () => {
    const rows = ['gpt-5', 'gpt-5.1'].map((label, index) =>
      row('mention_rate', rate(10 + index, 36, { n_valid: 36 }), { engine: 'chatgpt', model_label: label }),
    );
    const split = engineSplits(rows, HEADLINE, WEEK, CORVANA).find((entry) => entry.engine === 'chatgpt');
    expect(split?.byLabel).toEqual([
      { label: 'gpt-5', mentionRate: '27.8%', valid: 36 },
      { label: 'gpt-5.1', mentionRate: '30.6%', valid: 36 },
    ]);
  });
});

describe('how AI describes each brand (F2-13, step 08 section 5)', () => {
  const brands = [
    { id: CORVANA, name: 'Corvana', role: 'client' as const },
    { id: PIPELOOP, name: 'PipeLoop', role: 'rival' as const },
    { id: BRISKLY, name: 'Briskly', role: 'rival' as const },
    { id: SALESMINT, name: 'Salesmint', role: 'rival' as const },
  ];
  const sentiment = (brand: string, positive: number, neutral: number, negative: number) => {
    const total = positive + neutral + negative;
    return [
      row('sentiment_positive', rate(positive, total), { brand_id: brand }),
      row('sentiment_neutral', rate(neutral, total), { brand_id: brand }),
      row('sentiment_negative', rate(negative, total), { brand_id: brand }),
    ];
  };
  const rows = [
    row('share_of_voice', rate(220, 789), { brand_id: PIPELOOP }),
    row('share_of_voice', rate(162, 789), { brand_id: BRISKLY }),
    row('share_of_voice', rate(112, 789), { brand_id: CORVANA }),
    row('share_of_voice', rate(0, 789), { brand_id: SALESMINT }),
    ...sentiment(PIPELOOP, 141, 70, 9),
    ...sentiment(CORVANA, 46, 59, 7),
    row('sentiment_positive', state('not_enough_mentions'), { brand_id: BRISKLY }),
    row('phrases', numberValue({ value: 2 }), {
      brand_id: PIPELOOP,
      detail: {
        phrases: [
          { text: 'simple pipeline', count: 41 },
          { text: 'WhatsApp integration', count: 37 },
        ],
      },
    }),
  ];

  it('lists the brands named, most mentioned first, with whole-percent shares of their mentions', () => {
    const lines = brandLines(rows, null, WEEK, brands);
    expect(lines.map((line) => [line.name, line.shareOfVoice, line.sentiment, line.sentimentNote])).toEqual([
      ['PipeLoop', '27.9%', { positive: '64%', neutral: '32%', negative: '4%' }, null],
      ['Briskly', '20.5%', null, 'Not enough mentions'],
      ['Corvana', '14.2%', { positive: '41%', neutral: '53%', negative: '6%' }, null],
    ]);
    expect(lines[0]?.phrases).toEqual([
      { text: 'simple pipeline', count: 41 },
      { text: 'WhatsApp integration', count: 37 },
    ]);
    expect(lines.find((line) => line.client)?.name).toBe('Corvana');
  });

  it('notes an engine whose labels are held while the sentiment check fails (SENTIMENT_GATE)', () => {
    const held = [
      row('share_of_voice', rate(20, 100), { brand_id: PIPELOOP, engine: 'gemini' }),
      row('sentiment_positive', state('not_checked'), {
        brand_id: PIPELOOP,
        engine: 'gemini',
        detail: { labels_held: ['gemini'] },
      }),
    ];
    expect(brandLines(held, 'gemini', WEEK, brands)[0]?.sentimentNote).toBe(
      'Labels held: Gemini failed the sentiment check',
    );
  });
});

describe('the branded prompts’ panel and the supporting measures (F2-14, step 08 section 5)', () => {
  it('shows the branded panel’s own numbers, apart from the headline', () => {
    const rows = [
      row('mention_rate', rate(34, 35, { n_valid: 35, n_requested: 36 }), { branded: true }),
      row('sentiment_positive', rate(24, 34), { branded: true }),
      row('prompt_count', numberValue({ value: 3 }), { branded: true, brand_id: null }),
      row('phrases', numberValue({ value: 2 }), {
        branded: true,
        detail: {
          phrases: [
            { text: 'WhatsApp integration', count: 14 },
            { text: 'good value', count: 9 },
          ],
        },
      }),
    ];
    expect(brandedPanel(rows, null, WEEK, CORVANA)).toEqual({
      prompts: 3,
      valid: 35,
      namedIn: '97.1%',
      named: 34,
      positive: '71%',
      positiveCount: 24,
      mentions: 34,
      phrases: [
        { text: 'WhatsApp integration', count: 14 },
        { text: 'good value', count: 9 },
      ],
    });
    expect(brandedPanel(corvanaTiles(), null, WEEK, CORVANA)).toBeNull();
  });

  it('shows citation share with its basis, and the source mix', () => {
    const rows = [
      row('citation_share', rate(124, 1310)),
      row('cited_not_named', rate(9, 262)),
      row('source_own', rate(124, 1310), { brand_id: null }),
      row('source_third_party', rate(786, 1310), { brand_id: null }),
    ];
    const measures = supportingMeasures(rows, null, null, null, WEEK, CLIENT);
    expect(measures).toMatchObject({
      citationShare: '9.5%',
      citationShareBasis: '124 of 1,310 citations go to Corvana’s pages',
      citedNotNamed: '3.4%',
      citedNotNamedBasis: '9 of 262 answers cite Corvana’s site without naming it',
      sourceTotal: 1310,
    });
    expect(measures.sources.map((source) => [source.label, source.text])).toEqual([
      ['Own site', '9%'],
      ['Third party', '60%'],
    ]);
  });
});
