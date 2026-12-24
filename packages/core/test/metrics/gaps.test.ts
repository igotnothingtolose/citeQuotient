import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NOISE,
  EMPTY_BASIS,
  ENGINES,
  RIVAL_LABELS,
  SOURCE_TYPES,
  basisOf,
  cellOf,
  cellsLabelled,
  clientLabel,
  clientLabelCounts,
  clientSummary,
  countedCells,
  earlierShares,
  findMetric,
  gapRate,
  headToHead,
  headToHeadRecord,
  latestCells,
  leadingSources,
  materialiseWeek,
  mergedBasis,
  metricAnswerOf,
  metricRowOf,
  newBrandCounts,
  newBrandsToStore,
  newRivalAlert,
  openQuestions,
  readsLikeListicle,
  rivalLabel,
  rivalSummary,
  sourceCounts,
  sourceKind,
  sourceMix,
  sourcesFor,
  storedCellOf,
  storedMetricValue,
  storedNewBrandCounts,
  winnerOf,
  winsCell,
  type Cell,
  type CheckInput,
  type Engine,
  type MetricAnswer,
  type MetricNewBrand,
  type MetricRow,
  type ProjectWeekInput,
  type PromptInfo,
  type SourceKind,
  type SourceType,
  type StoredCell,
  type StoredNewBrand,
} from '../../src';
import {
  BRISKLY,
  CLIENT,
  PIPELOOP,
  SALESMINT,
  answer,
  cellAnswers,
  cited,
  ownCitation,
  times,
} from './build';

/*
 * Step 11's maths (F4-01 to F4-05, F4-07, F4-10, F4-12): the winner rule and its ties, client and
 * rival labels, head-to-head, the sources behind a rival's wins, the new-brand thresholds, and the
 * views the screens build from stored cells, which must agree with the week's stored totals.
 */

/** A cell from each brand's position per run (null: not named). */
const cell = (positions: Readonly<Record<string, readonly (number | null)[]>>, engine: Engine = 'gemini') =>
  cellOf('p1', engine, cellAnswers(engine, positions));

const winners = (of: Cell): string[] => winnerOf(of)?.brands.map((brand) => brand.key) ?? [];

describe('the winner rule (F4-02, F4-13)', () => {
  it('takes the best average position among the brands in at least 2 of 3 runs', () => {
    expect(winners(cell({ [PIPELOOP]: [1, 2, 1], [CLIENT]: [2, 1, 3], [BRISKLY]: [3, 3, 2] }))).toEqual([
      PIPELOOP,
    ]);
    // 2 of 3 runs is enough.
    expect(winners(cell({ [PIPELOOP]: [1, 1, null], [CLIENT]: [2, 2, 1] }))).toEqual([PIPELOOP]);
  });

  it('gives equal positions to the higher share of voice in the cell: the brand in more runs', () => {
    // Both average position 2; PipeLoop is in 3 answers of the cell and Corvana in 2.
    const byRuns = cell({ [PIPELOOP]: [1, 3, 2], [CLIENT]: [2, 2, null] });
    expect(winnerOf(byRuns)).toMatchObject({ shared: false });
    expect(winners(byRuns)).toEqual([PIPELOOP]);
  });

  it('resolves equal presence and position by share of voice, and shares the win on an exact tie', () => {
    // Each in 2 runs, first in one and second in the other.
    const level = cellAnswers('gemini', {
      [PIPELOOP]: [1, 2, null],
      [CLIENT]: [2, 1, null],
      [BRISKLY]: [3, 3, 3],
    });
    const inWeek = (mentions: Record<string, number>) =>
      cellOf('p1', 'gemini', level, new Map(Object.entries(mentions)));

    const byVoice = inWeek({ [PIPELOOP]: 220, [CLIENT]: 112, [BRISKLY]: 400 });
    expect(winnerOf(byVoice)).toMatchObject({ shared: false });
    expect(winners(byVoice)).toEqual([PIPELOOP]);
    expect(clientLabel(byVoice, CLIENT)).toBe('weak');
    expect(winners(inWeek({ [PIPELOOP]: 111, [CLIENT]: 112 }))).toEqual([CLIENT]);

    // Level on share of voice too: the win is shared, and both are listed.
    const shared = inWeek({ [PIPELOOP]: 112, [CLIENT]: 112, [BRISKLY]: 400 });
    expect(winnerOf(shared)).toMatchObject({ shared: true });
    expect(winners(shared).sort()).toEqual([CLIENT, PIPELOOP].sort());
    expect(clientLabel(shared, CLIENT)).toBe('strong');
    // Neither ranks higher in the cell itself, whoever the week's share of voice favours.
    for (const tied of [byVoice, shared]) expect(rivalLabel(tied, PIPELOOP, CLIENT)).toBe('even');
    // An audit has no week to compare: the win is shared.
    expect(winnerOf(cellOf('p1', 'gemini', level))).toMatchObject({ shared: true });
  });

  it('takes a tied cell’s share of voice from the week’s non-branded answers', () => {
    const input = weekInput('2026-12-07');
    const level = (prompt: string, over: Record<string, readonly (number | null)[]> = {}) => ({
      id: `tie-${prompt}`,
      prompt_id: prompt,
      checked_on: '2026-12-07',
      status: 'complete' as const,
      answers: cellAnswers('gemini', { [PIPELOOP]: [1, 2, null], [CLIENT]: [2, 1, null], ...over }, prompt),
    });
    const winnersOf = (checks: CheckInput[]) =>
      materialiseWeek({ ...input, checks })
        .filter((row) => row.metric === 'cell' && row.prompt_id === 'p00')
        .map((row) => [row.detail?.winners, row.detail?.shared]);
    // PipeLoop is in one more answer that week, so it takes the tie on both prompts.
    const extra = level('p01', { [PIPELOOP]: [1, 2, 3] });
    expect(winnersOf([level('p00'), extra])).toEqual([[[PIPELOOP], false]]);
    // The same extra mention on a branded prompt is not share of voice.
    const branded = { ...extra, id: 'tie-branded', prompt_id: 'branded' };
    expect(winnersOf([level('p00'), branded])).toEqual([[[CLIENT, PIPELOOP], true]]);
  });

  it('never gives a win to a brand in 1 of 3 runs, however high it ranks', () => {
    const once = cell({ [PIPELOOP]: [1, null, null], [CLIENT]: [2, 2, 2] });
    expect(winners(once)).toEqual([CLIENT]);
    expect(rivalLabel(once, PIPELOOP, CLIENT)).toBe('sometimes');
    const nobody = cell({ [PIPELOOP]: [1, null, null], [BRISKLY]: [null, 1, null] });
    expect(winners(nobody)).toEqual([]);
    expect(rivalLabel(nobody, PIPELOOP, CLIENT)).toBe('sometimes');
    expect(clientLabel(nobody, CLIENT)).toBe('open');
  });

  it('lets a brand the project does not track win', () => {
    const untracked = cell({ 'name:zentrail': [1, 1, 1], [CLIENT]: [2, 2, null] });
    expect(winners(untracked)).toEqual(['name:zentrail']);
    expect(clientLabel(untracked, CLIENT)).toBe('weak');
  });
});

