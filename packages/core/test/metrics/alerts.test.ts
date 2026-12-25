import { describe, expect, it } from 'vitest';
import {
  DAILY_LEARNING_CHECKS,
  DEFAULT_NOISE,
  addDays,
  cellOf,
  comparableChecks,
  coverageOfCheck,
  dailyReadings,
  designEffectFor,
  designEffectOf,
  judgeDailySov,
  judgeSov,
  mostGained,
  seededRandom,
  type Engine,
  type SovCheck,
  type StoredCell,
} from '../../src';
import { BRISKLY, CLIENT, PIPELOOP, SALESMINT, answer, cellAnswers, spread, times } from './build';

/* The share-of-voice rule over a series of checks (F7-02, F7-08, F7-09; step 14 section 7). */

const PROMPTS = ['p1', 'p2'];
const check = (on: string, x: number, n = 200, extra: Partial<SovCheck> = {}): SovCheck => ({
  on,
  tally: { x, n },
  valid: 290,
  requested: 300,
  partial: false,
  prompts: PROMPTS,
  ...extra,
});
/** One check a week, the last on 30 November 2026. */
const weeks = (values: readonly number[], extra: Partial<SovCheck> = {}): SovCheck[] =>
  values.map((x, index) => check(addDays('2026-11-30', (index - values.length + 1) * 7), x, 200, extra));
const RULE = { deff: 2.2, sigma: 0.02 };

describe('judgeSov: weekly checks (F7-02)', () => {
  it('fires on the AI Mode example: 144 of 800 before, 18 of 200 now', () => {
    const judged = judgeSov(weeks([36, 36, 36, 36, 18]), RULE);
    expect(judged.outcome).toBe('fires');
    expect(judged.drop.mu).toBeCloseTo(0.18, 10);
    expect(judged.drop.x).toBeCloseTo(0.09, 10);
    expect(judged.earlier.map((each) => each.on)).toEqual([
      '2026-11-02',
      '2026-11-09',
      '2026-11-16',
      '2026-11-23',
    ]);
  });

  it('sends nothing on its 16% variant', () => {
    expect(judgeSov(weeks([36, 36, 36, 36, 32]), RULE).outcome).toBe('no_alert');
  });

  it('never fires on a drop under 3 points, however sure the test and however small the swing', () => {
    const many = (x: number, on: string) => check(on, x, 100_000);
    const before = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'].map((on) => many(18_000, on));
    for (let points = 0.1; points < 3; points += 0.1) {
      const now = many(18_000 - Math.round(points * 1000), '2026-11-30');
      const judged = judgeSov([...before, now], { deff: 1, sigma: 0.0001 });
      if (points > 0.5) expect(judged.drop.test?.z_eff).toBeGreaterThan(1.96);
      expect(judged.outcome).toBe('no_alert');
    }
    expect(judgeSov([...before, many(15_000, '2026-11-30')], { deff: 1, sigma: 0.0001 }).outcome).toBe(
      'fires',
    );
  });

  it('stays quiet inside the engine’s own swing, and on a rise', () => {
    expect(judgeSov(weeks([36, 36, 36, 36, 18]), { ...RULE, sigma: 0.045 }).outcome).toBe('no_alert');
    expect(judgeSov(weeks([18, 18, 18, 18, 36]), RULE).outcome).toBe('no_alert');
  });
});

