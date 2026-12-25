import type { Verdict } from '@cq/alerts';
import {
  ENGINES,
  estimateNoise,
  noiseParamsFrom,
  seededRandom,
  type CheckInput,
  type Engine,
  type MetricAnswer,
  type NoiseEstimate,
  type NoiseParams,
} from '@cq/core';
import { addWeeks } from '@cq/db/pipeline';
import { describe, expect, it } from 'vitest';
import {
  askedEveryWeek,
  countByChance,
  judgeByChance,
  type Replay,
  type RepeatProject,
  type RepeatWeek,
  type ReplayedCheck,
} from '../src/replay';
import { missingWeeks, replayLines } from '../src/replay-words';

/* `pnpm alerts:replay` (step 14 sections 5 and 8): how it counts false alarms, and what it prints. */

const FIRST = '2026-12-14';
const CLIENT = { id: 'b-client', name: 'LeadSquared' };
const RIVAL = { id: 'b-rival', name: 'Zoho CRM' };
const SMALL = { id: 'b-small', name: 'Kylas' };
const BRANDS = [CLIENT, RIVAL, SMALL];
const RUNS = [1, 2, 3];

const answer = (
  prompt: string,
  engine: Engine,
  run: number,
  brands: readonly { readonly id: string; readonly name: string }[],
): MetricAnswer => ({
  prompt_id: prompt,
  engine,
  run,
  status: 'ok',
  extraction: 'llm_unavailable',
  model_label: null,
  brands: brands.map((brand, index) => ({
    key: brand.id,
    brand_id: brand.id,
    name: brand.name,
    role: brand.id === CLIENT.id ? 'client' : 'rival',
    position: index + 1,
    sentiment: null,
  })),
  citations: [],
});

/** One week of `questions` questions; `names` says whom each answer names. */
const week = (
  index: number,
  names: (question: number, engine: Engine, run: number) => readonly { id: string; name: string }[],
  questions = 20,
): RepeatWeek => {
  const monday = addWeeks(FIRST, index);
  return {
    week: monday,
    checks: Array.from({ length: questions }, (_, question): CheckInput => {
      const prompt = `q${question + 1}`;
      return {
        id: `${monday}-${prompt}`,
        prompt_id: prompt,
        checked_on: monday,
        status: 'complete',
        branded: false,
        answers: ENGINES.flatMap((engine) =>
          RUNS.map((run) => answer(prompt, engine, run, names(question, engine, run))),
        ),
      };
    }),
  };
};
const project = (weeks: readonly RepeatWeek[], brands = BRANDS): RepeatProject => ({
  id: 'p-1',
  name: 'LeadSquared',
  brands,
  weeks,
});
const swing = (sigma: number | null): NoiseParams => ({ rho: {}, sigma: () => sigma });

/** The client in 2 of 3 runs, the rival in all; the small brand in one answer a week. */
const usual = (question: number, engine: Engine, run: number) => [
  RIVAL,
  ...(run > 1 ? [CLIENT] : []),
  ...(question === 0 && engine === 'gemini' && run === 1 ? [SMALL] : []),
];
/** The same, but the client is gone from AI Mode. */
const gone = (question: number, engine: Engine, run: number) =>
  usual(question, engine, run).filter((brand) => engine !== 'ai_mode' || brand.id !== CLIENT.id);