const without = (status: 'no_ai_overview' | 'no_answer' | 'missing') =>
  cellOf(
    'p1',
    'ai_overview',
    times(3, (i) => answer({ engine: 'ai_overview', run: i + 1, status })),
  );
const oneRun = cellOf('p1', 'chatgpt', [
  answer({ run: 1 }),
  answer({ run: 2, status: 'error' }),
  answer({ run: 3, status: 'missing' }),
]);

describe('client labels (F4-04)', () => {
  it('reads Strong, Weak, Missing and Open', () => {
    expect(clientLabel(cell({ [CLIENT]: [1, 1, 1], [PIPELOOP]: [2, 2, 2] }), CLIENT)).toBe('strong');
    expect(clientLabel(cell({ [CLIENT]: [3, null, null], [PIPELOOP]: [1, 1, 1] }), CLIENT)).toBe('weak');
    expect(clientLabel(cell({ [PIPELOOP]: [1, 1, 1] }), CLIENT)).toBe('missing');
    expect(clientLabel(cell({ [PIPELOOP]: [1, null, null] }), CLIENT)).toBe('open');
  });

  it('counts a cell the engine left without an answer as open, and one nobody could check nowhere', () => {
    expect(clientLabel(without('no_ai_overview'), CLIENT)).toBe('open');
    expect(clientLabel(without('no_answer'), CLIENT)).toBe('open');
    expect(clientLabel(without('missing'), CLIENT)).toBeNull();
    expect(oneRun.state).toBe('not_enough_runs');
    expect(clientLabel(oneRun, CLIENT)).toBeNull();
    const cells = [
      cell({ [CLIENT]: [1, 1, 1] }),
      cell({ [PIPELOOP]: [1, 1, 1] }),
      without('no_ai_overview'),
      without('missing'),
      oneRun,
    ];
    expect(clientLabelCounts(cells, CLIENT)).toEqual({ strong: 1, weak: 0, missing: 1, open: 1 });
    expect(openQuestions(cells).map((open) => open.state)).toEqual(['no_ai_overview']);
    // Every cell asked still counts in P × E.
    expect(gapRate(cells, PIPELOOP, CLIENT)).toMatchObject({ numerator: 1, denominator: 5 });
  });
});

describe('rival labels (F4-03)', () => {
  it.each([
    ['they win, you are absent', { [PIPELOOP]: [1, 1, null] }, 'they_win_you_absent'],
    [
      'in 2 runs with you absent is a gap even where another brand ranks higher',
      { [BRISKLY]: [1, 1, 1], [PIPELOOP]: [2, 2, null] },
      'they_win_you_absent',
    ],
    ['they rank higher', { [PIPELOOP]: [1, 1, 1], [CLIENT]: [2, 2, 2] }, 'they_rank_higher'],
    ['you rank higher', { [PIPELOOP]: [2, 2, 2], [CLIENT]: [1, 1, 1] }, 'you_rank_higher'],
    ['level', { [PIPELOOP]: [1, 2, null], [CLIENT]: [2, 1, null] }, 'even'],
    [
      'they rank higher than a client named only once',
      { [PIPELOOP]: [2, 2, 2], [CLIENT]: [1, null, null] },
      'they_rank_higher',
    ],
    ['sometimes', { [PIPELOOP]: [null, null, 1], [CLIENT]: [1, 1, 2] }, 'sometimes'],
    ['you win', { [CLIENT]: [1, 1, 1] }, 'you_win'],
    ['another brand wins', { [BRISKLY]: [1, 1, 1], [CLIENT]: [2, 2, 2] }, 'other_wins'],
    ['nobody wins', { [CLIENT]: [1, null, null] }, 'nobody_wins'],
  ] as const)('%s', (_, positions, label) => {
    expect(rivalLabel(cell(positions), PIPELOOP, CLIENT)).toBe(label);
  });

  it('keeps an unchecked cell out, and nobody wins one without an AI Overview', () => {
    expect(rivalLabel(without('missing'), PIPELOOP, CLIENT)).toBeNull();
    expect(rivalLabel(oneRun, PIPELOOP, CLIENT)).toBeNull();
    expect(rivalLabel(without('no_ai_overview'), PIPELOOP, CLIENT)).toBe('nobody_wins');
  });
});

