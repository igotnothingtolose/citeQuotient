import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NOISE,
  ENGINES,
  findMetric,
  latestCheck,
  materialiseWeek,
  phraseCounts,
  promptRowChecks,
  rollupChecks,
  type CheckInput,
  type Engine,
  type MetricAnswer,
  type MetricRow,
  type ProjectWeekInput,
  type PromptInfo,
} from '../../src';
import { BRISKLY, CLIENT, PIPELOOP, answer, named, times } from './build';

/*
 * What step 08's screens read from a week's rows (sections 4.4 to 4.6): daily prompts over their
 * last 3 days (S06-06), an engine with an intent or a language for the filters, each brand's
 * phrases and sentiment, the sentiment gate, and the number of prompts behind a panel.
 */

const WEEK = '2026-11-30';

function prompt(id: string, over: Partial<PromptInfo> = {}): PromptInfo {
  return { id, intent: 'discovery', language: 'en', branded: false, ...over };
}

/** One check: every engine, `runs` runs, the client named in the runs `named` picks. */
function check(
  promptId: string,
  day: string,
  {
    runs = 3,
    clientIn = () => true,
  }: { runs?: number; clientIn?: (engine: Engine, run: number) => boolean } = {},
): CheckInput {
  return {
    id: `${promptId}@${day}`,
    prompt_id: promptId,
    checked_on: day,
    status: 'complete',
    answers: ENGINES.flatMap((engine) =>
      times(runs, (r) =>
        answer({
          prompt_id: promptId,
          engine,
          run: r + 1,
          model_label: null,
          brands: [
            ...(clientIn(engine, r + 1)
              ? [named(CLIENT, 2, { sentiment: 'positive', phrases: ['affordable'] })]
              : []),
            named(PIPELOOP, 1, {
              sentiment: 'neutral',
              phrases: ['simple pipeline', 'WhatsApp integration'],
            }),
          ],
        }),
      ),
    ),
  };
}

function week(
  prompts: PromptInfo[],
  checks: CheckInput[],
  extra: Partial<ProjectWeekInput> = {},
): MetricRow[] {
  return materialiseWeek({
    week: WEEK,
    clientBrandId: CLIENT,
    rivalBrandIds: [PIPELOOP, BRISKLY],
    prompts: new Map(prompts.map((info) => [info.id, info])),
    checks,
    history: [],
    noise: DEFAULT_NOISE,
    ...extra,
  });
}

const headline = (rows: readonly MetricRow[], metric: string, brand: string | null = CLIENT) =>
  rows.find(
    (row) =>
      row.grain === 'week' &&
      !row.branded &&
      row.engine === null &&
      row.intent === null &&
      row.language === null &&
      row.model_label === null &&
      row.brand_id === brand &&
      row.metric === metric,
  );

describe('daily prompts (S06-06)', () => {
  const days = ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'];
  // Named on even days only.
  const daily = (day: string, i: number) => check('daily', day, { runs: 1, clientIn: () => i % 2 === 0 });

  it('reads a daily check over its last 3 days, the days before the week included', () => {
    const checks = days.slice(2).map((day, i) => daily(day, i + 2));
    const earlier = days.slice(0, 2).map((day, i) => daily(day, i));
    const rows = week([prompt('daily', { schedule: 'daily' })], checks, { earlier });
    const monday = rows.find(
      (row) =>
        row.grain === 'prompt' &&
        row.check_id === 'daily@2026-11-30' &&
        row.engine === 'chatgpt' &&
        row.metric === 'mention_rate',
    );
    // Sat (named), Sun (not), Mon (named): 2 of 3 days, with the days as runs.
    expect(monday?.result).toMatchObject({
      value: 2 / 3,
      numerator: 2,
      denominator: 3,
      runs: 3,
      range: [0, 1],
    });
    // Earlier days give no rows of their own.
    expect(rows.some((row) => row.check_id === 'daily@2026-11-29')).toBe(false);
  });

  it('weighs a daily prompt like a weekly one in the week: its last 3 days as runs 1 to 3', () => {
    const checks = [...days.slice(2).map((day, i) => daily(day, i + 2)), check('weekly', '2026-12-02')];
    const rows = week([prompt('daily', { schedule: 'daily' }), prompt('weekly')], checks);
    const mention = headline(rows, 'mention_rate');
    // Weekly: 12 of 12. Daily: Mon (named) is outside the last 3 days; Tue (no), Wed (named), Thu (no).
    expect(mention?.result).toMatchObject({ numerator: 12 + 4, denominator: 24, runs: 3, n_requested: 24 });
  });
});