describe('the learning state (F7-08)', () => {
  it.each([
    [1, 3],
    [2, 2],
    [3, 1],
    [4, 0],
  ])('after %i checks it is available after %i more', (have, left) => {
    const judged = judgeSov(weeks(times(have, () => 36)), RULE);
    expect(judged.outcome).toBe('learning');
    expect(judged.checks_left).toBe(left);
  });

  it('cannot be judged before the repeat has measured the swing, however many checks there are', () => {
    const judged = judgeSov(weeks([36, 36, 36, 36, 36, 0]), { ...RULE, sigma: null });
    expect(judged).toMatchObject({ outcome: 'learning', checks_left: 0, swing_unknown: true });
  });

  it('starts again when the prompt set changes (F7-09)', () => {
    const series = weeks([36, 36, 36, 36, 36, 18]);
    const edited = series.map((each, index) => (index < 5 ? each : { ...each, prompts: ['p1', 'p2b'] }));
    expect(judgeSov(edited, RULE)).toMatchObject({ outcome: 'learning', checks_left: 3 });
    // The same prompts in another order are the same prompts.
    const reordered = series.map((each, index) => (index < 5 ? each : { ...each, prompts: ['p2', 'p1'] }));
    expect(judgeSov(reordered, RULE).outcome).toBe('fires');
  });

  it('passes over a week that missed a prompt instead of starting again', () => {
    const series = weeks([36, 36, 36, 36, 0, 18]);
    const missed = series.map((each, index) => (index === 4 ? { ...each, prompts: ['p1'] } : each));
    const judged = judgeSov(missed, RULE);
    expect(judged.outcome).toBe('fires');
    expect(judged.earlier.map((each) => each.on)).not.toContain(missed[4]?.on);
  });

  it('compares with nothing older than 8 weeks', () => {
    const old = weeks([36, 36, 36, 36]).map((each) => ({ ...each, on: addDays(each.on, -70) }));
    expect(judgeSov([...old, check('2026-11-30', 18)], RULE)).toMatchObject({
      outcome: 'learning',
      checks_left: 3,
    });
  });
});

describe('checks that say nothing about the client (F7-09)', () => {
  it('never alerts from a partial check, and never compares with one', () => {
    const series = weeks([36, 36, 36, 36, 18]);
    expect(
      judgeSov([...series.slice(0, 4), { ...check('2026-11-30', 18), partial: true }], RULE).outcome,
    ).toBe('partial');
    const withPartial = [check('2026-10-26', 36), ...series].map((each) =>
      each.on === '2026-11-23' ? { ...each, partial: true } : each,
    );
    expect(comparableChecks(series[4]!, withPartial.slice(0, -1)).map((each) => each.on)).toEqual([
      '2026-10-26',
      '2026-11-02',
      '2026-11-09',
      '2026-11-16',
    ]);
    expect(judgeSov(withPartial, RULE).outcome).toBe('fires');
  });

  it('looks at coverage before the drop: under 80% of the usual valid answers it says so', () => {
    const now = { ...check('2026-11-30', 18), valid: 231 };
    const judged = judgeSov([...weeks([36, 36, 36, 36, 0]).slice(0, 4), now], RULE);
    // 77.0% now against 96.7% as usual: 79.7% of normal.
    expect(judged.coverage).toMatchObject({ low: true });
    expect(judged.outcome).toBe('low_coverage');
    expect(judgeSov([...weeks([36, 36, 36, 36, 0]).slice(0, 4), { ...now, valid: 232 }], RULE).outcome).toBe(
      'fires',
    );
  });

  it('and before the missing answers: an engine that stalled is ours to look into (section 4.7)', () => {
    const before = weeks([36, 36, 36, 36, 18]).slice(0, 4);
    const partial = (valid: number) => ({ ...check('2026-11-30', 18), valid, partial: true });
    expect(judgeSov([...before, partial(225)], RULE).outcome).toBe('low_coverage');
    expect(judgeSov([...before, partial(289)], RULE).outcome).toBe('partial');
  });

  it('knows no normal coverage before the second check', () => {
    expect(coverageOfCheck(check('2026-11-30', 18), [])).toEqual({
      now: 290 / 300,
      normal: null,
      low: false,
    });
  });
});