describe('head-to-head (F4-05, F4-10)', () => {
  it('counts the cells where both are named in at least 2 of 3 runs', () => {
    const cells = [
      cell({ [PIPELOOP]: [1, 1, 1], [CLIENT]: [2, 2, 2] }),
      cell({ [PIPELOOP]: [1, 1, null], [CLIENT]: [2, 2, 1] }),
      cell({ [PIPELOOP]: [2, 2, 2], [CLIENT]: [1, 1, 1] }),
      cell({ [PIPELOOP]: [1, 2, null], [CLIENT]: [2, 1, null] }),
      // One of them named only once: not a meeting.
      cell({ [PIPELOOP]: [1, 1, 1], [CLIENT]: [2, null, null] }),
      cell({ [PIPELOOP]: [1, null, null], [CLIENT]: [2, 2, 2] }),
      cell({ [PIPELOOP]: [1, 1, 1] }),
      without('no_ai_overview'),
    ];
    expect(headToHeadRecord(cells, PIPELOOP, CLIENT)).toEqual({
      both: 4,
      rival_higher: 2,
      client_higher: 1,
      level: 1,
    });
    expect(headToHead(cells, PIPELOOP, CLIENT)).toMatchObject({ value: 0.5, numerator: 2, denominator: 4 });
  });

  it('says so when they never meet, instead of a zero', () => {
    const apart = [cell({ [PIPELOOP]: [1, 1, 1] }), cell({ [CLIENT]: [1, 1, 1] })];
    expect(headToHead(apart, PIPELOOP, CLIENT)).toMatchObject({ value: null, state: 'not_enough_mentions' });
  });
});

describe('ranked lists among the sources (S11-04)', () => {
  it.each([
    'Best CRM for Small Business in India (2026)',
    'The 11 Best CRMs for Small Business in 2026 - Zapier',
    'Top 10 Digital Marketing Companies in Noida 2025',
    'Which CRM Is Best in India? Top 8 for Small Business (2026)',
    'WhatsApp CRM: 8 Best Options for Small Businesses',
    '25+ CRM Tools For Small Business',
    '5 Indian Skincare Brands You Need To Try - Bloggers Stop',
    'SEO Companies in Noida (2026): 9 Agencies Compared',
    'Meritto (NoPaperForms) Alternatives for Indian Colleges, 2026',
    'भारत की 10 सबसे अच्छी सनस्क्रीन: कौन सी आपके लिए सही है',
    'भारत में डेवलपर्स के लिए सर्वश्रेष्ठ रियल एस्टेट सीआरएम (2026)',
  ])('%s', (title) => {
    expect(readsLikeListicle(title)).toBe(true);
  });

  it.each([
    'Best Digital Marketing Company in Noida | ROI-Driven Agency',
    'Official website',
    'WhatsApp Business API Pricing in India (2026) - AiSensy',
    'Real Estate CRM Software | CRM for Real Estate Agents',
    'CRM for Real Estate Agents in India: The Complete 2026 Guide',
    'How to fade dark spots in darker skin tones',
    'Startup guide: 2026 budget',
    '',
  ])('not "%s"', (title) => {
    expect(readsLikeListicle(title)).toBe(false);
  });

  it('reads the page’s address only when the engine gave no title', () => {
    expect(readsLikeListicle(null, 'https://example.com/blog/best-crm-software-india/')).toBe(true);
    expect(readsLikeListicle('Our story', 'https://example.com/best-crm')).toBe(false);
    expect(readsLikeListicle(null, 'https://example.com/')).toBe(false);
    expect(readsLikeListicle(null, 'not a url')).toBe(false);
    expect(readsLikeListicle(null, null)).toBe(false);
  });

  it('comes from the stored citation, for third parties no list names', () => {
    const stored = (over: object) => ({
      position: 1,
      kind: 'website' as const,
      title: '10 best CRMs in India',
      url: 'https://example.com/crms',
      source_url: null,
      host: 'example.com',
      site: 'example.com',
      class: 'third_party' as const,
      brand_id: null,
      subtype: null,
      by: 'default' as const,
      review_brand_ids: null,
      ...over,
    });
    const kinds = metricAnswerOf({
      prompt_id: 'p1',
      engine: 'chatgpt',
      run: 1,
      status: 'ok',
      model_label: 'gpt-6',
      extraction: {
        status: 'complete',
        brands: [],
        citations: [
          stored({}),
          stored({ site: 'g2.com', subtype: 'review_site' }),
          stored({ site: 'pipeloop.com', class: 'rival', brand_id: PIPELOOP }),
          stored({ site: 'acme.com', title: 'Pricing' }),
        ],
      },
    }).citations.map(sourceKind);
    expect(kinds).toEqual(['listicle', 'review_site', 'rival', 'other']);
  });
});