describe('the overview’s filters (F2-12)', () => {
  const prompts = [
    prompt('a', { intent: 'discovery' }),
    prompt('b', { intent: 'price', language: 'hinglish' }),
    prompt('c', { intent: 'price' }),
  ];
  const rows = week(prompts, [
    check('a', WEEK),
    check('b', WEEK, { clientIn: (engine) => engine === 'gemini' }),
    check('c', WEEK, { clientIn: () => false }),
  ]);

  it('holds an engine with an intent, and an engine with a language, for the four tiles', () => {
    const geminiPrice = rows.find(
      (row) =>
        row.grain === 'week' &&
        row.engine === 'gemini' &&
        row.intent === 'price' &&
        row.metric === 'mention_rate' &&
        row.brand_id === CLIENT,
    );
    expect(geminiPrice?.result).toMatchObject({ numerator: 3, denominator: 6 });
    const chatgptHinglish = rows.find(
      (row) =>
        row.grain === 'week' &&
        row.engine === 'chatgpt' &&
        row.language === 'hinglish' &&
        row.metric === 'mention_rate' &&
        row.brand_id === CLIENT,
    );
    expect(chatgptHinglish?.result).toMatchObject({ numerator: 0, denominator: 3 });
    const combined = rows.filter(
      (row) => row.grain === 'week' && row.engine !== null && (row.intent !== null || row.language !== null),
    );
    expect(new Set(combined.map((row) => row.metric))).toEqual(
      new Set(['mention_rate', 'share_of_voice', 'average_position', 'citation_rate']),
    );
  });

  it('counts the prompts behind each panel', () => {
    expect(headline(rows, 'prompt_count', null)?.result.value).toBe(3);
    const price = rows.find(
      (row) =>
        row.grain === 'week' &&
        row.intent === 'price' &&
        row.engine === null &&
        row.metric === 'prompt_count',
    );
    expect(price?.result.value).toBe(2);
  });
});

