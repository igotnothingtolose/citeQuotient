import { describe, expect, it } from 'vitest';
import {
  answersState,
  averagePosition,
  cellOf,
  citationRate,
  clientLabel,
  coverage,
  dailyWindow,
  materialiseWeek,
  mentionRate,
  sentimentShare,
  shareOfVoice,
  DEFAULT_NOISE,
  type CheckInput,
  type MetricAnswer,
} from '../../src';
import { CLIENT, PIPELOOP, answer, cellAnswers, named, spread, times } from './build';

/*
 * Acceptance criterion 3 (SP-35): states instead of guesses. 1 valid run of 3 gives "not enough
 * runs"; a brand never named gives "not mentioned" for position; under 20 mentions gives "not
 * enough mentions"; a project with only branded prompts gives "no non-branded prompts". Also the
 * other states and the step 05 hand-off (pending extractions left out, LLM failures counted).
 */

const runOf = (run: number, over: Partial<MetricAnswer> = {}): MetricAnswer =>
  answer({ run, brands: [named(CLIENT)], ...over });

describe('states', () => {
  it('1 valid run of 3 gives "not enough runs"', () => {
    const answers = [runOf(1), runOf(2, { status: 'error' }), runOf(3, { status: 'missing' })];
    expect(mentionRate(answers, CLIENT).state).toBe('not_enough_runs');
    expect(mentionRate(answers, CLIENT).value).toBeNull();
    expect(cellOf('p1', 'chatgpt', answers).state).toBe('not_enough_runs');
    // 2 valid runs of 3 are enough.
    expect(mentionRate([runOf(1), runOf(2), runOf(3, { status: 'missing' })], CLIENT).value).toBe(1);
  });

  it('a brand never named gives "not mentioned" for position, never zero', () => {
    const answers = times(3, (i) => runOf(i + 1, { brands: [named(PIPELOOP)] }));
    const position = averagePosition(answers, CLIENT);
    expect(position.state).toBe('not_mentioned');
    expect(position.value).toBeNull();
    // Its mention rate is a real 0 of 3, which is a number.
    expect(mentionRate(answers, CLIENT).value).toBe(0);
  });

  it('under 20 mentions gives "not enough mentions"', () => {
    const answers = spread(19, () => ({ brands: [named(CLIENT, 1, { sentiment: 'positive' })] }));
    expect(sentimentShare(answers, CLIENT, 'positive').state).toBe('not_enough_mentions');
    const enough = spread(20, () => ({ brands: [named(CLIENT, 1, { sentiment: 'positive' })] }));
    expect(sentimentShare(enough, CLIENT, 'positive').value).toBe(1);
  });

  it('sentiment reads "not checked" when the LLM gave none, and "not mentioned" without mentions', () => {
    const unlabelled = spread(30, () => ({ extraction: 'llm_unavailable', brands: [named(CLIENT)] }));
    expect(sentimentShare(unlabelled, CLIENT, 'positive').state).toBe('not_checked');
    expect(
      sentimentShare(
        spread(30, () => ({})),
        CLIENT,
        'positive',
      ).state,
    ).toBe('not_mentioned');
  });

  it('a project with only branded prompts gives "no non-branded prompts"', () => {
    const check: CheckInput = {
      id: 'c1',
      prompt_id: 'branded',
      checked_on: '2026-12-07',
      status: 'complete',
      answers: cellAnswers('chatgpt', { [CLIENT]: [1, 1, 1] }, 'branded'),
    };
    const rows = materialiseWeek({
      week: '2026-12-07',
      clientBrandId: CLIENT,
      rivalBrandIds: [PIPELOOP],
      prompts: new Map([['branded', { id: 'branded', intent: 'brand', language: 'en', branded: true }]]),
      checks: [check],
      history: [],
      noise: DEFAULT_NOISE,
    });
    const headline = rows.filter(
      (row) => row.grain === 'week' && !row.branded && row.metric === 'mention_rate',
    );
    expect(headline.length).toBeGreaterThan(0);
    for (const row of headline) expect(row.result.state).toBe('no_non_branded_prompts');
    // The branded panel still has its numbers (F2-04).
    const panel = rows.find(
      (row) => row.grain === 'week' && row.branded && row.engine === null && row.metric === 'mention_rate',
    );
    expect(panel?.result.value).toBe(1);
  });

  it('only "no AI Overview" or only "no answer" become that state', () => {
    const noOverview = times(3, (i) =>
      answer({ engine: 'ai_overview', run: i + 1, status: 'no_ai_overview' }),
    );
    expect(answersState(noOverview)).toBe('no_ai_overview');
    expect(cellOf('p1', 'ai_overview', noOverview).state).toBe('no_ai_overview');
    // Nobody can win an answer the engine did not show: the cell is open, and keeps its state (S11-02).
    expect(clientLabel(cellOf('p1', 'ai_overview', noOverview), CLIENT)).toBe('open');
    const noAnswer = times(3, (i) => answer({ run: i + 1, status: 'no_answer' }));
    expect(mentionRate(noAnswer, CLIENT).state).toBe('no_answer');
  });

  it('nothing back, or nothing extracted yet, is "not checked"', () => {
    const missing = times(3, (i) => answer({ run: i + 1, status: 'missing' }));
    expect(mentionRate(missing, CLIENT).state).toBe('not_checked');
    expect(coverage(missing).value).toBe(0);
    const pending = times(3, (i) =>
      answer({ run: i + 1, extraction: 'pending_llm', brands: [named(CLIENT)] }),
    );
    expect(mentionRate(pending, CLIENT).state).toBe('not_checked');
    expect(mentionRate(pending, CLIENT).pending).toBe(3);
    expect(coverage([]).state).toBe('not_checked');
  });

  it('leaves out answers waiting for their LLM pass and counts LLM failures with a note', () => {
    const answers = [
      runOf(1),
      runOf(2, { extraction: 'llm_failed' }),
      runOf(3, { extraction: 'llm_unavailable', brands: [] }),
      runOf(1, { prompt_id: 'p2', extraction: 'pending_llm' }),
    ];
    const mr = mentionRate(answers, CLIENT);
    expect([mr.numerator, mr.denominator]).toEqual([2, 3]);
    expect([mr.llm_failed, mr.llm_unavailable, mr.pending]).toEqual([1, 1, 1]);
  });

  it('answers without sources leave the citation base; none at all is "not checked"', () => {
    const answers = times(3, (i) => runOf(i + 1));
    expect(citationRate(answers).state).toBe('not_checked');
  });

  it('share of voice reads "not mentioned" when the answers name no brand', () => {
    expect(
      shareOfVoice(
        times(3, (i) => answer({ run: i + 1 })),
        CLIENT,
      ).state,
    ).toBe('not_mentioned');
  });

  it('every value carries its run count, valid answers, coverage and model labels', () => {
    const answers = [
      ...times(3, (i) => runOf(i + 1)),
      answer({ engine: 'ai_mode', run: 1, model_label: null }),
      answer({ engine: 'gemini', run: 2, status: 'missing' }),
    ];
    const mr = mentionRate(answers, CLIENT);
    expect(mr).toMatchObject({ runs: 3, n_valid: 4, n_requested: 5, coverage: 0.8 });
    expect(mr.model_labels).toEqual([
      { engine: 'ai_mode', label: null },
      { engine: 'chatgpt', label: 'gpt-6' },
    ]);
  });
});

describe('daily prompts (gap G5, decision S06-06)', () => {
  it('show a value over the last 3 daily runs, with the lowest and highest day', () => {
    const day = (namedOn: boolean): MetricAnswer[] => [
      answer({ run: 1, brands: namedOn ? [named(CLIENT)] : [] }),
    ];
    const window = dailyWindow([day(false), day(true), day(true), day(false)]);
    expect(window).toHaveLength(3);
    const mr = mentionRate(window, CLIENT);
    expect(mr.value).toBeCloseTo(2 / 3);
    expect(mr.range).toEqual([0, 1]);
    expect(mr.runs).toBe(3);
  });

  it('read "not enough runs" with fewer than 2 valid days of the last 3', () => {
    const missing = [answer({ run: 1, status: 'missing' })];
    const window = dailyWindow([missing, missing, [answer({ run: 1, brands: [named(CLIENT)] })]]);
    expect(mentionRate(window, CLIENT).state).toBe('not_enough_runs');
  });
});
