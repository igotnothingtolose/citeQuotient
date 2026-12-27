import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NOISE,
  ENGINES,
  RUNS_PER_CHECK,
  designEffect,
  estimateNoise,
  estimatesFrom,
  findMetric,
  freezeSnapshot,
  intraclassCorrelation,
  materialiseWeek,
  metricRowOf,
  modelAnnotations,
  noiseParamsFrom,
  noisePartsOf,
  previousWeek,
  seriesKey,
  sigmaOfChanges,
  sovDrop,
  sovTallies,
  storedMetricValue,
  type CheckInput,
  type Engine,
  type HistoryRow,
  type MetricAnswer,
  type MetricRow,
  type NoiseAnswer,
  type PromptInfo,
  type ProjectWeekInput,
  type StoredMetricValue,
} from '../../src';
import { BRISKLY, CLIENT, PIPELOOP, answer, cited, named, ownCitation, times } from './build';

/*
 * Acceptance criteria 5, 6 and 8 at the core: two model labels in a week split the engine and
 * annotate it; a week's rows hold per-prompt values and roll-ups by project, engine, intent,
 * language and week; and the app's reading, a report snapshot and the alert rules see identical
 * values. Also the noise estimators (criterion 7's maths).
 */

const INTENTS = ['discovery', 'comparison', 'problem', 'price'];
const LANGUAGES = ['en', 'hinglish'];

function prompts(count: number): Map<string, PromptInfo> {
  const map = new Map<string, PromptInfo>();
  times(count, (i) =>
    map.set(`p${i}`, {
      id: `p${i}`,
      intent: INTENTS[i % INTENTS.length] ?? 'discovery',
      language: LANGUAGES[i % LANGUAGES.length] ?? 'en',
      branded: false,
    }),
  );
  map.set('branded', { id: 'branded', intent: 'brand', language: 'en', branded: true });
  return map;
}

/** A check of one prompt: 4 engines × 3 runs, with the client named in a share of the runs. */
function check(
  prompt: string,
  week: string,
  share: number,
  over: (engine: Engine, run: number) => Partial<MetricAnswer> = () => ({}),
): CheckInput {
  const seed = [...prompt].reduce((total, char) => total + char.charCodeAt(0), 0);
  return {
    id: `${week}-${prompt}`,
    prompt_id: prompt,
    checked_on: week,
    status: 'complete',
    answers: ENGINES.flatMap((engine, e) =>
      times(RUNS_PER_CHECK, (r) => {
        const run = r + 1;
        const clientNamed = ((seed + e * 3 + r) % 10) / 10 < share;
        return answer({
          prompt_id: prompt,
          engine,
          run,
          model_label: engine === 'chatgpt' ? 'gpt-6' : engine === 'gemini' ? '3.5 Flash-Lite' : null,
          brands: [
            ...(clientNamed ? [named(CLIENT, 2)] : []),
            named(PIPELOOP, 1),
            ...((seed + r) % 3 === 0 ? [named(BRISKLY, 3)] : []),
          ],
          citations: (seed + r) % 4 === 0 ? [] : [ownCitation(), cited('g2.com', { subtype: 'review_site' })],
          ...over(engine, run),
        });
      }),
    ),
  };
}

function week(
  weekStart: string,
  share: number,
  history: HistoryRow[] = [],
  extra: Partial<ProjectWeekInput> = {},
): ProjectWeekInput {
  const map = prompts(24);
  return {
    week: weekStart,
    clientBrandId: CLIENT,
    rivalBrandIds: [PIPELOOP, BRISKLY],
    prompts: map,
    checks: [...map.keys()].map((prompt) => check(prompt, weekStart, prompt === 'branded' ? 1 : share)),
    history,
    noise: DEFAULT_NOISE,
    ...extra,
  };
}

const asHistory = (rows: readonly MetricRow[]): HistoryRow[] =>
  rows
    .filter((row) => row.grain === 'week')
    .map((row) => ({
      week: row.week,
      engine: row.engine,
      intent: row.intent,
      language: row.language,
      branded: row.branded,
      brand_id: row.brand_id,
      model_label: row.model_label,
      metric: row.metric,
      value: row.result.value,
      numerator: row.result.numerator,
      denominator: row.result.denominator,
      detail: row.detail,
    }));