describe('how AI describes each brand (F2-13)', () => {
  const prompts = times(8, (i) => prompt(`p${i}`));
  const checks = prompts.map((info) => check(info.id, WEEK));

  it('keeps each brand’s phrases with their counts, the client’s and the rivals’', () => {
    const rows = week(prompts, checks);
    expect(headline(rows, 'phrases')?.detail).toEqual({ phrases: [{ text: 'affordable', count: 96 }] });
    expect(headline(rows, 'phrases', PIPELOOP)?.detail).toEqual({
      phrases: [
        { text: 'simple pipeline', count: 96 },
        { text: 'WhatsApp integration', count: 96 },
      ],
    });
    expect(headline(rows, 'phrases', BRISKLY)?.result.state).toBe('not_mentioned');
  });

  it('gives rivals sentiment shares too, with "not enough mentions" under 20', () => {
    const rows = week(prompts, checks);
    expect(headline(rows, 'sentiment_neutral', PIPELOOP)?.result).toMatchObject({
      value: 1,
      denominator: 96,
    });
    const one = week([prompt('p0')], [check('p0', WEEK)]);
    expect(headline(one, 'sentiment_positive', CLIENT)?.result.state).toBe('not_enough_mentions');
    expect(headline(one, 'phrases', PIPELOOP)?.result.value).toBe(2);
  });

  it('shows phrases without labels for an engine that failed the sentiment gate', () => {
    const gate = {
      chatgpt: 'passed',
      gemini: 'failed',
      ai_overview: 'not_checked',
      ai_mode: 'not_checked',
    } as const;
    const rows = week(prompts, checks, { sentimentGate: gate });
    const all = headline(rows, 'sentiment_positive');
    expect(all?.result.denominator).toBe(72);
    expect(all?.detail).toEqual({ labels_held: ['gemini'] });
    const gemini = rows.find(
      (row) =>
        row.grain === 'week' &&
        row.engine === 'gemini' &&
        row.intent === null &&
        row.metric === 'sentiment_positive' &&
        row.brand_id === CLIENT,
    );
    expect(gemini?.result.state).toBe('not_checked');
    const phrases = rows.find(
      (row) =>
        row.grain === 'week' &&
        row.engine === 'gemini' &&
        row.intent === null &&
        row.metric === 'phrases' &&
        row.brand_id === CLIENT,
    );
    expect(phrases?.result.value).toBe(1);
  });

  it('counts a phrase once per answer, its capitals as most answers write them', () => {
    const answers: MetricAnswer[] = [
      answer({ brands: [named(CLIENT, 1, { phrases: ['Good value', 'good value'] })] }),
      answer({ run: 2, brands: [named(CLIENT, 1, { phrases: ['good value'] })] }),
      answer({ run: 3, brands: [named(CLIENT, 1, { phrases: ['good value', 'WhatsApp integration'] })] }),
    ];
    expect(phraseCounts(answers, CLIENT)).toEqual([
      { text: 'good value', count: 3 },
      { text: 'WhatsApp integration', count: 1 },
    ]);
  });

  it('gives the branded panel its prompts, mentions, positive share and phrases (F2-14)', () => {
    const rows = week(
      [prompt('brand', { branded: true }), prompt('p0')],
      [check('brand', WEEK), check('p0', WEEK)],
    );
    const panel = (metric: string) =>
      rows.find(
        (row) =>
          row.grain === 'week' &&
          row.branded &&
          row.engine === null &&
          row.metric === metric &&
          row.brand_id !== PIPELOOP,
      );
    expect(panel('prompt_count')?.result.value).toBe(1);
    expect(panel('mention_rate')?.result).toMatchObject({ numerator: 12, denominator: 12 });
    expect(panel('phrases')?.detail).toEqual({ phrases: [{ text: 'affordable', count: 12 }] });
    expect(findMetric(rows, { week: WEEK, metric: 'phrases', brand_id: CLIENT })?.branded).toBe(false);
  });
});

describe('the checks behind a number (F2-17): the answers screen reads what the metric layer read', () => {
  const check = (id: string, prompt: string, day: string) => ({ id, prompt_id: prompt, checked_on: day });
  // A weekly prompt checked on Monday; a daily prompt checked Friday to Thursday (S06-06).
  const weekly = check('w1', 'weekly', '2026-11-30');
  const days = [
    '2026-11-27',
    '2026-11-28',
    '2026-11-29',
    '2026-11-30',
    '2026-12-01',
    '2026-12-02',
    '2026-12-03',
  ].map((day, index) => check(`d${index}`, 'daily', day));
  const ofWeek = days.filter((day) => day.checked_on >= '2026-11-30');
  const isDaily = (prompt: string) => prompt === 'daily';

  it('rolls up every weekly check and a daily prompt’s last 3 checks of the week', () => {
    expect(rollupChecks([weekly, ...ofWeek], isDaily).map((c) => c.id)).toEqual(['w1', 'd4', 'd5', 'd6']);
  });

  it('reads a daily prompt’s own row over its last 3 days, from before the week too', () => {
    const monday = days[3];
    if (!monday) throw new Error('fixture');
    expect(promptRowChecks(days, monday, true).map((c) => c.id)).toEqual(['d1', 'd2', 'd3']);
    expect(promptRowChecks(days, weekly, false)).toEqual([weekly]);
    // Two checks on one day keep the metric layer's order: by day, then id.
    const late = check('d9', 'daily', '2026-12-03');
    expect(promptRowChecks([...days, late], late, true).map((c) => c.id)).toEqual(['d5', 'd6', 'd9']);
  });

  it('takes a prompt’s latest check of the week, as its row on the screens does', () => {
    expect(latestCheck(ofWeek)?.id).toBe('d6');
    expect(latestCheck([])).toBeUndefined();
  });
});