describe('daily prompts (F7-02, F7-08)', () => {
  /** One check a day up to 30 November; each day comes with the value of its last 3 checks. */
  const days = (values: readonly number[]): SovCheck[] =>
    values.map((x, index) => check(addDays('2026-11-30', index - values.length + 1), x));
  const month = (last: readonly number[]): SovCheck[] =>
    days([...times(DAILY_LEARNING_CHECKS + 6 - last.length, () => 36), ...last]);

  it('needs two drops in a row, on days that share no answer', () => {
    // The last 3 days read low, and so did the 3 before them.
    expect(judgeDailySov(month([18, 18, 18, 18]), RULE).outcome).toBe('fires');
    // One low reading, however low, is not enough.
    expect(judgeDailySov(month([18, 18, 18]), RULE).outcome).toBe('no_alert');
    expect(judgeDailySov(month([18]), RULE).outcome).toBe('no_alert');
    // Nor are two that are not in a row.
    expect(judgeDailySov(month([18, 36, 36, 36, 36, 36, 18]), RULE).outcome).toBe('no_alert');
  });

  it('judges both drops against the checks before the first', () => {
    const judged = judgeDailySov(month([18, 18, 18, 18, 18, 18]), RULE);
    expect(judged.outcome).toBe('fires');
    expect(judged.drop.mu).toBeCloseTo(0.18, 10);
    // Once the lower level is the usual one, it is no drop any more.
    expect(judgeDailySov(month(times(18, () => 18)), RULE).outcome).toBe('no_alert');
  });

  it('reads today with the days 3, 6, 9 and 12 checks back', () => {
    const readings = dailyReadings(days(times(14, (index) => index)));
    expect(readings.map((each) => each.tally.x)).toEqual([4, 7, 10, 13]);
    expect(dailyReadings(days([1, 2]))).toEqual([]);
  });

  it('is learning for its first 4 weeks', () => {
    const young = days([...times(23, () => 36), 18, 18, 18, 18]);
    expect(young).toHaveLength(27);
    expect(judgeDailySov(young, RULE)).toMatchObject({ outcome: 'learning', checks_left: 1 });
    expect(judgeDailySov(days([36]), RULE)).toMatchObject({ outcome: 'learning', checks_left: 27 });
    expect(judgeDailySov(month([36]), RULE)).toMatchObject({ outcome: 'no_alert', checks_left: 0 });
  });

  it('says nothing when one of the 3 days behind today came in partial', () => {
    const series = month([18, 18, 18, 18]).map((each, index, all) =>
      index === all.length - 2 ? { ...each, partial: true } : each,
    );
    expect(judgeDailySov(series, RULE).outcome).toBe('partial');
  });

  it('does not start again over a day that missed a prompt', () => {
    const series = month([18, 18, 18, 18]).map((each, index) =>
      index === 20 ? { ...each, prompts: ['p1'] } : each,
    );
    expect(judgeDailySov(series, RULE).outcome).toBe('fires');
  });

  it('starts again when a daily prompt is added', () => {
    const series = month([18, 18, 18, 18]).map((each, index, all) =>
      index === all.length - 1 ? { ...each, prompts: ['p1', 'p2', 'p3'] } : each,
    );
    expect(judgeDailySov(series, RULE)).toMatchObject({ outcome: 'learning', checks_left: 27 });
  });
});

/*
 * Section 4.2's arithmetic, by trial: a client at 18% of 900 mentions a check whose share moves by chance
 * alone, as much as the design effect of 2.2 says. σ is the swing from one check to the next, as the repeat
 * measures it, so it is √2 of a check's own.
 */
describe('how often chance alone fires it', () => {
  const [share, mentions, series] = [0.18, 900, 5];
  const own = Math.sqrt((share * (1 - share) * RULE.deff) / mentions);
  const sigma = Math.SQRT2 * own;

  /** The part of `trials` steady series of `checks` checks for which `alarm` says yes. */
  function rate(trials: number, checks: number, alarm: (series: readonly SovCheck[]) => boolean): number {
    const random = seededRandom(14);
    const normal = (): number => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    const days = times(checks, (index) => addDays('2026-11-30', (index - checks) * 7));
    let alarms = 0;
    for (let trial = 0; trial < trials; trial += 1)
      if (alarm(days.map((on) => check(on, Math.round((share + own * normal()) * mentions), mentions))))
        alarms += 1;
    return alarms / trials;
  }

  it('weekly: about once in 8 months for a project, where 2σ alone would be every second month', () => {
    const aMonth = (perCheck: number): number => perCheck * series * (52 / 12);
    const alone = aMonth(rate(20_000, 1, ([now]) => share - now!.tally.x / now!.tally.n > 2 * own));
    expect(alone).toBeGreaterThan(0.42);
    expect(alone).toBeLessThan(0.56);
    const rule = aMonth(rate(20_000, 5, (all) => judgeSov(all, { ...RULE, sigma }).outcome === 'fires'));
    expect(rule).toBeGreaterThan(0.07);
    expect(rule).toBeLessThan(0.18);
  });

  it('daily: two in a row by chance are rarer still, though they are looked at every day', () => {
    const twice = rate(
      20_000,
      6,
      (all) => judgeSov(all, { ...RULE, sigma, in_a_row: 2 }).outcome === 'fires',
    );
    expect(twice * series * (365 / 12)).toBeLessThan(0.07);
  });
});