describe('source types behind a rival’s wins (F4-05)', () => {
  const answers = [
    answer({
      run: 1,
      citations: [
        ownCitation(),
        cited('pipeloop.com', { class: 'rival', brand_id: PIPELOOP }),
        cited('brisklycrm.com', { class: 'rival', brand_id: BRISKLY }),
        cited('g2.com', { subtype: 'review_site' }),
        cited('g2.com', { subtype: 'review_site' }),
        cited('youtube.com', { class: 'community' }),
      ],
    }),
    answer({
      run: 2,
      citations: [
        cited('g2.com', { subtype: 'review_site' }),
        cited('redd.it', { class: 'community' }),
        cited('forum.example.com', { class: 'community' }),
        cited('lists.example', { listicle: true }),
        cited('acme.com'),
        cited('profile:pipeloop', { kind: 'business_profile', class: 'rival', brand_id: PIPELOOP }),
      ],
    }),
    // Not counted: no valid answer.
    answer({ run: 3, status: 'no_answer', citations: [cited('g2.com', { subtype: 'review_site' })] }),
  ];

  it('splits F3’s source mix without changing it', () => {
    const counts = sourceCounts(answers);
    const mix = sourceMix(answers);
    expect(counts.reduce((sum, entry) => sum + entry.count, 0)).toBe(mix.total);
    const typeOf = (kind: SourceKind): SourceType =>
      kind === 'business_profile' || kind === 'own' || kind === 'rival'
        ? kind
        : ['youtube', 'reddit', 'quora', 'community'].includes(kind)
          ? 'community'
          : 'third_party';
    for (const type of SOURCE_TYPES)
      expect(
        counts.filter((entry) => typeOf(entry.kind) === type).reduce((sum, entry) => sum + entry.count, 0),
      ).toBe(mix.byType[type]);
    const third = (kinds: SourceKind[]) =>
      counts.filter((entry) => kinds.includes(entry.kind)).reduce((sum, entry) => sum + entry.count, 0);
    expect(third(['review_site'])).toBe(mix.bySubtype.review_site);
    expect(third(['listicle', 'other'])).toBe(mix.bySubtype.other);
  });

  it('names a rival’s own site apart from the client’s and other rivals’', () => {
    const mix = sourcesFor(PIPELOOP, sourceCounts(answers));
    expect(mix.total).toBe(11);
    expect(mix.sources[0]).toEqual({ kind: 'review_site', count: 2, share: 2 / 11 });
    const kinds = Object.fromEntries(mix.sources.map((source) => [source.kind, source.count]));
    expect(kinds).toEqual({
      review_site: 2,
      their_site: 1,
      client_site: 1,
      other_rival_site: 1,
      listicle: 1,
      youtube: 1,
      reddit: 1,
      community: 1,
      business_profile: 1,
      other: 1,
    });
    expect(sourcesFor(PIPELOOP, [])).toEqual({ total: 0, sources: [] });
  });

  it('names at most three kinds in a summary, each 10% or more', () => {
    const shares = (list: [SourceKind, number][]) =>
      leadingSources(
        sourcesFor(
          PIPELOOP,
          list.map(([kind, count]) => ({ kind, brand_id: kind === 'rival' ? PIPELOOP : null, count })),
        ),
      ).map((source) => `${source.kind} ${Math.round(source.share * 100)}`);
    expect(
      shares([
        ['review_site', 97],
        ['rival', 59],
        ['youtube', 23],
        ['news', 16],
        ['other', 15],
      ]),
    ).toEqual(['review_site 46', 'their_site 28', 'youtube 11']);
    expect(
      shares([
        ['rival', 41],
        ['news', 19],
        ['reddit', 9],
        ['quora', 8],
        ['other', 23],
      ]),
    ).toEqual(['their_site 41', 'other 23', 'news 19']);
    expect(shares([['news', 1]])).toEqual(['news 100']);
  });
});

// Stored cells ------------------------------------------------------------------------------------

const INTENTS = ['discovery', 'comparison', 'problem', 'price'];

/** Twelve prompts and a branded one, on every engine, with the rivals' strength varying by prompt. */
function weekInput(weekStart: string, extra: Partial<ProjectWeekInput> = {}): ProjectWeekInput {
  const prompts = new Map<string, PromptInfo>();
  times(12, (i) =>
    prompts.set(`p${String(i).padStart(2, '0')}`, {
      id: `p${String(i).padStart(2, '0')}`,
      intent: INTENTS[i % INTENTS.length] ?? 'discovery',
      language: 'en',
      branded: false,
    }),
  );
  prompts.set('branded', { id: 'branded', intent: 'brand', language: 'en', branded: true });
  const checks = [...prompts.keys()].map((prompt, p) => checkOf(prompt, weekStart, p));
  return {
    week: weekStart,
    clientBrandId: CLIENT,
    rivalBrandIds: [PIPELOOP, BRISKLY, SALESMINT],
    prompts,
    checks,
    history: [],
    noise: DEFAULT_NOISE,
    ...extra,
  };
}

function checkOf(prompt: string, day: string, seed: number, id = `${day}-${prompt}`): CheckInput {
  const run = (k: number, position: number): (number | null)[] =>
    [0, 1, 2].map((i) => (i < k ? position : null));
  return {
    id,
    prompt_id: prompt,
    checked_on: day,
    status: 'complete',
    answers: ENGINES.flatMap((engine, e) => {
      const shift = seed + e;
      if (shift % 11 === 10)
        return times(3, (i) => answer({ prompt_id: prompt, engine, run: i + 1, status: 'no_answer' }));
      return cellAnswers(
        engine,
        {
          [CLIENT]: run(shift % 4, 1 + (shift % 3)),
          [PIPELOOP]: run((shift * 2) % 5 > 3 ? 1 : 3, 2),
          [BRISKLY]: run(shift % 3, 3),
        },
        prompt,
      ).map((entry) => ({
        ...entry,
        citations: [
          cited('g2.com', { subtype: 'review_site' }),
          ...(shift % 2 ? [cited('pipeloop.com', { class: 'rival', brand_id: PIPELOOP })] : []),
          ...(entry.run === 1 ? [cited('youtube.com', { class: 'community' })] : []),
        ],
      }));
    }),
  };
}

/** The rows as the database returns them. */
const throughDatabase = (rows: readonly MetricRow[]): MetricRow[] =>
  rows.map((row) =>
    metricRowOf(
      JSON.parse(
        JSON.stringify(storedMetricValue({ workspace_id: 'w1', project_id: 'j1' }, row)),
      ) as ReturnType<typeof storedMetricValue>,
    ),
  );

const cellsOfRows = (rows: readonly MetricRow[]): StoredCell[] =>
  latestCells(rows.flatMap((row) => storedCellOf(row) ?? []));