describe('each week judged as if it had come last', () => {
  it('judges every week, brand and series, and fires on none when nothing changes', () => {
    const verdicts = judgeByChance(project([0, 1, 2, 3].map((at) => week(at, usual))), swing(0.02));
    expect(verdicts).toHaveLength(4 * BRANDS.length * (1 + ENGINES.length));
    const { series, a_month } = countByChance(verdicts);
    expect(series.map(({ engine }) => engine)).toEqual([null, ...ENGINES]);
    // The small brand holds under 3 points everywhere, so it cannot raise the alert.
    expect(series.every((own) => own.judged === 8 && own.fired === 0 && own.too_small === 4)).toBe(true);
    expect(a_month).toBe(0);
  });

  it('fires in the week that stands out, whichever of the four it was', () => {
    for (const odd of [0, 1, 2, 3]) {
      const weeks = [0, 1, 2, 3].map((at) => week(at, at === odd ? gone : usual));
      const verdicts = judgeByChance(project(weeks), swing(0.02));
      const fired = verdicts.filter(({ series }) => series.outcome === 'fires');
      expect(fired.map(({ brand, week: monday, series }) => [brand, monday, series.engine])).toEqual([
        ['LeadSquared', addWeeks(FIRST, odd), 'ai_mode'],
      ]);
      const { drop, earlier } = fired[0]!.series.judgement;
      expect(drop.mu).toBeCloseTo(0.4, 10);
      expect(drop.x).toBe(0);
      // Three weeks and one like their mean: as many mentions as four checks have.
      expect(earlier.map(({ tally }) => tally.n)).toEqual([100, 100, 100, 100]);
      const { series } = countByChance(verdicts);
      expect(series.find(({ engine }) => engine === 'ai_mode')).toMatchObject({ judged: 8, fired: 1 });
    }
  });

  it('holds a week against the four before it once there are five', () => {
    const weeks = [0, 1, 2, 3, 4].map((at) => week(at, at === 0 ? gone : usual));
    const last = judgeByChance(project(weeks), swing(0.02)).find(
      (verdict) => verdict.week === addWeeks(FIRST, 4) && verdict.series.engine === 'ai_mode',
    );
    expect(last?.series.judgement.earlier.map(({ tally }) => tally.x)).toEqual([0, 40, 40, 40]);
  });

  it('compares only the questions that every week answered in full, and none that name the brand', () => {
    const weeks = [0, 1, 2, 3].map((at) => week(at, usual, 4));
    const [partial, branded, missed] = [weeks[1]!, weeks[2]!, weeks[3]!];
    const changed: RepeatWeek[] = [
      weeks[0]!,
      {
        ...partial,
        checks: partial.checks.map((check) =>
          check.prompt_id === 'q1' ? { ...check, status: 'partial' } : check,
        ),
      },
      {
        ...branded,
        checks: branded.checks.map((check) =>
          check.prompt_id === 'q2' ? { ...check, branded: true } : check,
        ),
      },
      { ...missed, checks: missed.checks.filter((check) => check.prompt_id !== 'q3') },
    ];
    expect([...askedEveryWeek(changed)]).toEqual(['q4']);
    const [verdict] = judgeByChance(project(changed), swing(0.02));
    expect(verdict?.series.judgement.check.prompts).toEqual(['q4']);
  });

  it('judges nothing with fewer than four weeks, nor while the swing is not known', () => {
    expect(judgeByChance(project([0, 1, 2].map((at) => week(at, usual))), swing(0.02))).toEqual([]);
    const unknown = countByChance(
      judgeByChance(project([0, 1, 2, 3].map((at) => week(at, usual))), swing(null)),
    );
    expect(unknown.a_month).toBeNull();
    expect(unknown.series.every(({ judged, not_judged }) => judged === 0 && not_judged === 12)).toBe(true);
  });
});

/*
 * Three projects like the repeat's (10 questions, 10 brands) in a market where only chance moves: whom an
 * answer names is drawn anew every week, from odds that never change. The swing is measured from the same
 * weeks, as the replay does.
 */