describe('materialising a week (section 4.6)', () => {
  const rows = materialiseWeek(week('2026-12-07', 0.4));

  it('holds per-prompt values for every prompt, engine and check', () => {
    const perPrompt = rows.filter((row) => row.grain === 'prompt' && row.metric === 'mention_rate');
    expect(new Set(perPrompt.map((row) => row.prompt_id)).size).toBe(25);
    for (const row of perPrompt) {
      expect(row.check_id).toBe(`2026-12-07-${row.prompt_id}`);
      expect(row.checked_on).toBe('2026-12-07');
    }
    expect(new Set(perPrompt.map((row) => row.engine))).toEqual(new Set([null, ...ENGINES]));
    // The F4 cell of every prompt on every engine (step 11).
    const cells = rows.filter((row) => row.metric === 'cell');
    expect(cells).toHaveLength(25 * ENGINES.length);
    const cell = cells[0];
    expect(cell?.detail?.winners).toEqual([PIPELOOP]);
    expect(['strong', 'weak', 'missing', 'open']).toContain(cell?.detail?.client_label);
  });

  it('holds roll-ups by project, engine, intent, language and week', () => {
    const rollups = rows.filter(
      (row) => row.grain === 'week' && row.metric === 'mention_rate' && row.brand_id === CLIENT,
    );
    const headline = rollups.filter((row) => !row.branded && row.model_label === null);
    expect(headline.some((row) => row.engine === null && row.intent === null && row.language === null)).toBe(
      true,
    );
    for (const engine of ENGINES) expect(headline.some((row) => row.engine === engine)).toBe(true);
    for (const intent of INTENTS) expect(headline.some((row) => row.intent === intent)).toBe(true);
    for (const language of LANGUAGES) expect(headline.some((row) => row.language === language)).toBe(true);
    // The branded panel is apart (F2-04), and branded answers stay out of the headline.
    const total = headline.find((row) => row.engine === null && row.intent === null && row.language === null);
    expect(total?.result.n_valid).toBe(24 * 12);
    expect(rollups.some((row) => row.branded && row.engine === null)).toBe(true);
    // 24 prompts: the project total has its bootstrap band, and every number its run range.
    expect(total?.result.bootstrap).not.toBeNull();
    expect(total?.result.range).not.toBeNull();
  });

  it('stores rivals, coverage, source mix and the F4 summary', () => {
    const find = (metric: string, brand: string | null): MetricRow | undefined =>
      rows.find(
        (row) =>
          row.grain === 'week' &&
          row.engine === null &&
          row.intent === null &&
          row.language === null &&
          !row.branded &&
          row.brand_id === brand &&
          row.metric === metric,
      );
    expect(find('share_of_voice', PIPELOOP)?.result.value).toBeGreaterThan(0);
    expect(find('coverage', null)?.result.value).toBe(1);
    const subtypes = find('source_third_party', null)?.detail?.subtypes as Record<string, number> | undefined;
    expect(subtypes?.review_site).toBeGreaterThan(0);
    expect(find('gap_rate', PIPELOOP)?.result.denominator).toBe(24 * 4);
    expect(find('head_to_head', PIPELOOP)?.result.value).toBe(1);
    const counts = find('client_labels', CLIENT)?.detail?.counts as Record<string, number> | undefined;
    expect(Object.values(counts ?? {}).reduce((a, b) => a + b, 0)).toBe(24 * 4);
  });

  it('gives "baseline" without last week, and verdicts against it', () => {
    const first = rows.find(
      (row) =>
        row.grain === 'week' &&
        row.engine === null &&
        row.intent === null &&
        row.language === null &&
        !row.branded &&
        row.brand_id === CLIENT &&
        row.metric === 'mention_rate',
    );
    expect(first?.result.verdict).toBe('baseline');

    const history = asHistory(rows);
    const sigma = noiseParamsFrom([{ engine: 'all', metric: 'mention_rate', rho: null, sigma: 0.01 }]);
    const next = materialiseWeek(week('2026-12-14', 0.9, history, { noise: sigma }));
    const moved = findMetric(next, { week: '2026-12-14', metric: 'mention_rate', brand_id: CLIENT });
    expect(moved?.result.verdict).toBe('real_change');
    expect(moved?.noise_band).toBeCloseTo(0.02);

    // Without σ a significant move cannot be confirmed yet (S06-05); a small one is normal swing.
    const learning = materialiseWeek(week('2026-12-14', 0.9, history));
    expect(
      findMetric(learning, { week: '2026-12-14', metric: 'mention_rate', brand_id: CLIENT })?.result.verdict,
    ).toBe('baseline');
    const same = materialiseWeek(week('2026-12-14', 0.4, history));
    expect(
      findMetric(same, { week: '2026-12-14', metric: 'mention_rate', brand_id: CLIENT })?.result.verdict,
    ).toBe('within_normal_swing');

    // A gap week: the comparison needs last week itself.
    const later = materialiseWeek(week('2026-12-21', 0.9, history, { noise: sigma }));
    expect(
      findMetric(later, { week: '2026-12-21', metric: 'mention_rate', brand_id: CLIENT })?.result.verdict,
    ).toBe('baseline');
  });

  it('gives a partial check values but no verdicts (F2-20)', () => {
    const input = week('2026-12-14', 0.9, asHistory(rows));
    const partial = {
      ...input,
      checks: input.checks.map((entry, i) => (i === 0 ? { ...entry, status: 'partial' as const } : entry)),
    };
    const value = findMetric(materialiseWeek(partial), {
      week: '2026-12-14',
      metric: 'mention_rate',
      brand_id: CLIENT,
    });
    expect(value?.result.value).not.toBeNull();
    expect(value?.result.verdict).toBeUndefined();
  });

  it('splits an engine with two model labels in one week and annotates it (SP-36)', () => {
    const input = week('2026-12-14', 0.5);
    const twoLabels = {
      ...input,
      checks: input.checks.map((entry) => ({
        ...entry,
        answers: entry.answers.map((a) =>
          a.engine === 'gemini' && a.run === 3 ? { ...a, model_label: '4 Hydrogen' } : a,
        ),
      })),
    };
    const split = materialiseWeek(twoLabels);
    const gemini = split.filter(
      (row) =>
        row.grain === 'week' &&
        !row.branded &&
        row.engine === 'gemini' &&
        row.intent === null &&
        row.language === null &&
        row.metric === 'mention_rate' &&
        row.brand_id === CLIENT,
    );
    expect(gemini.map((row) => row.model_label).sort()).toEqual(
      ['3.5 Flash-Lite', '4 Hydrogen', null].sort(),
    );
    const annotation = split.find((row) => row.metric === 'model_two_labels');
    expect(annotation).toMatchObject({
      engine: 'gemini',
      detail: { kind: 'two_labels', labels: ['3.5 Flash-Lite', '4 Hydrogen'] },
    });
    const unsplit = gemini.find((row) => row.model_label === null);
    expect(unsplit?.result.model_labels.map((label) => label.label)).toEqual([
      '3.5 Flash-Lite',
      '4 Hydrogen',
    ]);
    // No other engine is split.
    expect(split.some((row) => row.engine !== 'gemini' && row.model_label !== null)).toBe(false);
  });

  it('annotates a change of model label between weeks', () => {
    const first = materialiseWeek(week('2026-12-07', 0.5));
    const input = week('2026-12-14', 0.5, asHistory(first));
    const changed = {
      ...input,
      checks: input.checks.map((entry) => ({
        ...entry,
        answers: entry.answers.map((a) => (a.engine === 'chatgpt' ? { ...a, model_label: 'gpt-6.1' } : a)),
      })),
    };
    const annotation = materialiseWeek(changed).find((row) => row.metric === 'model_label_changed');
    expect(annotation).toMatchObject({
      engine: 'chatgpt',
      detail: { labels: ['gpt-6.1'], previous: ['gpt-6'] },
    });
    expect(modelAnnotations(new Map([['ai_mode', []]]), new Map([['ai_mode', []]]))).toEqual([]);
  });

  it('counts a check where its prompt was when the check was opened (F2-03)', () => {
    const input = week('2026-12-14', 0.5);
    // p0 was re-marked after its check this week was opened: the check stays in the headline.
    const before = materialiseWeek(input);
    const kept = materialiseWeek({
      ...input,
      prompts: new Map(
        [...input.prompts].map(([id, info]) => [id, id === 'p0' ? { ...info, branded: true } : info]),
      ),
      checks: input.checks.map((entry) => (entry.prompt_id === 'p0' ? { ...entry, branded: false } : entry)),
    });
    const headline = (rows: readonly MetricRow[]) =>
      findMetric(rows, { week: '2026-12-14', metric: 'mention_rate', brand_id: CLIENT })?.result;
    expect(headline(kept)).toEqual(headline(before));
    // Its next check, opened after the re-marking, is branded.
    const moved = materialiseWeek({
      ...input,
      checks: input.checks.map((entry) => (entry.prompt_id === 'p0' ? { ...entry, branded: true } : entry)),
    });
    expect(headline(moved)?.denominator).toBe(
      (headline(before)?.denominator ?? 0) - ENGINES.length * RUNS_PER_CHECK,
    );
    expect(
      moved.filter((row) => row.grain === 'prompt' && row.prompt_id === 'p0').every((row) => row.branded),
    ).toBe(true);
  });

  it('restarts the series where re-marking moved a prompt, with a marker and no verdict (F2-03)', () => {
    const sigma = noiseParamsFrom([{ engine: 'all', metric: 'mention_rate', rho: null, sigma: 0.01 }]);
    const first = materialiseWeek(week('2026-12-07', 0.4));
    const lastWeek = new Map(
      [...prompts(24).values()].map((info) => [info.id, { headline: !info.branded, branded: info.branded }]),
    );
    const input = week('2026-12-14', 0.9, asHistory(first), { noise: sigma, lastWeek });
    const unchanged = materialiseWeek(input);
    expect(
      findMetric(unchanged, { week: '2026-12-14', metric: 'mention_rate', brand_id: CLIENT })?.result.verdict,
    ).toBe('real_change');
    expect(unchanged.some((row) => row.metric === 'branded_remarked')).toBe(false);

    const remarked = materialiseWeek({
      ...input,
      checks: input.checks.map((entry) => (entry.prompt_id === 'p3' ? { ...entry, branded: true } : entry)),
    });
    const headline = findMetric(remarked, { week: '2026-12-14', metric: 'mention_rate', brand_id: CLIENT });
    expect(headline?.result.value).not.toBeNull();
    expect(headline?.result.verdict).toBe('baseline');
    const panel = remarked.find(
      (row) =>
        row.grain === 'week' &&
        row.branded &&
        row.engine === null &&
        row.metric === 'mention_rate' &&
        row.brand_id === CLIENT,
    );
    expect(panel?.result.verdict).toBe('baseline');
    const marker = remarked.find((row) => row.metric === 'branded_remarked');
    expect(marker).toMatchObject({
      grain: 'week',
      engine: null,
      branded: false,
      result: { value: 1 },
      detail: { left: ['p3'], joined: [] },
    });

    // A prompt new this week, or one gone since last week, is not a re-marking.
    const added = materialiseWeek({
      ...input,
      lastWeek: new Map([...lastWeek].filter(([id]) => id !== 'p3')),
      checks: input.checks.map((entry) => (entry.prompt_id === 'p3' ? { ...entry, branded: true } : entry)),
    });
    expect(added.some((row) => row.metric === 'branded_remarked')).toBe(false);
    expect(
      findMetric(added, { week: '2026-12-14', metric: 'mention_rate', brand_id: CLIENT })?.result.verdict,
    ).toBe('real_change');

    // Un-branding brings a prompt back into the headline, marked the same way.
    const back = materialiseWeek({
      ...input,
      checks: input.checks.map((entry) =>
        entry.prompt_id === 'branded' ? { ...entry, branded: false } : entry,
      ),
    });
    expect(back.find((row) => row.metric === 'branded_remarked')?.detail).toEqual({
      left: [],
      joined: ['branded'],
    });
  });

  it('marks a week when every tracked brand moved the same way at once on an engine (F2-20, SP-36)', () => {
    const first = materialiseWeek(week('2026-12-07', 0.4));
    const second = (over: (engine: Engine, run: number) => Partial<MetricAnswer>, extra = {}) =>
      materialiseWeek(
        week('2026-12-14', 0.4, asHistory(first), {
          checks: [...prompts(24).keys()].map((prompt) =>
            check(prompt, '2026-12-14', prompt === 'branded' ? 1 : 0.4, over),
          ),
          ...extra,
        }),
      );
    const rate = (rows: readonly MetricRow[], weekStart: string, brand: string, engine: Engine | null) =>
      findMetric(rows, { week: weekStart, metric: 'mention_rate', brand_id: brand, engine })!.result.value!;
    const moved = (rows: readonly MetricRow[]) => rows.filter((row) => row.metric === 'brands_moved');

    // Gemini's answers stop naming anyone: all three brands fall there, beyond chance.
    const silent = second((engine) => (engine === 'gemini' ? { brands: [] } : {}));
    const marked = moved(silent);
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatchObject({
      grain: 'week',
      week: '2026-12-14',
      engine: 'gemini',
      intent: null,
      language: null,
      branded: false,
      brand_id: null,
      result: { value: 3 },
      detail: {
        direction: 'down',
        brands: [CLIENT, PIPELOOP, BRISKLY].map((brand) => ({
          brand_id: brand,
          previous: rate(first, '2026-12-07', brand, 'gemini'),
          value: 0,
        })),
      },
    });
    // All engines together, the client's and Briskly's falls are within chance, so no mark there.
    expect(moved(silent).some((row) => row.engine === null)).toBe(false);

    // One brand going the other way, a partial week, or a client alone is not the engine moving.
    expect(moved(second((engine) => (engine === 'gemini' ? { brands: [named(BRISKLY, 1)] } : {})))).toEqual(
      [],
    );
    expect(
      moved(
        materialiseWeek(
          week('2026-12-14', 0.4, asHistory(first), {
            checks: [...prompts(24).keys()].map((prompt) => ({
              ...check(prompt, '2026-12-14', 0.4, (engine) => (engine === 'gemini' ? { brands: [] } : {})),
              status: 'partial' as const,
            })),
          }),
        ),
      ),
    ).toEqual([]);
    expect(
      moved(second((engine) => (engine === 'gemini' ? { brands: [] } : {}), { rivalBrandIds: [] })),
    ).toEqual([]);
  });

  it('is deterministic: the same week gives the same rows', () => {
    expect(materialiseWeek(week('2026-12-07', 0.4))).toEqual(rows);
  });

  it('keys each series the same way in every week', () => {
    const keys = rows.filter((row) => row.grain === 'week').map(seriesKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(previousWeek('2027-01-04')).toBe('2026-12-28');
  });
});

describe('one reading for screens, reports and alerts (section 4.1, criterion 8)', () => {
  // Five weeks are worked out here, which has taken a busy CI runner over 5 seconds.
  it('returns identical values from the stored rows, a frozen snapshot and the alert input', () => {
    const weeks = ['2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14'];
    let history: HistoryRow[] = [];
    const all: MetricRow[] = [];
    for (const [index, start] of weeks.entries()) {
      const rows = materialiseWeek(week(start, index === 4 ? 0.2 : 0.5, history));
      all.push(...rows);
      history = [...history, ...asHistory(rows)];
    }
    const query = { week: '2026-12-14', metric: 'share_of_voice', brand_id: CLIENT } as const;
    const app = findMetric(all, query);
    const snapshot = freezeSnapshot(all, new Date('2026-12-15T09:00:00Z'));
    const report = findMetric(snapshot.rows, query);
    const tallies = sovTallies(all, CLIENT);
    const alertInput = tallies.at(-1);
    expect(report).toEqual(app);
    expect(alertInput?.tally).toEqual({ x: app?.result.numerator, n: app?.result.denominator });
    expect(sovTallies(snapshot.rows, CLIENT)).toEqual(tallies);
    // The snapshot is frozen: later changes to the live rows never reach it.
    expect(Object.isFrozen(snapshot.rows[0]?.result)).toBe(true);
    expect(() => {
      (snapshot.rows as MetricRow[]).push(all[0] as MetricRow);
    }).toThrow();
    // And the alert rule reads the same numbers.
    const drop = sovDrop({
      previous: tallies.slice(0, -1).map((entry) => entry.tally),
      current: alertInput?.tally ?? { x: 0, n: 0 },
      deff: designEffect(),
      sigma: 0.02,
    });
    expect(drop.x).toBeCloseTo(app?.result.value ?? -1, 12);
  }, 30_000);
});

describe('the stored shape (section 4.6)', () => {
  it('reads back exactly as computed, after the round trip through the table and the Data API', () => {
    const rows = materialiseWeek(week('2026-12-14', 0.5, []));
    const scope = { workspace_id: 'w-1', project_id: 'p-1' };
    const stored = rows.map((row) => storedMetricValue(scope, row));
    expect(stored.every((row) => (row.value === null) !== (row.state === null))).toBe(true);
    const throughApi = JSON.parse(JSON.stringify(stored)) as StoredMetricValue[];
    expect(throughApi.map(metricRowOf)).toEqual(rows);
  });
});

describe('noise parameters (section 4.4)', () => {
  it('ρ is 1 when the runs always agree and near 0 when they do not', () => {
    expect(
      intraclassCorrelation([
        [1, 1, 1],
        [0, 0, 0],
        [1, 1, 1],
        [0, 0, 0],
      ]),
    ).toBe(1);
    expect(
      intraclassCorrelation([
        [1, 0, 1],
        [0, 1, 0],
        [1, 0, 1],
        [0, 1, 0],
      ]),
    ).toBe(0);
    // Worked by hand: MSB = 1.6667 ÷ 3 = 0.5556, MSW = 1.3333 ÷ 8 = 0.1667, n₀ = 3,
    // ρ = (0.5556 − 0.1667) ÷ (0.5556 + 2 × 0.1667) = 0.4375.
    const rho = intraclassCorrelation([
      [1, 1, 0],
      [0, 0, 0],
      [1, 1, 1],
      [1, 0, 0],
    ]);
    expect(rho).toBeCloseTo(0.4375, 4);
    expect(intraclassCorrelation([[1, 1, 1]])).toBeNull();
  });

  it('σ is the standard deviation of week-to-week changes, skipping gaps', () => {
    const { sigma, changes } = sigmaOfChanges([
      [0.3, 0.32, 0.29, 0.31],
      [0.5, null, 0.52, 0.5],
    ]);
    expect(changes).toBe(4);
    expect(sigma).toBeCloseTo(standardDeviation([0.02, -0.03, 0.02, -0.02]) ?? 0, 12);
  });

  it('estimates ρ and σ per engine and metric from repeat weeks', () => {
    const groups = [{ id: 'crm', clientKey: CLIENT, brandKeys: [CLIENT, PIPELOOP, BRISKLY] }];
    const answers: NoiseAnswer[] = [];
    for (const [w, start] of ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'].entries()) {
      const input = week(start, 0.3 + w * 0.05);
      for (const entry of input.checks)
        for (const a of entry.answers)
          answers.push({ group: 'crm', week: start, branded: entry.prompt_id === 'branded', answer: a });
    }
    const estimates = estimateNoise(answers, groups);
    expect(estimates).toHaveLength(5 * 5);
    for (const estimate of estimates) {
      expect(estimate.weeks).toBe(4);
      if (estimate.rho !== null) {
        expect(estimate.rho).toBeGreaterThanOrEqual(0);
        expect(estimate.rho).toBeLessThanOrEqual(1);
      }
    }
    const chatgpt = estimates.find((e) => e.engine === 'chatgpt' && e.metric === 'mention_rate');
    expect(chatgpt?.sigma).not.toBeNull();
    expect(chatgpt?.sigma_changes).toBe(3 * 3);
    const params = noiseParamsFrom(estimates);
    expect(params.sigma('chatgpt', 'mention_rate')).toBe(chatgpt?.sigma);
  });

  it('builds the same estimates a project at a time, and ignores brands never named', () => {
    const weeks = ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'];
    const answers: NoiseAnswer[] = [];
    for (const [w, start] of weeks.entries())
      for (const group of ['crm', 'crm-uk'])
        for (const entry of week(start, (group === 'crm' ? 0.3 : 0.6) + w * 0.05).checks)
          for (const a of entry.answers)
            answers.push({ group, week: start, branded: entry.prompt_id === 'branded', answer: a });
    const groups = ['crm', 'crm-uk'].map((id) => ({
      id,
      clientKey: CLIENT,
      brandKeys: [CLIENT, PIPELOOP, BRISKLY],
    }));
    const whole = estimateNoise(answers, groups);
    const parts = groups.map((group) =>
      noisePartsOf(
        answers.filter((entry) => entry.group === group.id),
        group,
        weeks,
      ),
    );
    expect(estimatesFrom(parts, weeks.length)).toEqual(whole);
    // A tracked brand no answer names adds neither clusters nor series.
    const withNever = groups.map((group) => ({ ...group, brandKeys: [...group.brandKeys, 'name:never'] }));
    expect(estimateNoise(answers, withNever)).toEqual(whole);
  });
});

function standardDeviation(values: number[]): number | null {
  if (values.length < 2) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((total, value) => total + (value - mean) ** 2, 0) / (values.length - 1));
}
