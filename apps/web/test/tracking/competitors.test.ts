import {
  EMPTY_BASIS,
  clientSummary,
  numberValue,
  rivalSummary,
  type CellBrand,
  type Engine,
  type MetricBasis,
  type StoredCell,
} from '@cq/core';
import { describe, expect, it } from 'vitest';
import type { PromptRow, RivalChangeRow } from '../../lib/supabase/database';
import {
  answersWords,
  basisNotes,
  cellsInScope,
  cellsWords,
  changeMarks,
  changesOf,
  engineColumns,
  gapPoints,
  intentsIn,
  labelTiles,
  matrixRows,
  nothingCounted,
  presenceWords,
  recordWords,
  rivalCellLines,
  rivalLabelWords,
  rivalLines,
  sourcesWords,
  voiceWords,
  type MatrixRow,
} from '../../lib/tracking/competitors';
import type { CompetitorFilters } from '../../lib/tracking/filters';
import { promptHistories } from '../../lib/workspaces/projects';
import { BRISKLY, CORVANA, LAST_WEEK, PIPELOOP, SALESMINT, WEEK, rate, row, state } from './rows';

/*
 * Step 11's view functions (F4-01 to F4-06, F4-09, F4-12, F4-13): how a stored cell, a label, a
 * record and a rival-list change read on the screens. The numbers are the metric layer's own; the
 * pages' tests check section 5's fixture on the rendered screens.
 */

const CLIENT = { id: CORVANA, name: 'Corvana' };
const NAMES: Readonly<Record<string, string>> = {
  [CORVANA]: 'Corvana',
  [PIPELOOP]: 'PipeLoop',
  [BRISKLY]: 'Briskly',
  [SALESMINT]: 'Salesmint',
};
const ANY: CompetitorFilters = { week: null, engine: null, intent: null, label: null, versus: null };
const FULL: MetricBasis = {
  ...EMPTY_BASIS,
  runs: 3,
  n_valid: 3,
  n_requested: 3,
  coverage: 1,
  model_labels: [{ engine: 'chatgpt', label: 'gpt-6' }],
};

/** A brand in a cell: its id or, for one nobody tracks, its name; then its runs and its average place. */
type Named = readonly [who: string, k: number, position: number, weekMentions?: number];

function brandOf([who, k, average_position, week_mentions]: Named): CellBrand {
  const name = NAMES[who];
  return {
    key: name ? who : `name:${who.toLowerCase()}`,
    brand_id: name ? who : null,
    name: name ?? who,
    role: who === CORVANA ? 'client' : name ? 'rival' : 'unknown',
    k,
    average_position,
    ...(week_mentions === undefined ? {} : { week_mentions }),
  };
}

function cell(
  prompt: string,
  engine: Engine,
  brands: readonly Named[] = [],
  extra: Partial<StoredCell> = {},
): StoredCell {
  return {
    prompt_id: prompt,
    engine,
    state: null,
    runs: 3,
    brands: brands.map(brandOf),
    check_id: `check-${prompt}`,
    checked_on: WEEK,
    intent: 'discovery',
    language: 'en',
    branded: false,
    sources: [],
    basis: FULL,
    ...extra,
  };
}

function prompt(id: string, extra: Partial<PromptRow> = {}): PromptRow {
  return {
    id,
    workspace_id: 'w1',
    project_id: 'p1',
    text: `question ${id}`,
    intent: 'discovery',
    language: 'en',
    country: 'IN',
    schedule: 'weekly',
    priority_rank: null,
    status: 'active',
    is_branded: false,
    version: 1,
    supersedes_id: null,
    superseded_at: null,
    created_at: '2026-11-01T00:00:00Z',
    ...extra,
  };
}

const matrix = (
  cells: readonly StoredCell[],
  prompts: readonly PromptRow[],
  filters: Partial<CompetitorFilters> = {},
  latest = true,
): MatrixRow[] =>
  matrixRows({
    cells,
    prompts: promptHistories(prompts),
    client: CLIENT,
    filters: { ...ANY, ...filters },
    latest,
  });