describe('views from stored cells (F4-03 to F4-06, F4-09)', () => {
  const WEEK = '2026-12-07';
  const rows = throughDatabase(materialiseWeek(weekInput(WEEK)));
  const cells = cellsOfRows(rows);
  const headline = cells.filter((entry) => !entry.branded);

  it('reads every cell back as it was counted, branded ones marked', () => {
    expect(cells).toHaveLength(13 * 4);
    expect(headline).toHaveLength(12 * 4);
    const input = weekInput(WEEK);
    for (const stored of cells) {
      const check = input.checks.find((entry) => entry.id === stored.check_id);
      const fresh = cellOf(
        stored.prompt_id,
        stored.engine,
        check?.answers.filter((entry) => entry.engine === stored.engine) ?? [],
      );
      expect(stored).toMatchObject({ state: fresh.state, runs: fresh.runs, brands: fresh.brands });
    }
    // Only cells are read as cells.
    expect(rows.filter((row) => row.metric !== 'cell').map(storedCellOf)).not.toContainEqual(
      expect.anything(),
    );
  });

  it.each([null, ...ENGINES])('gives the week’s stored totals, for %s', (engine) => {
    const scoped = headline.filter((entry) => engine === null || entry.engine === engine);
    const stored = (metric: Parameters<typeof findMetric>[1]['metric'], brand_id: string | null) =>
      findMetric(rows, { week: WEEK, metric, brand_id, engine });
    expect(stored('client_labels', CLIENT)?.detail?.counts).toEqual(clientLabelCounts(scoped, CLIENT));
    expect(stored('open_questions', null)?.result.numerator).toBe(openQuestions(scoped).length);
    for (const rival of [PIPELOOP, BRISKLY, SALESMINT]) {
      const summary = rivalSummary(scoped, rival, CLIENT);
      const gaps = stored('gap_rate', rival);
      expect([gaps?.result.numerator, gaps?.result.denominator]).toEqual([
        summary.gaps.length,
        scoped.length,
      ]);
      expect(gaps?.detail).toEqual({ prompts: summary.gap_prompts, by_intent: summary.gaps_by_intent });
      const meeting = stored('head_to_head', rival);
      expect(meeting?.result.value).toBe(summary.head_to_head.value);
      expect(meeting?.result.state).toBe(summary.head_to_head.state);
      expect(meeting?.detail).toMatchObject({
        ...summary.record,
        source_types_behind_wins: { cells: summary.wins, total: summary.win_sources.total },
      });
    }
  });

  it('groups a rival’s gaps by engine and intent, and labels every checked cell', () => {
    const summary = rivalSummary(headline, PIPELOOP, CLIENT);
    expect(summary.gaps.length).toBeGreaterThan(5);
    const total = (counts: Readonly<Record<string, number>>) =>
      Object.values(counts).reduce((a, b) => a + b, 0);
    expect(total(summary.gaps_by_engine)).toBe(summary.gaps.length);
    expect(total(summary.gaps_by_intent)).toBe(summary.gaps.length);
    expect(summary.labels.they_win_you_absent).toBe(summary.gaps.length);
    expect(total(summary.labels)).toBe(headline.length);
    expect(summary.gap_prompts).toBe(new Set(summary.gaps.map((gap) => gap.prompt_id)).size);
  });

  it('puts the gaps where the rival is strongest first', () => {
    const gaps = rivalSummary(headline, PIPELOOP, CLIENT).gaps;
    const wins = gaps.map((gap) => winsCell(gap, PIPELOOP));
    expect(wins).toEqual([...wins].sort((a, b) => Number(b) - Number(a)));
    const strength = (gap: StoredCell) => gap.brands.find((brand) => brand.key === PIPELOOP)?.k ?? 0;
    const won = gaps.filter((gap) => winsCell(gap, PIPELOOP)).map(strength);
    expect(won).toEqual([...won].sort((a, b) => b - a));
  });

  it('sorts equal gaps by the source type most behind the rival’s wins', () => {
    const gap = (prompt_id: string, kind: SourceKind): StoredCell => ({
      ...cell({ [PIPELOOP]: [1, 1, 1] }),
      prompt_id,
      check_id: `c-${prompt_id}`,
      checked_on: WEEK,
      intent: 'discovery',
      language: 'en',
      branded: false,
      sources: [{ kind, brand_id: null, count: 3 }],
      basis: EMPTY_BASIS,
    });
    const list = [gap('a', 'news'), gap('b', 'review_site'), gap('c', 'review_site'), gap('d', 'youtube')];
    expect(rivalSummary(list, PIPELOOP, CLIENT).gaps.map((entry) => entry.prompt_id)).toEqual([
      'b',
      'c',
      'a',
      'd',
    ]);
  });

  it('gives the client’s labels, their shares and the cells without one, as the week stores them', () => {
    const summary = clientSummary(headline, CLIENT);
    expect(summary.counts).toEqual(clientLabelCounts(headline, CLIENT));
    expect(summary.labelled).toBe(headline.length);
    const strong = findMetric(rows, { week: WEEK, metric: 'client_labels', brand_id: CLIENT });
    expect(summary.shares.strong).toMatchObject({
      value: strong?.result.value,
      numerator: strong?.result.numerator,
      denominator: strong?.result.denominator,
    });
    const open = findMetric(rows, { week: WEEK, metric: 'open_questions' });
    expect(summary.shares.open.numerator).toBe(open?.result.numerator);
    // Open cells the engine gave no answer to are told apart; cells nobody could check carry no label.
    expect(summary.open_unanswered.no_answer).toBe(headline.filter((c) => c.state === 'no_answer').length);
    const [first, second, ...rest] = headline;
    const partly = clientSummary(
      [{ ...first!, state: 'not_checked' }, { ...second!, state: 'not_enough_runs' }, ...rest],
      CLIENT,
    );
    expect(partly.labelled).toBe(headline.length - 2);
    expect(partly.unlabelled).toEqual({ not_checked: 1, not_enough_runs: 1 });
    // Nothing checked: no share of anything, rather than 0%.
    expect(clientSummary([{ ...first!, state: 'not_checked' }], CLIENT).shares.missing.state).toBe(
      'not_checked',
    );
  });

  it('rests on the answers of its cells, counted once each (DR-02)', () => {
    const gap = findMetric(rows, { week: WEEK, metric: 'gap_rate', brand_id: PIPELOOP });
    const { runs, n_valid, n_requested, coverage, model_labels } = gap!.result;
    const basis = mergedBasis(headline.map((entry) => entry.basis));
    expect(basis).toMatchObject({ runs, n_valid, n_requested, model_labels });
    expect(basis.coverage).toBeCloseTo(coverage ?? Number.NaN, 12);
    expect(mergedBasis([])).toEqual(EMPTY_BASIS);
    // An engine's own cells rest on its own answers and labels.
    const gemini = headline.filter((entry) => entry.engine === 'gemini').map((entry) => entry.basis);
    expect(mergedBasis(gemini).model_labels.every((entry) => entry.engine === 'gemini')).toBe(true);
    const [waiting, failed] = [
      basisOf([answer({ run: 1, extraction: 'pending_llm' })]),
      basisOf([answer({ run: 1, extraction: 'llm_failed' }), answer({ run: 2 })]),
    ];
    expect(mergedBasis([waiting, failed])).toMatchObject({ n_requested: 3, pending: 1, llm_failed: 1 });
  });

  it('lists the cells of any label, the rival’s strongest first', () => {
    const summary = rivalSummary(headline, PIPELOOP, CLIENT);
    for (const label of RIVAL_LABELS)
      expect(cellsLabelled(headline, PIPELOOP, CLIENT, label)).toHaveLength(summary.labels[label]);
    expect(cellsLabelled(headline, PIPELOOP, CLIENT, 'they_win_you_absent')).toEqual(summary.gaps);
  });

  it('counts the latest check of each prompt that does not name the client (F4-01, F4-04)', () => {
    expect(countedCells(cellsOfRows(rows))).toEqual(headline);
    // Re-marked as branded between two checks of a week: the last non-branded one still counts.
    const [cellThen] = headline;
    const now = { ...cellThen!, check_id: 'later', checked_on: '2026-12-10', branded: true };
    expect(countedCells([cellThen!, now])).toEqual([cellThen]);
  });

  it('has a gap in every cell a rival holds when the client appears nowhere (F4-12)', () => {
    const nowhere = headline.map((entry) => ({
      ...entry,
      brands: entry.brands.filter((brand) => brand.key !== CLIENT),
    }));
    const counts = clientLabelCounts(nowhere, CLIENT);
    expect(counts.strong + counts.weak).toBe(0);
    const summary = rivalSummary(nowhere, PIPELOOP, CLIENT);
    expect(summary.gaps.length).toBe(
      nowhere.filter((entry) => (entry.brands.find((brand) => brand.key === PIPELOOP)?.k ?? 0) >= 2).length,
    );
    expect(summary.record.both).toBe(0);
    expect(summary.head_to_head.state).toBe('not_enough_mentions');
  });

  it('takes a prompt’s latest check, as the week’s totals do', () => {
    const input = weekInput(WEEK);
    const twice = throughDatabase(
      materialiseWeek({
        ...input,
        checks: [
          ...input.checks,
          checkOf('p00', '2026-12-09', 7),
          checkOf('p01', WEEK, 5, `${WEEK}-p01-again`),
        ],
      }),
    );
    const latest = cellsOfRows(twice).filter((entry) => !entry.branded);
    expect(latest).toHaveLength(12 * 4);
    expect(latest.find((entry) => entry.prompt_id === 'p00')?.checked_on).toBe('2026-12-09');
    expect(latest.find((entry) => entry.prompt_id === 'p01')?.check_id).toBe(`${WEEK}-p01-again`);
    expect(
      findMetric(twice, { week: WEEK, metric: 'client_labels', brand_id: CLIENT })?.detail?.counts,
    ).toEqual(clientLabelCounts(latest, CLIENT));
  });

  it('skips a stored cell it cannot read, rather than guessing', () => {
    const row = rows.find((entry) => entry.metric === 'cell');
    if (!row) throw new Error('no cell row');
    expect(storedCellOf({ ...row, engine: null })).toBeNull();
    expect(storedCellOf({ ...row, check_id: null })).toBeNull();
    const damaged = storedCellOf({
      ...row,
      detail: { runs: 'three', brands: [{ key: 1 }, null, 'x'], sources: [{ kind: 'magic', count: 2 }] },
    });
    expect(damaged).toMatchObject({ runs: 0, brands: [], sources: [] });
    expect(storedCellOf({ ...row, detail: null })).toMatchObject({ brands: [], sources: [] });
  });
});