describe('who gained (step 14 section 4.4)', () => {
  const RIVALS = [
    { id: PIPELOOP, name: 'PipeLoop' },
    { id: BRISKLY, name: 'Briskly' },
    { id: SALESMINT, name: 'Salesmint' },
  ];
  /** A stored cell: the runs each brand is named in, of 3. */
  const cell = (prompt: string, engine: Engine, runs: Readonly<Record<string, number>>): StoredCell => ({
    ...cellOf(
      prompt,
      engine,
      cellAnswers(
        engine,
        Object.fromEntries(
          Object.entries(runs).map(([key, k]) => [key, times(3, (run) => (run < k ? 1 : null))]),
        ),
        prompt,
      ),
      new Map([
        [PIPELOOP, 40],
        [BRISKLY, 30],
      ]),
    ),
    check_id: `c-${prompt}`,
    checked_on: '2026-11-30',
    intent: 'discovery',
    language: 'en',
    branded: false,
    sources: [],
    basis: {
      runs: 3,
      n_valid: 3,
      n_requested: 3,
      coverage: 1,
      model_labels: [],
      llm_failed: 0,
      llm_unavailable: 0,
      pending: 0,
    },
  });
  const prompts = times(6, (index) => `p${index + 1}`);

  it('names the rival that came into the most prompts on the engine', () => {
    const gained = mostGained({
      before: prompts.map((prompt) => cell(prompt, 'ai_mode', { [CLIENT]: 3 })),
      now: prompts.map((prompt, index) =>
        cell(prompt, 'ai_mode', { [PIPELOOP]: 3, ...(index < 2 ? { [BRISKLY]: 2 } : {}) }),
      ),
      engine: 'ai_mode',
      rivals: RIVALS,
    });
    expect(gained).toEqual({ brand_id: PIPELOOP, name: 'PipeLoop', prompts: 6 });
  });

  it('counts what it lost against it, and a single run neither way', () => {
    const before = [
      cell('p1', 'ai_mode', { [PIPELOOP]: 3 }),
      cell('p2', 'ai_mode', {}),
      cell('p3', 'ai_mode', {}),
      cell('p4', 'ai_mode', {}),
    ];
    const now = [
      cell('p1', 'ai_mode', {}),
      cell('p2', 'ai_mode', { [PIPELOOP]: 2 }),
      cell('p3', 'ai_mode', { [PIPELOOP]: 3 }),
      cell('p4', 'ai_mode', { [PIPELOOP]: 1 }),
    ];
    expect(mostGained({ before, now, engine: 'ai_mode', rivals: RIVALS })?.prompts).toBe(1);
  });

  it('counts a prompt once over all engines, and settles a tie by who is named more', () => {
    const on = (runs: Readonly<Record<string, number>>) => [
      cell('p1', 'chatgpt', runs),
      cell('p1', 'gemini', runs),
    ];
    const gained = mostGained({
      before: on({}),
      now: on({ [PIPELOOP]: 3, [BRISKLY]: 3 }),
      engine: null,
      rivals: [...RIVALS].reverse(),
    });
    expect(gained).toEqual({ brand_id: PIPELOOP, name: 'PipeLoop', prompts: 1 });
  });

  it('says nobody gained when nobody did', () => {
    const same = [cell('p1', 'ai_mode', { [PIPELOOP]: 3 })];
    expect(mostGained({ before: same, now: same, engine: 'ai_mode', rivals: RIVALS })).toBeNull();
    expect(mostGained({ before: [], now: same, engine: 'ai_mode', rivals: RIVALS })).toBeNull();
  });
});

it('weighs each engine’s design effect by its valid answers, from answers or from their counts', () => {
  const rho = { chatgpt: 0.2, gemini: 0.9 };
  const answers = [
    ...spread(6, () => ({ engine: 'chatgpt' as const })),
    ...spread(3, () => ({ engine: 'gemini' as const })),
    answer({ engine: 'gemini', status: 'error' }),
  ];
  // DEFF is 1 + 2ρ: 1.4 and 2.8.
  expect(designEffectFor(answers, rho)).toBeCloseTo((6 * 1.4 + 3 * 2.8) / 9, 10);
  expect(designEffectOf({ chatgpt: 6, gemini: 3 }, rho)).toBeCloseTo((6 * 1.4 + 3 * 2.8) / 9, 10);
  expect(designEffectOf({}, DEFAULT_NOISE.rho)).toBeCloseTo(2.2, 10);
});