describe('who wins each question (F4-06)', () => {
  it('names the winner and the runs that name the client', () => {
    const [first] = matrix(
      [
        cell('a', 'chatgpt', [
          [PIPELOOP, 3, 1.3],
          [BRISKLY, 1, 1],
          [CORVANA, 2, 2.5],
        ]),
      ],
      [prompt('a')],
    );
    expect(first).toMatchObject({ promptId: 'a', text: 'question a', branded: false, note: null });
    expect(first!.cells[0]).toEqual({
      engine: 'chatgpt',
      text: 'PipeLoop',
      detail: 'Corvana 2 of 3',
      label: 'weak',
      state: false,
      dim: false,
      checkId: 'check-a',
      title:
        'Weak: PipeLoop wins. Runs naming each brand: PipeLoop 3 of 3 at position 1.3; Briskly 1 of 3 at position 1.0 (sometimes); Corvana 2 of 3 at position 2.5.',
    });
  });

  it('never makes a brand in 1 of 3 runs the winner, however high it ranks (section 7)', () => {
    const [first] = matrix(
      [
        cell('a', 'gemini', [
          [PIPELOOP, 1, 1],
          [CORVANA, 1, 4],
        ]),
      ],
      [prompt('a')],
    );
    const nobody = first!.cells.find((each) => each.engine === 'gemini')!;
    expect(nobody).toMatchObject({ text: 'Nobody', detail: 'Corvana 1 of 3', label: 'open' });
    expect(nobody.title).toContain('Nobody wins.');
    expect(nobody.title).toContain('PipeLoop 1 of 3 at position 1.0 (sometimes)');
  });

  it('gives a tie to the higher share of voice, and shows an exact one as shared (F4-02)', () => {
    const [byWeek, shared] = matrix(
      [
        cell('a', 'chatgpt', [
          [PIPELOOP, 3, 2, 40],
          [BRISKLY, 3, 2, 60],
        ]),
        cell('b', 'chatgpt', [
          [PIPELOOP, 3, 2, 60],
          [BRISKLY, 3, 2, 60],
        ]),
      ],
      [prompt('a'), prompt('b', { created_at: '2026-11-01T00:00:01Z' })],
    );
    expect(byWeek!.cells[0]).toMatchObject({ text: 'Briskly', detail: 'Corvana 0 of 3', label: 'missing' });
    expect(shared!.cells[0]!.text).toMatch(/^(PipeLoop and Briskly|Briskly and PipeLoop)$/);
    expect(shared!.cells[0]).toMatchObject({ detail: 'tie · Corvana 0 of 3', label: 'missing' });
    expect(shared!.cells[0]!.title).toContain('share the win');
  });

  it('says a winner nobody tracks is not tracked', () => {
    const [first] = matrix([cell('a', 'chatgpt', [['Ledgerly', 2, 1.5]])], [prompt('a')]);
    expect(first!.cells[0]).toMatchObject({
      text: 'Ledgerly',
      detail: 'not tracked · Corvana 0 of 3',
      label: 'missing',
    });
    expect(first!.cells[0]!.title).toContain('Ledgerly 2 of 3 at position 1.5 (not tracked)');
  });

  it('shows each honest state in its own words, never a zero (SP-35)', () => {
    const [first] = matrix(
      [
        cell('a', 'chatgpt', [], { state: 'not_enough_runs', runs: 1 }),
        cell('a', 'gemini', [], { state: 'no_answer', runs: 0 }),
        cell('a', 'ai_overview', [], { state: 'no_ai_overview', runs: 0 }),
      ],
      [prompt('a')],
    );
    expect(first!.cells.map(({ text, detail, label, state: none }) => [text, detail, label, none])).toEqual([
      ['Not enough runs', null, null, true],
      ['No answer', null, 'open', true],
      ['No AI Overview', null, 'open', true],
      // The fourth engine was not asked in this check.
      ['Not checked', null, null, true],
    ]);
    expect(first!.cells[2]!.checkId).toBe('check-a');
    expect(first!.cells[3]!.checkId).toBeNull();
  });

  it('marks branded prompts and keeps their winner (F4-04)', () => {
    const cells = [cell('b', 'chatgpt', [[CORVANA, 3, 1]], { branded: true, intent: 'brand' })];
    const prompts = [prompt('b', { is_branded: true, intent: 'brand' })];
    const [branded] = matrix(cells, prompts);
    expect(branded).toMatchObject({ branded: true });
    expect(branded!.cells[0]).toMatchObject({ text: 'Corvana', label: 'strong' });
    expect(branded!.cells[0]!.title).toMatch(/^Not counted: Corvana wins\./);
    // A label's cells are the counted ones, so a branded row never answers for it.
    expect(matrix(cells, prompts, { label: 'strong' })).toEqual([]);
  });

  it('reads the latest check of a prompt asked daily, and what was branded then', () => {
    const cells = [
      cell('d', 'chatgpt', [[PIPELOOP, 3, 1]], { check_id: 'monday', checked_on: '2026-11-30' }),
      cell('d', 'chatgpt', [[CORVANA, 3, 1]], { check_id: 'tuesday', checked_on: '2026-12-01' }),
      cell('n', 'chatgpt', [[PIPELOOP, 3, 1]]),
    ];
    const rows = matrix(cells, [
      prompt('d', { schedule: 'daily' }),
      // An alias added since makes the prompt branded from its next check (F2-04).
      prompt('n', { is_branded: true, created_at: '2026-11-01T00:00:01Z' }),
    ]);
    expect(rows[0]!.cells[0]).toMatchObject({ text: 'Corvana', checkId: 'tuesday' });
    expect(rows[1]).toMatchObject({ promptId: 'n', branded: false });
  });

  it('keeps an edited or paused prompt’s week, so the rows add up to the counts', () => {
    const cells = [cell('old', 'chatgpt', [[PIPELOOP, 3, 1]]), cell('off', 'chatgpt', [[BRISKLY, 3, 1]])];
    const prompts = [
      prompt('old', { superseded_at: '2026-12-02T00:00:00Z' }),
      prompt('new', { supersedes_id: 'old', version: 2, created_at: '2026-12-02T00:00:00Z' }),
      prompt('off', { status: 'paused', created_at: '2026-11-02T00:00:00Z' }),
      prompt('gone', { status: 'paused', created_at: '2026-11-03T00:00:00Z' }),
    ];
    expect(
      matrix(cells, prompts).map(({ promptId, note, cells: [first] }) => [promptId, note, first!.text]),
    ).toEqual([
      ['new', null, 'Queued'],
      ['old', 'Edited since', 'PipeLoop'],
      ['off', 'Paused', 'Briskly'],
    ]);
    // An earlier week has nothing queued.
    expect(matrix(cells, prompts, {}, false).map((each) => each.promptId)).toEqual(['old', 'off']);
  });

  it('filters by engine and by the intent of that week', () => {
    const cells = [
      cell('a', 'chatgpt', [[PIPELOOP, 3, 1]], { intent: 'price' }),
      cell('a', 'gemini', [[BRISKLY, 3, 1]], { intent: 'price' }),
      cell('b', 'gemini', [[CORVANA, 3, 1]]),
    ];
    // The prompt's intent has changed since: the week keeps the one it was counted under.
    const prompts = [prompt('a', { intent: 'problem' }), prompt('b', { created_at: '2026-11-02T00:00:00Z' })];
    expect(
      matrix(cells, prompts, { engine: 'gemini' }).map((each) => each.cells.map((one) => one.text)),
    ).toEqual([['Briskly'], ['Corvana']]);
    expect(matrix(cells, prompts, { intent: 'price' }).map((each) => each.promptId)).toEqual(['a']);
    expect(matrix(cells, prompts, { intent: 'problem' })).toEqual([]);
    // Checked this week, only not on this engine: that is not the same as waiting for its first check.
    expect(
      matrix(cells, prompts, { engine: 'chatgpt' }).map((each) => each.cells.map((one) => one.text)),
    ).toEqual([['PipeLoop'], ['Not checked']]);
  });

  it('shows the questions with a label’s cells, the other cells dimmed', () => {
    const cells = [
      cell('a', 'chatgpt', [[PIPELOOP, 3, 1]]),
      cell('a', 'gemini', []),
      cell('b', 'chatgpt', [[CORVANA, 3, 1]]),
    ];
    const prompts = [prompt('a'), prompt('b', { created_at: '2026-11-02T00:00:00Z' }), prompt('new')];
    const rows = matrix(cells, prompts, { label: 'open' });
    expect(rows.map((each) => each.promptId)).toEqual(['a']);
    expect(rows[0]!.cells.map(({ text, dim }) => [text, dim])).toEqual([
      ['PipeLoop', true],
      ['Nobody', false],
      ['Not checked', true],
      ['Not checked', true],
    ]);
  });
});

