import { describe, expect, it } from 'vitest';
import {
  brandOverPeriod,
  cellsOf,
  claimStories,
  designEffect,
  movedCells,
  periodAnswers,
  periodValue,
  shareOfVoice,
  winsAndLosses,
  type DatedClaims,
  type Engine,
  type MetricAnswer,
  type PeriodCheck,
  type StoredClaim,
} from '../../src';
import { BRISKLY, CLIENT, PIPELOOP, answer, cellAnswers, named, ownCitation, spread, times } from './build';

// Step 13 section 4.6: a month's numbers, its wins and losses and its wrong facts (F6-04, F6-05, F6-13).

/** Answers of which the first `x` of `n` name the client; the rest name PipeLoop. */
const month = (x: number, n: number, prompts = 25): MetricAnswer[] =>
  spread(n, (i) => ({ brands: [named(i < x ? CLIENT : PIPELOOP)] }), prompts);

describe('a month’s totals (F6-05, F6-13)', () => {
  it('count every answer once, with the lowest and highest run', () => {
    // Runs 1, 2 and 3 name the client in 30, 24 and 27 of 100 answers.
    const perRun = [30, 24, 27];
    const answers = perRun.flatMap((x, index) =>
      times(100, (i) =>
        answer({ prompt_id: `p${i % 25}`, run: index + 1, brands: [named(i < x ? CLIENT : PIPELOOP)] }),
      ),
    );
    expect(periodValue('mention_rate', answers, null, CLIENT).value).toMatchObject({
      value: 0.27,
      numerator: 81,
      denominator: 300,
      range: [0.24, 0.3],
      runs: 3,
      n_valid: 300,
    });
  });

  it('call a rise real only when the clustered test does', () => {
    // 34.8% against 28.0%, then 13.4% against 12.5%: section 5's mention rate and citation rate.
    const real = periodValue('mention_rate', month(409, 1176), month(412, 1471), CLIENT);
    expect(real.value.verdict).toBe('real_change');
    const cites = (x: number, n: number) =>
      spread(
        n,
        (i) => ({ citations: [i < x ? ownCitation() : { ...ownCitation('other.com'), class: 'rival' }] }),
        25,
      );
    const normal = periodValue('citation_rate', cites(134, 1000), cites(125, 1000), CLIENT);
    expect(normal.value).toMatchObject({ value: 0.134, verdict: 'within_normal_swing' });
    expect(normal.previous?.value).toBe(0.125);
  });

  it('take the design effect into account: the plain test alone would call this one', () => {
    const [before, now] = [month(300, 1000), month(345, 1000)];
    const { value } = periodValue('mention_rate', now, before, CLIENT);
    expect(value.verdict).toBe('within_normal_swing');
    const independent = { chatgpt: 0, gemini: 0, ai_overview: 0, ai_mode: 0 };
    expect(designEffect(0)).toBe(1);
    expect(periodValue('mention_rate', now, before, CLIENT, { rho: independent }).value.verdict).toBe(
      'real_change',
    );
  });

  it('test a position by its spread, not as a share', () => {
    const at = (positions: readonly number[], n: number) =>
      times(n, (i) =>
        answer({
          prompt_id: `p${i % 25}`,
          run: (i % 3) + 1,
          brands: [named(CLIENT, positions[i % positions.length])],
        }),
      );
    expect(periodValue('average_position', at([1, 2], 300), at([4, 5], 300), CLIENT).value).toMatchObject({
      value: 1.5,
      verdict: 'real_change',
    });
    // 3.2 against 3.4, as in section 5, over 100 answers that name the client anywhere from 1st to 6th.
    const [now, before] = [at([1, 2, 3, 4, 6], 100), at([1, 2, 4, 4, 6], 100)];
    expect(periodValue('average_position', now, before, CLIENT)).toMatchObject({
      value: { value: 3.2, verdict: 'within_normal_swing' },
      previous: { value: 3.4 },
    });
  });

  it('carry no verdict without two numbers to compare: a baseline report (F6-14)', () => {
    const baseline = periodValue('share_of_voice', month(100, 600), null, CLIENT);
    expect(baseline.previous).toBeNull();
    expect(baseline.value).not.toHaveProperty('verdict');
    const unnamed = periodValue('average_position', month(100, 600), month(0, 600), CLIENT);
    expect(unnamed.previous).toMatchObject({ value: null, state: 'not_mentioned' });
    expect(unnamed.value).not.toHaveProperty('verdict');
  });
});