// The new-brand queue -----------------------------------------------------------------------------

const newBrand = (name: string, over: Partial<MetricNewBrand> = {}): MetricNewBrand => ({
  key: `name:${name.toLowerCase()}`,
  name,
  seen_by: ['llm'],
  counts_for: null,
  ...over,
});

/** `total` answers over `prompts` prompts, the first `naming` of them using the name. */
function namingAnswers(naming: number, total: number, promptOf: (i: number) => string, name = 'Ledgerly') {
  return times(total, (i) =>
    answer({
      prompt_id: i < naming ? promptOf(i) : 'other',
      run: (i % 3) + 1,
      new_brands: i < naming ? [newBrand(name)] : [],
    }),
  );
}

describe('the new-brand queue’s counts (F4-07, F4-11)', () => {
  const only = (answers: readonly MetricAnswer[]) => newBrandCounts(answers).names[0];

  it('queues a name at 2% of valid answers, or in 3 prompts', () => {
    // 2 of 100 answers, one prompt: exactly 2%.
    expect(only(namingAnswers(2, 100, () => 'p1'))).toMatchObject({ answers: 2, prompts: 1, queued: true });
    expect(only(namingAnswers(2, 101, () => 'p1'))?.queued).toBe(false);
    // 3 of 300 is 1%, but over three prompts.
    expect(only(namingAnswers(3, 300, (i) => `p${i}`))).toMatchObject({ prompts: 3, queued: true });
    expect(only(namingAnswers(3, 300, (i) => `p${i % 2}`))?.queued).toBe(false);
  });

  it('counts a name once per valid answer, as most answers write it', () => {
    const counts = newBrandCounts([
      answer({ run: 1, new_brands: [newBrand('LEDGERLY'), newBrand('Ledgerly')] }),
      answer({ run: 2, new_brands: [newBrand('Ledgerly', { seen_by: ['chatgpt'] })] }),
      answer({ run: 3, prompt_id: 'p2', new_brands: [newBrand('Ledgerly')] }),
      answer({ run: 1, prompt_id: 'p3', status: 'no_answer', new_brands: [newBrand('Ledgerly')] }),
      answer({ run: 2, prompt_id: 'p3', extraction: 'pending_llm', new_brands: [newBrand('Ledgerly')] }),
    ]);
    expect(counts.valid).toBe(3);
    expect(counts.names).toEqual([
      {
        key: 'name:ledgerly',
        name: 'Ledgerly',
        answers: 3,
        prompts: 2,
        seen_by: ['chatgpt', 'llm'],
        counts_for: null,
        site: null,
        queued: true,
      },
    ]);
  });

  it('ranks by answers and then prompts, and keeps the brand a name counts for', () => {
    const answers = [
      ...times(4, (i) => answer({ prompt_id: 'p1', run: i, new_brands: [newBrand('Zentrail')] })),
      ...times(4, (i) => answer({ prompt_id: `q${i}`, run: 1, new_brands: [newBrand('Orbitly')] })),
      ...times(6, (i) =>
        answer({ prompt_id: 'p2', run: i, new_brands: [newBrand('PipeLoop CRM', { counts_for: PIPELOOP })] }),
      ),
    ];
    const names = newBrandCounts(answers).names;
    expect(names.map((name) => name.name)).toEqual(['PipeLoop CRM', 'Orbitly', 'Zentrail']);
    expect(names[0]?.counts_for).toBe(PIPELOOP);
  });

  it('finds the site a name goes by among the ones the week’s answers cite', () => {
    const hub = cited('saasreviewhub.com', { subtype: 'review_site' });
    const counts = newBrandCounts([
      answer({
        run: 1,
        new_brands: ['SaaS Review Hub', 'Ledgerly', 'monday.com', 'Freshsales', 'Zentrail'].map((name) =>
          newBrand(name),
        ),
        citations: [cited('ledgerly.co.in', { listicle: true }), cited('monday.com')],
      }),
      // Another answer cites the review site and a rival's second website.
      answer({
        run: 2,
        citations: [hub, hub, cited('freshsales.com', { class: 'rival', brand_id: PIPELOOP })],
      }),
      // A business profile is no website, and an answer that never came back cites nothing.
      answer({
        run: 3,
        citations: [{ ...cited('profile:zentrail'), kind: 'business_profile' }],
      }),
      answer({ prompt_id: 'p2', status: 'no_answer', citations: [cited('zentrail.com')] }),
    ]);
    expect(Object.fromEntries(counts.names.map((name) => [name.name, name.site]))).toEqual({
      'SaaS Review Hub': { site: 'saasreviewhub.com', kind: 'review_site', brand_id: null },
      // Its own blog may publish a ranked list, so the kind is a plain third party's.
      Ledgerly: { site: 'ledgerly.co.in', kind: 'other', brand_id: null },
      'monday.com': { site: 'monday.com', kind: 'other', brand_id: null },
      Freshsales: { site: 'freshsales.com', kind: 'rival', brand_id: PIPELOOP },
      Zentrail: null,
    });
  });

  it('counts the doubtful names apart, once per valid answer, with every brand they may be (F4-12)', () => {
    const loop = { key: 'name:loop', name: 'Loop', brand_id: PIPELOOP, reason: 'no_context_word' as const };
    const mint = { key: 'name:mint', name: 'Mint', reason: 'shared_alias' as const };
    const counts = newBrandCounts([
      answer({
        run: 1,
        review: [loop, loop, { ...mint, brand_id: BRISKLY }, { ...mint, brand_id: PIPELOOP }],
      }),
      answer({ run: 2, review: [loop] }),
      answer({ prompt_id: 'p2', review: [loop] }),
      answer({ prompt_id: 'p3', extraction: 'pending_llm', review: [loop] }),
    ]);
    expect(counts.names).toEqual([]);
    expect(counts.doubtful).toEqual([
      {
        key: 'name:loop',
        name: 'Loop',
        reason: 'no_context_word',
        brand_ids: [PIPELOOP],
        answers: 3,
        prompts: 2,
      },
      {
        key: 'name:mint',
        name: 'Mint',
        reason: 'shared_alias',
        brand_ids: [BRISKLY, PIPELOOP].sort(),
        answers: 1,
        prompts: 1,
      },
    ]);
  });

  it('stores the queued names and any at 1%, so a missing name was under 1% that week', () => {
    const answers = [
      ...namingAnswers(2, 200, () => 'p1', 'Ledgerly'),
      answer({ prompt_id: 'p9', new_brands: [newBrand('Fernway')] }),
    ];
    const counts = newBrandCounts(answers);
    expect(counts.names).toHaveLength(2);
    // Ledgerly: 2 of 201, just under 1%; Fernway: 1 of 201.
    expect(newBrandsToStore(counts)).toEqual([]);
    const more = newBrandCounts(answers.slice(0, 200));
    expect(newBrandsToStore(more).map((name) => name.name)).toEqual(['Ledgerly']);
  });

  it('keeps each week’s counts with the week, for the queue’s history and F7’s alert', () => {
    const base = weekInput('2026-12-07');
    const naming = (weekStart: string, share: number) => {
      const input = weekInput(weekStart);
      return throughDatabase(
        materialiseWeek({
          ...input,
          checks: input.checks.map((check, c) => ({
            ...check,
            answers: check.answers.map((entry) => ({
              ...entry,
              new_brands: c < share && entry.run === 1 ? [newBrand('Ledgerly')] : [],
            })),
          })),
        }),
      );
    };
    const lately = [...naming('2026-11-23', 0), ...naming('2026-11-30', 0)];
    const history = [...naming('2026-11-09', 0), ...naming('2026-11-16', 0), ...lately];
    const now = naming('2026-12-07', 6);
    const row = findMetric(now, { week: '2026-12-07', metric: 'new_brands' });
    expect(row?.result.value).toBe(1);
    const stored = row ? storedNewBrandCounts(row) : null;
    const ledgerly = stored?.names[0];
    expect(ledgerly).toMatchObject({ name: 'Ledgerly', prompts: 6, queued: true });
    // The branded prompt's answers are out of the base.
    expect(stored?.valid).toBe(findMetric(now, { week: '2026-12-07', metric: 'coverage' })?.result.n_valid);
    expect(stored?.valid).toBeLessThan(base.checks.length * 12);

    const shares = earlierShares([...history, ...now], '2026-12-07', 'name:ledgerly');
    expect(shares).toEqual([0, 0, 0, 0]);
    if (!ledgerly || !stored) throw new Error('no counts');
    const signal = { f: ledgerly.answers / stored.valid, ...ledgerly };
    expect(newRivalAlert(signal, shares)).toBe(true);
    // Nobody counted the two weeks before these, which is not the same as naming it in none: only after
    // 4 weeks under 1% is a name known to be new (F7-03).
    const young = earlierShares([...lately, ...now], '2026-12-07', 'name:ledgerly');
    expect(young).toEqual([null, null, 0, 0]);
    expect(newRivalAlert(signal, young)).toBe(false);
    // Named the week before too: not new.
    const before = earlierShares(
      [...history.filter((row) => row.week < '2026-11-30'), ...naming('2026-11-30', 6), ...now],
      '2026-12-07',
      'name:ledgerly',
    );
    expect(before.slice(0, 3)).toEqual([0, 0, 0]);
    expect(before.at(-1)).toBeGreaterThan(0.01);
    expect(newRivalAlert(signal, before)).toBe(false);
    // Nor is one that is still below the queue's bar this week.
    expect(newRivalAlert({ ...signal, queued: false }, shares)).toBe(false);
    // Weeks further back than the four are not looked at, and a paused week leaves its place empty.
    expect(
      earlierShares(
        [...naming('2026-11-02', 6), ...naming('2026-11-16', 6), ...naming('2026-11-30', 0), ...now],
        '2026-12-07',
        'name:ledgerly',
      ),
    ).toEqual([null, before.at(-1), null, 0]);
  });

  it('stores each name’s site and the doubtful names with the week, and reads older rows without them', () => {
    const input = weekInput('2026-12-07');
    const loop = { key: 'name:loop', name: 'Loop', brand_id: PIPELOOP, reason: 'no_context_word' as const };
    const rows = throughDatabase(
      materialiseWeek({
        ...input,
        checks: input.checks.map((check) => ({
          ...check,
          answers: check.answers.map((entry) => ({
            ...entry,
            new_brands: [newBrand('SaaSReviewHub')],
            citations: [...entry.citations, cited('saasreviewhub.com', { subtype: 'review_site' })],
            review: [loop],
          })),
        })),
      }),
    );
    const row = findMetric(rows, { week: '2026-12-07', metric: 'new_brands' });
    if (!row) throw new Error('no row');
    const stored = storedNewBrandCounts(row);
    expect(stored?.names[0]?.site).toEqual({
      site: 'saasreviewhub.com',
      kind: 'review_site',
      brand_id: null,
    });
    expect(stored?.doubtful).toMatchObject([
      { name: 'Loop', reason: 'no_context_word', brand_ids: [PIPELOOP], answers: stored?.valid },
    ]);

    const older = storedNewBrandCounts({
      ...row,
      detail: {
        names: [
          { key: 'name:orbitly', name: 'Orbitly', answers: 4, prompts: 3, seen_by: ['llm'], queued: true },
        ],
      },
    });
    expect(older).toMatchObject({ names: [{ name: 'Orbitly', site: null }], doubtful: [] });
    const damaged = storedNewBrandCounts({
      ...row,
      detail: {
        names: [
          {
            key: 'name:orbitly',
            name: 'Orbitly',
            answers: 4,
            prompts: 3,
            site: { site: 'orbitly.com', kind: 'a kind of tomorrow' },
          },
        ],
        doubtful: [{ ...loop, answers: 1, prompts: 1, reason: 'unknown' }, null, { name: 'Loop' }],
      },
    });
    expect(damaged).toMatchObject({ names: [{ site: null, seen_by: [], queued: false }], doubtful: [] });
  });

  it('reads "not checked" for a week with no valid answer', () => {
    const input = weekInput('2026-12-07');
    const none = materialiseWeek({
      ...input,
      checks: input.checks.map((check) => ({
        ...check,
        answers: check.answers.map((entry) => ({ ...entry, status: 'missing' as const })),
      })),
    });
    const row = findMetric(none, { week: '2026-12-07', metric: 'new_brands' });
    expect(row?.result.state).toBe('not_checked');
    expect(earlierShares(throughDatabase(none), '2026-12-14', 'name:ledgerly')).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('carries the extraction’s names, older rows without the brand they count for included', () => {
    const stored: StoredNewBrand[] = [
      { name: ' Ledgerly ', first_offset: 12, seen_by: ['llm', 'chatgpt'] },
      { name: 'PipeLoop CRM', first_offset: 40, seen_by: ['llm'], counts_for: PIPELOOP },
    ];
    const read = metricAnswerOf({
      prompt_id: 'p1',
      engine: 'chatgpt',
      run: 1,
      status: 'ok',
      model_label: 'gpt-6',
      extraction: { status: 'complete', brands: [], citations: [], new_brands: stored },
    });
    expect(read.new_brands?.map((brand) => [brand.key, brand.counts_for])).toEqual([
      ['name:ledgerly', null],
      ['name:pipeloop crm', PIPELOOP],
    ]);
  });
});