describe('the client’s labels (F4-04)', () => {
  const summary = clientSummary(
    [
      cell('a', 'chatgpt', [[PIPELOOP, 3, 1]]),
      cell('b', 'chatgpt', [
        [PIPELOOP, 3, 1],
        [CORVANA, 1, 3],
      ]),
      cell('c', 'chatgpt', [[CORVANA, 2, 1]]),
      cell('d', 'chatgpt', []),
      cell('e', 'ai_overview', [], { state: 'no_ai_overview' }),
      cell('f', 'chatgpt', [], { state: 'not_enough_runs' }),
      cell('g', 'chatgpt', [], { state: 'not_checked' }),
      cell('h', 'chatgpt', [], { state: 'not_checked' }),
    ],
    CORVANA,
  );

  it('counts each with its share of the labelled cells, what to work on first', () => {
    expect(labelTiles(summary, 'Corvana')).toEqual([
      {
        label: 'missing',
        name: 'Missing',
        count: 1,
        about: 'Another brand wins; Corvana is named in no run',
        share: '20% of 5 cells',
      },
      {
        label: 'weak',
        name: 'Weak',
        count: 1,
        about: 'Another brand wins; Corvana is named in 1 to 3 runs',
        share: '20% of 5 cells',
      },
      { label: 'strong', name: 'Strong', count: 1, about: 'Corvana wins', share: '20% of 5 cells' },
      {
        label: 'open',
        name: 'Open',
        count: 2,
        about: 'Nobody wins: the cheapest questions to win',
        share: '40% of 5 cells',
      },
    ]);
    const none = labelTiles(clientSummary([], CORVANA), 'Corvana');
    expect(none.map((tile) => tile.share)).toEqual([null, null, null, null]);
  });

  it('says what the counts rest on and what they leave out (DR-02, SP-35)', () => {
    const basis = { ...FULL, n_valid: 18, n_requested: 24, coverage: 0.75 };
    expect(basisNotes(summary, basis, 'Corvana')).toEqual([
      '18 valid answers of 24, coverage 75%: 3 runs for each cell.',
      'Weak cells are where engines already name Corvana but rank another brand higher: the closest to win.',
      '1 of the open cells shows no AI Overview, so nobody can win it yet.',
      '3 cells have no label (1 with fewer than 2 valid runs and 2 not checked).',
    ]);
    const unread = clientSummary([cell('a', 'gemini', [], { state: 'no_answer' })], CORVANA);
    expect(
      basisNotes(unread, { ...FULL, coverage: null, pending: 1, llm_unavailable: 2 }, 'Corvana'),
    ).toEqual([
      '3 valid answers of 3: 3 runs for each cell.',
      '1 of the open cells got no answer.',
      '1 answer is still being read and counts once it is.',
      '2 answers were matched by name alone, without the model, so a brand you don’t track may be missing from them.',
    ]);
  });

  it('says what the cells are: prompts × engines, or their number when some were not asked', () => {
    const all = (['chatgpt', 'gemini', 'ai_overview', 'ai_mode'] as const).flatMap((engine) => [
      cell('a', engine),
      cell('b', engine, [], { intent: 'price' }),
    ]);
    expect(cellsWords(all, ANY)).toBe('2 non-branded prompts × 4 engines = 8 cells');
    expect(cellsWords(cellsInScope(all, { ...ANY, engine: 'ai_mode' }), { ...ANY, engine: 'ai_mode' })).toBe(
      '2 non-branded prompts on AI Mode = 2 cells',
    );
    expect(cellsWords(cellsInScope(all, { ...ANY, intent: 'price' }), { ...ANY, intent: 'price' })).toBe(
      '1 non-branded price prompt × 4 engines = 4 cells',
    );
    expect(cellsWords(all.slice(1), ANY)).toBe('2 non-branded prompts, 7 cells');
  });

  it('says why there is nothing to count, rather than showing zeros (SP-35)', () => {
    const plain = cell('a', 'chatgpt', [], { intent: 'price' });
    const named = cell('b', 'chatgpt', [[CORVANA, 3, 1]], { branded: true, intent: 'brand' });
    expect(nothingCounted([plain, named], ANY)).toBeNull();
    expect(nothingCounted([named], ANY)).toMatch(/^Every prompt names the client/);
    for (const filters of [{ intent: 'brand' as const }, { engine: 'gemini' as const }])
      expect(nothingCounted([plain, named], { ...ANY, ...filters })).toMatch(
        /^No non-branded prompt was checked here in this week/,
      );
    expect(nothingCounted([], ANY)).toMatch(/^No non-branded prompt was checked here/);
  });

  it('gives each engine its model labels and answers (SP-36)', () => {
    const cells = [
      cell('a', 'chatgpt'),
      cell('b', 'chatgpt', [], {
        basis: { ...FULL, n_valid: 2, model_labels: [{ engine: 'chatgpt', label: 'gpt-6.1' }] },
      }),
      cell('a', 'ai_mode', [], { basis: { ...FULL, model_labels: [{ engine: 'ai_mode', label: null }] } }),
    ];
    expect(engineColumns(cells, ['chatgpt', 'ai_mode', 'gemini'])).toEqual([
      { engine: 'chatgpt', models: 'gpt-6 and gpt-6.1', answers: '5 of 6 answers' },
      { engine: 'ai_mode', models: 'No model label disclosed', answers: '3 of 3 answers' },
      { engine: 'gemini', models: null, answers: 'Not checked' },
    ]);
  });

  it('offers the intents counted cells have, never the branded prompts’ own', () => {
    expect(
      intentsIn([
        cell('a', 'chatgpt', [], { intent: 'price' }),
        cell('b', 'chatgpt', [], { intent: 'discovery' }),
        cell('c', 'chatgpt', [], { intent: 'brand', branded: true }),
      ]),
    ).toEqual(['discovery', 'price']);
  });
});