it('counts few false alarms where nothing changes, and sees a client that falls', () => {
  const random = seededRandom(1414);
  const brands = [0.55, 0.5, 0.45, 0.3, 0.25, 0.2, 0.1, 0.1, 0.05, 0.05].map((odds, index) => ({
    id: `b-${index}`,
    name: `Brand ${index}`,
    odds,
  }));
  const steady = (id: string): RepeatProject => {
    // Some questions suit a brand better than others.
    const suits = new Map<string, number>();
    const chance = (key: string, odds: number): number => {
      if (!suits.has(key)) suits.set(key, odds * (0.5 + random()));
      return suits.get(key)!;
    };
    const weeks = [0, 1, 2, 3].map((at) =>
      week(
        at,
        (question, engine) =>
          brands.filter((brand) => random() < chance(`${question} ${engine} ${brand.id}`, brand.odds)),
        10,
      ),
    );
    return { id, name: id, brands, weeks };
  };
  const swingOf = (projects: readonly RepeatProject[]): NoiseParams =>
    noiseParamsFrom(
      estimateNoise(
        projects.flatMap(({ id, weeks }) =>
          weeks.flatMap(({ week: monday, checks }) =>
            checks.flatMap(({ answers }) =>
              answers.map((each) => ({ group: id, week: monday, branded: false, answer: each })),
            ),
          ),
        ),
        projects.map(({ id }) => ({
          id,
          clientKey: 'b-0',
          brandKeys: brands.map((brand) => brand.id),
        })),
      ),
    );

  const verdicts = Array.from({ length: 3 }, () => ['one', 'two', 'three'].map(steady)).flatMap(
    (projects) => {
      const noise = swingOf(projects);
      return projects.flatMap((own) => judgeByChance(own, noise));
    },
  );
  const { series, a_month } = countByChance(verdicts);
  expect(series.every(({ judged }) => judged > 200)).toBe(true);
  // 2σ alone would give 0.49 a month and 2.5σ alone 0.13 (step 14 section 4.2).
  expect(a_month).toBeLessThan(0.13);

  const [one] = ['one'].map(steady);
  const fallen: RepeatProject = {
    ...one!,
    weeks: one!.weeks.map((own, at) =>
      at < 3
        ? own
        : {
            ...own,
            checks: own.checks.map((check) => ({
              ...check,
              answers: check.answers.map((each) => ({
                ...each,
                brands: each.brands.filter((brand) => brand.key !== 'b-0'),
              })),
            })),
          },
    ),
  };
  const fell = judgeByChance(fallen, swingOf([steady('two'), steady('three')])).filter(
    ({ brand, week: monday }) => brand === 'Brand 0' && monday === addWeeks(FIRST, 3),
  );
  expect(fell.map((verdict) => verdict.series.outcome)).toEqual([
    'fires',
    'fires',
    'fires',
    'fires',
    'fires',
  ]);
  // Thousands of checks: half a second on a laptop, and many times that on a busy CI runner.
}, 30_000);