describe('which answers a month counts (S06-06)', () => {
  const check = (
    id: string,
    prompt: string,
    checked_on: string,
    daily: boolean,
    runs: number,
  ): PeriodCheck<MetricAnswer> => ({
    id,
    prompt_id: prompt,
    checked_on,
    daily,
    answers: times(runs, (i) => answer({ prompt_id: prompt, run: i + 1, model_label: checked_on })),
  });

  it('weigh a daily question as a weekly one: its last 3 days of each week, as runs 1 to 3', () => {
    const days = times(30, (i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
    const weekly = ['2026-11-05', '2026-11-12', '2026-11-19', '2026-11-26'];
    const picked = periodAnswers([
      ...weekly.map((day) => check(`w${day}`, 'weekly', day, false, 3)),
      ...days.map((day) => check(`d${day}`, 'daily', day, true, 1)),
    ]);
    expect(picked.filter((a) => a.prompt_id === 'weekly')).toHaveLength(12);
    const daily = picked.filter((a) => a.prompt_id === 'daily');
    // November 2026 starts on a Sunday and ends on a Monday: two weeks have only one day in it.
    expect(daily.map((a) => [a.model_label, a.run])).toEqual([
      ['2026-11-01', 1],
      ['2026-11-06', 1],
      ['2026-11-07', 2],
      ['2026-11-08', 3],
      ['2026-11-13', 1],
      ['2026-11-14', 2],
      ['2026-11-15', 3],
      ['2026-11-20', 1],
      ['2026-11-21', 2],
      ['2026-11-22', 3],
      ['2026-11-27', 1],
      ['2026-11-28', 2],
      ['2026-11-29', 3],
      ['2026-11-30', 1],
    ]);
  });
});

describe('how a month’s answers describe a brand (F6-04)', () => {
  const answers = spread(60, (i) => ({
    engine: i % 2 === 0 ? 'chatgpt' : 'gemini',
    brands: [
      named(CLIENT, 1, {
        sentiment: i % 2 === 0 ? 'positive' : 'negative',
        phrases: i % 3 === 0 ? ['affordable', 'basic reporting'] : ['Affordable'],
      }),
      named(BRISKLY, 2),
    ],
  }));

  it('gives its share of voice, its positive share and its phrases with their counts', () => {
    const line = brandOverPeriod(answers, CLIENT, { phrases: 2 });
    expect(line.mentions).toBe(60);
    expect(line.share_of_voice.value).toBe(shareOfVoice(answers, CLIENT).value);
    expect(line.positive).toMatchObject({ value: 0.5, denominator: 60 });
    expect(line.phrases).toEqual([
      { text: 'Affordable', count: 60 },
      { text: 'basic reporting', count: 20 },
    ]);
  });

  it('leaves out the labels of an engine that failed the sentiment check (S05-04)', () => {
    const gate = { chatgpt: 'passed', gemini: 'failed', ai_overview: 'passed', ai_mode: 'passed' } as const;
    expect(brandOverPeriod(answers, CLIENT, { gate })).toMatchObject({
      positive: { value: 1, denominator: 30 },
      labels_held: ['gemini'],
    });
  });
});

describe('wins and losses, cell by cell (F6-13)', () => {
  const runs = (k: number) => [1, 2, 3].map((run) => (run <= k ? 1 : null));
  const cells = (named: Readonly<Record<string, number>>) =>
    cellsOf(
      Object.entries(named).flatMap(([prompt, k]) => cellAnswers('chatgpt', { [CLIENT]: runs(k) }, prompt)),
    );

  it('names the cells that moved from none to 2 runs, and from 2 to none', () => {
    const before = cells({ won: 0, won3: 0, lost: 2, one: 0, down: 3, up: 1, same: 2, held: 2 });
    const now = cells({ won: 2, won3: 3, lost: 0, one: 1, down: 1, up: 2, same: 2, held: 3 });
    const moved = movedCells(before, now, CLIENT);
    expect(moved.won.map((cell) => cell.prompt_id).sort()).toEqual(['won', 'won3']);
    expect(moved.lost.map((cell) => cell.prompt_id)).toEqual(['lost']);
    // 0 to 1, 3 to 1 and 1 to 2: unsettled, and counted as neither. 2 to 3 is no move at all.
    expect(moved.unsettled).toBe(3);
    expect(winsAndLosses(before, now, CLIENT)).toEqual({ wins: 2, losses: 1, unsettled: 3, net: 1 });
  });

  it('compares nothing where either side has no value, or the question is new', () => {
    const noRuns = cellsOf([1, 2, 3].map((run) => answer({ prompt_id: 'p', run, status: 'missing' })));
    expect(movedCells(noRuns, cells({ p: 3, fresh: 3 }), CLIENT)).toEqual({
      won: [],
      lost: [],
      unsettled: 0,
    });
  });
});

describe('wrong facts over time (F2-14, F6-04)', () => {
  const claim = (value: string, contradicts = true): StoredClaim => ({
    fact_field: 'price',
    claimed_value: value,
    contradicts,
    quote: `Corvana costs ${value}.`,
  });
  const said = (
    checked_on: string,
    claims: readonly (readonly string[])[],
    { prompt = 'p1', engine = 'chatgpt' }: { prompt?: string; engine?: Engine } = {},
  ): DatedClaims[] =>
    claims.map((values, i) => ({
      prompt_id: prompt,
      engine,
      run: i + 1,
      checked_on,
      claims: values.map((value) => claim(value)),
    }));

  it('says when an engine last repeated one it no longer says', () => {
    const [story, ...rest] = claimStories([
      ...said('2026-11-05', [['₹499'], ['₹499 a month'], ['Rs 499']]),
      ...said('2026-11-19', [['₹499'], ['₹499'], []]),
      ...said('2026-11-26', [[], [], []]),
    ]);
    expect(rest).toEqual([]);
    expect(story).toEqual({
      engine: 'chatgpt',
      fact_field: 'price',
      claimed_value: '₹499',
      quote: 'Corvana costs ₹499.',
      prompt_ids: ['p1'],
      last_seen: '2026-11-19',
      runs: 0,
      of: 3,
    });
  });

  it('keeps one still said in a single run of the latest check, and does not call it gone', () => {
    const [story] = claimStories([
      ...said('2026-11-19', [['₹499'], ['₹499'], []]),
      ...said('2026-11-26', [[], ['₹499'], []]),
    ]);
    expect(story).toMatchObject({ last_seen: '2026-11-26', runs: 1, of: 3 });
  });

  it('does not take a missing check for a corrected answer', () => {
    const [story] = claimStories([
      ...said('2026-11-19', [['₹499'], ['₹499'], ['₹499']]),
      // Another question was checked on the 26th; this one was not.
      ...said('2026-11-26', [[], [], []], { prompt: 'p2' }),
    ]);
    expect(story).toMatchObject({ prompt_ids: ['p1'], runs: 3, of: 3, last_seen: '2026-11-19' });
  });

  it('leaves out what only one run ever said, and what agrees with the facts', () => {
    expect(claimStories(said('2026-11-26', [['₹499'], [], []]))).toEqual([]);
    expect(
      claimStories(
        said('2026-11-26', [[], [], []]).map((each) => ({ ...each, claims: [claim('₹899', false)] })),
      ),
    ).toEqual([]);
  });

  it('tells engines apart, those still saying it first', () => {
    const stories = claimStories([
      ...said('2026-11-19', [['₹499'], ['₹499'], ['₹499']]),
      ...said('2026-11-26', [[], [], []]),
      ...said('2026-11-26', [['₹499'], ['₹499'], []], { engine: 'gemini' }),
    ]);
    expect(stories.map((story) => [story.engine, story.runs])).toEqual([
      ['gemini', 2],
      ['chatgpt', 0],
    ]);
  });
});