describe('each rival against the client (F4-05)', () => {
  it('names whoever ranks higher, and says when the two are level or never meet', () => {
    const words = (rival_higher: number, client_higher: number, level: number) =>
      recordWords(
        { both: rival_higher + client_higher + level, rival_higher, client_higher, level },
        'PipeLoop',
        'Corvana',
      );
    expect(words(17, 7, 0)).toEqual({ lead: 'PipeLoop ahead in', count: 17, both: 24, rest: 'Corvana in 7' });
    expect(words(7, 11, 1)).toEqual({
      lead: 'Corvana ahead in',
      count: 11,
      both: 19,
      rest: 'PipeLoop in 7, level in 1',
    });
    expect(words(4, 0, 2)).toEqual({ lead: 'PipeLoop ahead in', count: 4, both: 6, rest: 'Level in 2' });
    expect(words(4, 0, 0)).toEqual({ lead: 'PipeLoop ahead in', count: 4, both: 4, rest: null });
    expect(words(5, 5, 1)).toEqual({ lead: 'Each ahead in', count: 5, both: 11, rest: 'Level in 1' });
    expect(words(0, 0, 3)).toEqual({ lead: 'Level in', count: 3, both: 3, rest: null });
    expect(words(0, 0, 0)).toBeNull();
  });

  it('names the leading source types behind its wins, or every one', () => {
    const cells = [
      cell('a', 'chatgpt', [[PIPELOOP, 3, 1]], {
        sources: [
          { kind: 'review_site', brand_id: null, count: 12 },
          { kind: 'rival', brand_id: PIPELOOP, count: 6 },
          { kind: 'reddit', brand_id: null, count: 1 },
          { kind: 'news', brand_id: null, count: 1 },
        ],
      }),
      cell('b', 'chatgpt', [[BRISKLY, 3, 1]], { sources: [{ kind: 'news', brand_id: null, count: 9 }] }),
    ];
    const pipeloop = rivalSummary(cells, PIPELOOP, CORVANA);
    expect(sourcesWords(pipeloop)).toEqual({
      text: 'Review sites 60%, own site 30%',
      basis: '20 citations in the 1 cell it wins',
    });
    expect(sourcesWords(pipeloop, true).text).toBe('Review sites 60%, own site 30%, news 5%, Reddit 5%');
    expect(sourcesWords(rivalSummary(cells, SALESMINT, CORVANA))).toEqual({
      text: 'No win yet',
      basis: null,
    });
    const silent = rivalSummary([cell('a', 'chatgpt', [[PIPELOOP, 3, 1]])], PIPELOOP, CORVANA);
    expect(sourcesWords(silent)).toEqual({ text: 'No sources shown', basis: 'in the 1 cell it wins' });
  });

  it('lists the rival with the most gaps first, and a rival just added as pending', () => {
    const cells = [
      cell('a', 'chatgpt', [[BRISKLY, 3, 1]]),
      cell('b', 'chatgpt', [[BRISKLY, 3, 1]]),
      cell('c', 'chatgpt', [
        [PIPELOOP, 2, 1],
        [CORVANA, 2, 2],
      ]),
      cell('d', 'chatgpt', []),
    ];
    const line = (id: string, pending = false) => ({
      id,
      name: NAMES[id]!,
      sites: ['example.com'],
      summary: rivalSummary(cells, id, CORVANA),
      pending,
    });
    const lines = rivalLines([line(SALESMINT, true), line(PIPELOOP), line(BRISKLY)], 'Corvana');
    expect(
      lines.map(({ name, gaps, prompts, gapRate, pending }) => [name, gaps, prompts, gapRate, pending]),
    ).toEqual([
      ['Briskly', 2, 2, '50%', false],
      ['PipeLoop', 0, 0, '0%', false],
      ['Salesmint', 0, 0, '0%', true],
    ]);
    expect(lines[0]!.record).toBeNull();
    expect(lines[1]!.record).toMatchObject({ lead: 'PipeLoop ahead in', count: 1, both: 1 });
  });

  it('says why “they rank higher” counts more cells than the head-to-head', () => {
    const once = cell('a', 'chatgpt', [
      [PIPELOOP, 3, 1],
      [CORVANA, 1, 2],
    ]);
    const twice = cell('b', 'chatgpt', [
      [PIPELOOP, 3, 1],
      [CORVANA, 2, 2],
    ]);
    const words = (cells: StoredCell[]) =>
      rivalLabelWords('they_rank_higher', rivalSummary(cells, PIPELOOP, CORVANA), 'PipeLoop', 'Corvana');
    expect(words([twice])).toBe('Both are named, and PipeLoop ranks above Corvana or is named in more runs.');
    expect(words([once, twice])).toBe(
      'Both are named, and PipeLoop ranks above Corvana or is named in more runs. 1 of them names Corvana in only 1 run, so the head-to-head leaves it out.',
    );
    expect(words([once, { ...once, prompt_id: 'c' }])).toContain(
      '2 of them name Corvana in only 1 run, so the head-to-head leaves them out.',
    );
    expect(rivalLabelWords('sometimes', rivalSummary([once], PIPELOOP, CORVANA), 'PipeLoop', 'Corvana')).toBe(
      'PipeLoop is named in 1 of 3 runs: “sometimes”, never a win.',
    );
  });

  it('words a brand’s runs in a cell', () => {
    const won = cell('a', 'chatgpt', [
      [PIPELOOP, 3, 1],
      [CORVANA, 1, 2],
      [BRISKLY, 2, 3],
    ]);
    expect(presenceWords(won, PIPELOOP)).toBe('3 of 3 runs · wins');
    expect(presenceWords(won, CORVANA)).toBe('1 of 3 runs · sometimes');
    expect(presenceWords(won, BRISKLY)).toBe('2 of 3 runs');
    expect(presenceWords(won, SALESMINT)).toBe('Not named');
    const tie = cell(
      'a',
      'chatgpt',
      [
        [PIPELOOP, 2, 1, 5],
        [BRISKLY, 2, 1, 5],
      ],
      { runs: 2 },
    );
    expect(presenceWords(tie, PIPELOOP)).toBe('2 of 2 runs · shares the win');
    expect(presenceWords(cell('a', 'ai_overview', [], { state: 'no_ai_overview' }), PIPELOOP)).toBe(
      'No AI Overview',
    );
  });

  it('lists its cells with who wins them instead and what their answers cite most', () => {
    const cells = [
      cell('a', 'chatgpt', [[PIPELOOP, 3, 1]], {
        sources: [
          { kind: 'review_site', brand_id: null, count: 3 },
          { kind: 'news', brand_id: null, count: 2 },
        ],
      }),
      cell(
        'b',
        'gemini',
        [
          ['Ledgerly', 3, 1],
          [PIPELOOP, 2, 2],
        ],
        { language: 'hi' },
      ),
    ];
    const prompts = new Map([['a', { text: 'best CRM', language: 'en' as const }]]);
    expect(rivalCellLines(cells, PIPELOOP, CORVANA, (id) => prompts.get(id))).toEqual([
      {
        checkId: 'check-a',
        engine: 'chatgpt',
        text: 'best CRM',
        language: 'en',
        rival: '3 of 3 runs · wins',
        client: 'Not named',
        winner: null,
        sources: 'Review sites (3 of 5)',
      },
      {
        checkId: 'check-b',
        engine: 'gemini',
        text: 'A prompt',
        language: 'en',
        rival: '2 of 3 runs',
        client: 'Not named',
        winner: 'Ledgerly wins',
        sources: 'No sources shown',
      },
    ]);
  });

  it('gives a share of voice its range, or says why there is none', () => {
    expect(voiceWords(row('share_of_voice', rate(220, 789, { range: [0.26, 0.296] })))).toBe(
      '27.9% (runs 26.0% to 29.6%)',
    );
    expect(voiceWords(row('share_of_voice', rate(1, 4)))).toBe('25.0%');
    expect(voiceWords(row('share_of_voice', state('not_enough_mentions')))).toBe('Not enough mentions');
    expect(voiceWords(undefined)).toBe('not checked');
  });
});