describe('what the founders read', () => {
  it('says which weeks are missing, and how to bring them in', () => {
    expect(missingWeeks({ weeks: [] })).toContain('The local database holds no week of the 4-week repeat');
    expect(missingWeeks({ weeks: ['2026-12-14'] })).toContain(
      'only 1 week of the 4-week repeat (14 December 2026)',
    );
    expect(missingWeeks({ weeks: ['2026-12-14', '2026-12-21', '2026-12-28'] })).toContain(
      'Nothing was judged.',
    );
    expect(missingWeeks({ weeks: ['2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04'] })).toBeNull();
  });

  const weeks = [0, 1, 2, 3].map((at) => week(at, at === 3 ? gone : usual));
  const own = project(weeks);
  const sigma = (engine: NoiseEstimate['engine'], value: number | null): NoiseEstimate => ({
    engine,
    metric: 'share_of_voice',
    rho: 0.2,
    sigma: value,
    rho_clusters: 40,
    sigma_changes: 9,
    weeks: 4,
  });
  const noise = [sigma('chatgpt', 0.02), sigma('gemini', 0.021), sigma('ai_mode', null), sigma('all', 0.012)];
  const chance = judgeByChance(own, swing(0.02));
  const fell = chance.find(({ series }) => series.outcome === 'fires')!.series;
  const verdictOf = (monday: string, series: Verdict['series']): Verdict => ({
    on: monday,
    week: monday,
    cadence: 'weekly',
    findings: [],
    series,
    thin: [],
    queued: null,
    heard: new Set(),
  });
  const checkOf = (
    at: number,
    series: Verdict['series'],
    over: Partial<ReplayedCheck> = {},
  ): ReplayedCheck => ({
    project: { id: own.id, name: own.name },
    week: weeks[at]!.week,
    verdict: verdictOf(weeks[at]!.week, series),
    told: [],
    moved: [],
    ...over,
  });
  const learning = { ...fell, outcome: 'learning' as const };

  it('is told in the order the weeks came, then by chance, each rate beside its count', () => {
    const monday = weeks[3]!.week;
    const replay: Replay = {
      weeks: weeks.map((each) => each.week),
      projects: [own],
      noise,
      chance,
      checks: [
        checkOf(0, [learning]),
        checkOf(1, [learning], {
          moved: [
            {
              engine: 'gemini',
              model: { label: '3.6 Flash', previous: '3.5 Flash', now: 0.93, before: 0 },
              moved: 'down',
            },
          ],
        }),
        checkOf(2, [learning]),
        checkOf(3, [fell], {
          told: [
            {
              told: 'new',
              finding: {
                rule: 'sov_drop',
                key: 'sov_drop:ai_mode',
                facts: {
                  on: monday,
                  week: monday,
                  cadence: 'weekly',
                  engine: 'ai_mode',
                  before: 0.4,
                  now: 0,
                  swing: 0.04,
                  z_eff: 5,
                  mentions: 0,
                  of: 60,
                  prompts: null,
                  gained: null,
                },
              },
            },
          ],
        }),
      ],
    };
    expect(replayLines(replay)).toEqual([
      '4 weeks of the repeat, from 14 December 2026 to 4 January 2027:',
      '  LeadSquared: 3 tracked brands, 20 questions answered in full in every week',
      'How much share of voice moved from one week to the next in them (σ): ChatGPT 2.0 points, Gemini 2.1 points, ' +
        'Google AI Mode not enough changes, all engines 1.2 points.',
      '',
      '1. In the order the weeks came, as the worker judges them',
      '  LeadSquared: 1 of 4 share-of-voice series could be judged; it would have been told 1 alert:',
      '    Week of 4 January 2027: LeadSquared · Google AI Mode: share of voice fell from 40% to 0% this week. ' +
        'Normal weekly swing is about 4 points. See the answers.',
      '  Not checked: new brands in 4 and wrong facts in 4 of 4 checks. The import reads answers without a model, ' +
        'and a new brand needs 4 earlier weeks.',
      '  Engines that changed, which holds their share-of-voice alerts:',
      '    Week of 21 December 2026, LeadSquared: Gemini, “3.6 Flash” went from 0% to 93% of its answers and every ' +
        'tracked brand moved down on it',
      '',
      '2. By chance: each week judged as if it had come last, with every tracked brand in turn as the client',
      '  Nothing is known to have changed over the repeat, so what fires here counts as a false alarm, unless an',
      '  engine that changed explains it. A week is held against the other three, and their mean stands in for the',
      '  fourth check that the rule asks for.',
      '                              judged       fired     a month',
      '  All engines                      8           0        0.00',
      '  ChatGPT                          8           0        0.00',
      '  Gemini                           8           0        0.00',
      '  Google AI Overviews              8           0        0.00',
      '  Google AI Mode                   8           1        0.54',
      '  False alarms to expect in one project a month: 0.54. The 2σ band alone would give about 0.49 (step 14 section 4.2).',
      '  Left out: 20 judgements of brands with under 3 points, which can never raise this alert, and 0 with too ' +
        'few answers or no measured swing.',
      '  What fired:',
      '    Week of 4 January 2027, LeadSquared’s questions with LeadSquared as the client: Google AI Mode 40.0% → 0.0%, ' +
        'against a normal swing of 4.0 points',
    ]);
  });

  it('gives no rate where nothing could be judged', () => {
    const lines = replayLines({
      weeks: weeks.map((each) => each.week),
      projects: [own, { ...own, id: 'p-2', name: 'Minimalist', weeks: weeks.slice(0, 2) }],
      noise: [],
      checks: [],
      chance: judgeByChance(own, swing(null)),
    });
    expect(lines).toContain('  Minimalist: 3 tracked brands, 2 weeks only, so not judged by chance below');
    expect(lines.join('\n')).toMatch(/ChatGPT +0 +0 +not judged/);
    expect(lines).toContain(
      '  One of the series could not be judged at all, so there is no figure for a whole project.',
    );
  });
});