describe('a rival’s history (F4-09)', () => {
  it('draws the stored gap rate, a week without one as not checked', () => {
    const rows = [
      row('gap_rate', rate(23, 100), { brand_id: PIPELOOP }),
      row('gap_rate', state('no_non_branded_prompts'), { brand_id: PIPELOOP, week: LAST_WEEK }),
      row('mention_rate', numberValue({ value: 0.5 }), { week: '2026-11-16' }),
    ];
    const points = gapPoints(rows, [WEEK, LAST_WEEK, '2026-11-16']);
    expect(points.map(({ week, value, text, range }) => [week, value, text, range])).toEqual([
      ['2026-11-16', null, 'Not checked', null],
      [LAST_WEEK, null, 'No non-branded prompts', null],
      [WEEK, 0.23, '23.0%', '23 of 100 cells'],
    ]);
  });

  it('marks the days the list changed, with a letter for a week on the trend', () => {
    const change = (id: number, name: string, what: 'added' | 'removed', at: string): RivalChangeRow => ({
      id,
      workspace_id: 'w1',
      project_id: 'p1',
      name,
      change: what,
      changed_at: at,
    });
    const changes = [
      change(3, 'Briskly', 'added', '2026-12-02T23:30:00+00:00'),
      change(2, 'Salesmint', 'removed', '2026-11-25T10:00:00+00:00'),
      change(1, 'salesmint', 'added', '2026-10-01T10:00:00+00:00'),
    ];
    expect(changeMarks(changes, [LAST_WEEK, WEEK])).toEqual([
      { letter: 'B', week: WEEK, on: '2026-12-02', text: 'Briskly added as a rival' },
      { letter: 'A', week: LAST_WEEK, on: '2026-11-25', text: 'Salesmint removed' },
      { letter: null, week: '2026-09-28', on: '2026-10-01', text: 'salesmint added as a rival' },
    ]);
    expect(changesOf(changes, 'Salesmint').map((each) => each.id)).toEqual([2, 1]);
  });

  it('says what the numbers rest on', () => {
    expect(answersWords({ ...FULL, n_valid: 1294, n_requested: 1300, coverage: 0.995 })).toBe(
      '1,294 valid answers of 1,300, coverage 100%: 3 runs for each cell.',
    );
  });
});
