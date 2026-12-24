import {
  CLIENT_LABEL_NAMES,
  ENGINES,
  ENGINE_LABELS,
  METRIC_STATE_LABELS,
  RUNS_PER_CHECK,
  WIN_SOURCE_LABELS,
  brandInCell,
  clientLabel,
  countedCells,
  formatCount,
  formatMetric,
  formatPercent,
  formatRange,
  formatValue,
  isWinPresence,
  latestCells,
  leadingSources,
  mergedBasis,
  sourcesFor,
  winnerOf,
  winsCell,
  type CellBrand,
  type ClientLabel,
  type ClientSummary,
  type Engine,
  type HeadToHeadRecord,
  type Language,
  type MetricBasis,
  type MetricRow,
  type MetricState,
  type RivalLabel,
  type RivalSummary,
  type StoredCell,
  type WinSources,
} from '@cq/core';
import type { PromptIntent, PromptRow, RivalChangeRow } from '../supabase/database';
import { INTENTS, INTENT_LABELS, weekOf, type CompetitorFilters } from './filters';
import { listed } from './overview';
import { ALL_BRANDED_WORDS } from './prompts';

/*
 * Competitor gaps in words (F4; step 11 section 4.2): pure functions over the metric layer's stored
 * cells, so the screens and their tests agree. Every count and share comes from packages/core
 * (SP-34); what has no value says why (SP-35), and each number says what it rests on (DR-02).
 */

export interface ClientRef {
  readonly id: string;
  readonly name: string;
}

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${formatCount(count)} ${count === 1 ? one : many}`;

const capitalised = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The cells of the engine and the intent chosen; every cell without a choice. */
export const cellsInScope = (
  cells: readonly StoredCell[],
  { engine, intent }: Pick<CompetitorFilters, 'engine' | 'intent'>,
): StoredCell[] =>
  cells.filter(
    (cell) => (engine === null || cell.engine === engine) && (intent === null || cell.intent === intent),
  );

export const enginesShown = ({ engine }: Pick<CompetitorFilters, 'engine'>): readonly Engine[] =>
  engine === null ? ENGINES : [engine];

/** The intents worth offering: those of the cells that count, so never the branded prompts' own. */
export function intentsIn(cells: readonly StoredCell[]): PromptIntent[] {
  const asked = new Set(countedCells(cells).map((cell) => cell.intent));
  return INTENTS.filter((intent) => asked.has(intent));
}

// The client's labels ------------------------------------------------------------------------------

export interface LabelTile {
  readonly label: ClientLabel;
  readonly name: string;
  readonly count: number;
  /** "Another brand wins; Corvana is named in no run". */
  readonly about: string;
  /** "42% of 100 cells"; null when no cell has a label. */
  readonly share: string | null;
}

/** The order the prototype shows them in: what to work on first. */
const TILE_ORDER: readonly ClientLabel[] = ['missing', 'weak', 'strong', 'open'];

const ABOUT_LABEL: Readonly<Record<ClientLabel, (client: string) => string>> = {
  missing: (client) => `Another brand wins; ${client} is named in no run`,
  weak: (client) => `Another brand wins; ${client} is named in 1 to 3 runs`,
  strong: (client) => `${client} wins`,
  open: () => 'Nobody wins: the cheapest questions to win',
};

export function labelTiles(summary: ClientSummary, clientName: string): LabelTile[] {
  return TILE_ORDER.map((label) => ({
    label,
    name: CLIENT_LABEL_NAMES[label],
    count: summary.counts[label],
    about: ABOUT_LABEL[label](clientName),
    share:
      summary.labelled === 0
        ? null
        : `${formatMetric('client_labels', summary.shares[label], 0)} of ${plural(summary.labelled, 'cell')}`,
  }));
}

/**
 * Why there is nothing to count among a week's cells, or null when there is: every prompt names the
 * client, or the filters leave none that does not (SP-35: words, not zeros).
 */
export function nothingCounted(
  cells: readonly StoredCell[],
  filters: Pick<CompetitorFilters, 'engine' | 'intent'>,
): string | null {
  if (countedCells(cellsInScope(cells, filters)).length > 0) return null;
  if (cells.length > 0 && cells.every((cell) => cell.branded)) return ALL_BRANDED_WORDS;
  return 'No non-branded prompt was checked here in this week, so there is nothing to count. Change the filters to see more.';
}

/** What the counts are out of: "25 non-branded prompts × 4 engines = 100 cells". */
export function cellsWords(
  cells: readonly StoredCell[],
  filters: Pick<CompetitorFilters, 'engine' | 'intent'>,
): string {
  const prompts = new Set(cells.map((cell) => cell.prompt_id)).size;
  const kind = filters.intent ? `${INTENT_LABELS[filters.intent].toLowerCase()} ` : '';
  const asked = plural(prompts, `non-branded ${kind}prompt`);
  const total = plural(cells.length, 'cell');
  const engines = enginesShown(filters);
  // Not every prompt was asked on every engine: the product would not be the count.
  if (prompts * engines.length !== cells.length) return `${asked}, ${total}`;
  return filters.engine
    ? `${asked} on ${ENGINE_LABELS[filters.engine]} = ${total}`
    : `${asked} × ${engines.length} engines = ${total}`;
}

/** What the counts rest on (DR-02): "294 valid answers of 300, coverage 98%: 3 runs for each cell." */
export const answersWords = (basis: MetricBasis): string =>
  `${formatCount(basis.n_valid)} valid answers of ${formatCount(basis.n_requested)}${
    basis.coverage === null ? '' : `, coverage ${formatPercent(basis.coverage, 0)}`
  }: ${RUNS_PER_CHECK} runs for each cell.`;

/** Why a cell has no label, after its count: "3 not checked and 1 with fewer than 2 valid runs". */
const WITHOUT_LABEL: Readonly<Partial<Record<MetricState, string>>> = {
  not_checked: 'not checked',
  not_enough_runs: 'with fewer than 2 valid runs',
};

const stateList = (states: Readonly<Partial<Record<MetricState, number>>>): string =>
  listed(
    (Object.entries(states) as [MetricState, number][]).map(
      ([state, count]) =>
        `${formatCount(count)} ${WITHOUT_LABEL[state] ?? METRIC_STATE_LABELS[state].toLowerCase()}`,
    ),
  );

/**
 * What the counts rest on and what they leave out, one sentence each: the answers (DR-02), the cells
 * without a label, the open ones no brand could win, and answers read without the model.
 */
export function basisNotes(summary: ClientSummary, basis: MetricBasis, clientName: string): string[] {
  const notes = [answersWords(basis)];
  if (summary.counts.weak > 0)
    notes.push(
      `Weak cells are where engines already name ${clientName} but rank another brand higher: the closest to win.`,
    );
  const overviews = summary.open_unanswered.no_ai_overview ?? 0;
  const silent = summary.open_unanswered.no_answer ?? 0;
  if (overviews > 0)
    notes.push(
      `${formatCount(overviews)} of the open cells ${overviews === 1 ? 'shows' : 'show'} no AI Overview, so nobody can win ${overviews === 1 ? 'it' : 'them'} yet.`,
    );
  if (silent > 0)
    notes.push(`${formatCount(silent)} of the open cells ${silent === 1 ? 'got' : 'have'} no answer.`);
  const without = Object.values(summary.unlabelled).reduce((total, count) => total + count, 0);
  if (without > 0)
    notes.push(
      `${plural(without, 'cell')} ${without === 1 ? 'has' : 'have'} no label (${stateList(summary.unlabelled)}).`,
    );
  if (basis.pending > 0)
    notes.push(
      `${plural(basis.pending, 'answer')} ${basis.pending === 1 ? 'is' : 'are'} still being read and ${basis.pending === 1 ? 'counts' : 'count'} once ${basis.pending === 1 ? 'it is' : 'they are'}.`,
    );
  const byNameAlone = basis.llm_failed + basis.llm_unavailable;
  if (byNameAlone > 0)
    notes.push(
      `${plural(byNameAlone, 'answer')} ${byNameAlone === 1 ? 'was' : 'were'} matched by name alone, without the model, so a brand you don’t track may be missing from ${byNameAlone === 1 ? 'it' : 'them'}.`,
    );
  return notes;
}

export interface EngineColumn {
  readonly engine: Engine;
  /** The model labels its answers carry (SP-36), or that it discloses none; null when it gave none. */
  readonly models: string | null;
  /** "72 of 75 answers", or "Not checked" when no prompt here was asked on it. */
  readonly answers: string;
}

export function engineColumns(cells: readonly StoredCell[], engines: readonly Engine[]): EngineColumn[] {
  return engines.map((engine) => {
    const basis = mergedBasis(cells.filter((cell) => cell.engine === engine).map((cell) => cell.basis));
    if (basis.n_requested === 0) return { engine, models: null, answers: METRIC_STATE_LABELS.not_checked };
    const labels = basis.model_labels.flatMap((entry) => entry.label ?? []);
    return {
      engine,
      models: labels.length > 0 ? listed(labels) : basis.n_valid > 0 ? 'No model label disclosed' : null,
      answers: `${formatCount(basis.n_valid)} of ${plural(basis.n_requested, 'answer')}`,
    };
  });
}

// The matrix ---------------------------------------------------------------------------------------

export interface MatrixCell {
  readonly engine: Engine;
  /** Who wins it, "Nobody", or why nobody can: "No AI Overview", "Not enough runs". */
  readonly text: string;
  /** "Corvana 2 of 3"; null where there is nothing to count. */
  readonly detail: string | null;
  /** Null for a cell nobody could check or with too few runs. A branded cell has one too, uncounted. */
  readonly label: ClientLabel | null;
  /** The engine showed nothing to win, or the cell is not checked. */
  readonly state: boolean;
  /** Outside the label chosen. */
  readonly dim: boolean;
  /** The check whose three answers the cell opens. */
  readonly checkId: string | null;
  /** Every brand the answers name, with its runs and its place. */
  readonly title: string;
}

export interface MatrixRow {
  readonly promptId: string;
  readonly text: string;
  readonly language: Language;
  readonly branded: boolean;
  /** Counted this week and no longer asked in these words: "Edited since", "Paused". */
  readonly note: string | null;
  readonly cells: readonly MatrixCell[];
}

const STATE_TITLES: Readonly<Partial<Record<MetricState, string>>> = {
  no_ai_overview: 'Google showed no AI Overview for this question, so nobody can win it.',
  no_answer: 'The engine gave this question no answer, so nobody can win it.',
  not_enough_runs: 'Fewer than 2 of the 3 runs gave an answer, so the cell has no winner and no label.',
  not_checked: 'Not checked, so the cell has no winner and no label.',
};

/** Brands named in a cell's title; the answers behind it name them all. */
const TITLE_BRANDS = 6;

const titleOf = (brand: CellBrand, runs: number): string => {
  const place =
    brand.average_position === null
      ? ''
      : ` at position ${formatValue('average_position', brand.average_position)}`;
  const notes = [
    brand.role === 'unknown' ? 'not tracked' : null,
    isWinPresence(brand.k) ? null : 'sometimes',
  ].filter(Boolean);
  return `${brand.name} ${brand.k} of ${runs}${place}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`;
};

const winnersOf = (cell: StoredCell): readonly CellBrand[] => winnerOf(cell)?.brands ?? [];

/** "PipeLoop wins", "PipeLoop and Briskly share the win", "Nobody wins". */
export function winnerWords(cell: StoredCell): string {
  const winners = winnersOf(cell);
  if (winners.length === 0) return 'Nobody wins';
  const names = listed(winners.map((brand) => brand.name));
  return winners.length === 1 ? `${names} wins` : `${names} share the win`;
}

function matrixCell(cell: StoredCell, client: ClientRef, only: ClientLabel | null): MatrixCell {
  const label = clientLabel(cell, client.id);
  const base = {
    engine: cell.engine,
    label,
    dim: only !== null && label !== only,
    checkId: cell.check_id,
  };
  if (cell.state)
    return {
      ...base,
      text: METRIC_STATE_LABELS[cell.state],
      detail: null,
      state: true,
      title: STATE_TITLES[cell.state] ?? METRIC_STATE_LABELS[cell.state],
    };
  const winners = winnersOf(cell);
  const named = brandInCell(cell, client.id)?.k ?? 0;
  const brands = cell.brands.slice(0, TITLE_BRANDS).map((brand) => titleOf(brand, cell.runs));
  const more = cell.brands.length - brands.length;
  return {
    ...base,
    text: winners.length === 0 ? 'Nobody' : listed(winners.map((brand) => brand.name)),
    detail: [
      winners.length > 1 ? 'tie' : null,
      winners.some((brand) => brand.role === 'unknown') ? 'not tracked' : null,
      `${client.name} ${named} of ${cell.runs}`,
    ]
      .filter(Boolean)
      .join(' · '),
    state: false,
    title: `${cell.branded ? 'Not counted: ' : label ? `${CLIENT_LABEL_NAMES[label]}: ` : ''}${winnerWords(cell)}. ${
      brands.length > 0
        ? `Runs naming each brand: ${brands.join('; ')}${more > 0 ? `; and ${formatCount(more)} more` : ''}.`
        : 'No brand is named.'
    }`,
  };
}

const EMPTY_CELL = { detail: null, label: null, state: true, checkId: null } as const;

/** Words for a prompt added since the last check. */
const QUEUED_CELL = {
  ...EMPTY_CELL,
  text: 'Queued',
  title: 'Added since the last check: counted from the next.',
};
const MISSING_CELL = {
  ...EMPTY_CELL,
  text: METRIC_STATE_LABELS.not_checked,
  title: 'This engine was not asked in this check.',
};

/** What the matrix reads of a prompt's version. */
type MatrixVersion = Pick<
  PromptRow,
  'id' | 'text' | 'intent' | 'language' | 'status' | 'is_branded' | 'superseded_at'
>;

/** A prompt with its versions, as `promptHistories` groups them. */
export interface MatrixPrompt {
  readonly current: MatrixVersion;
  readonly versions: readonly MatrixVersion[];
}

/**
 * Who wins each question (F4-06): prompts down the side in the project's order, engines across. It
 * takes every cell of the week and filters itself, so a question this engine was not asked reads "Not
 * checked". Every prompt checked in the week is there, so the counts add up; branded ones are marked
 * and counted nowhere. In the latest week, prompts added since its check read "Queued". A label shows
 * the questions with a cell of it, the other cells dimmed.
 */
export function matrixRows({
  cells,
  prompts,
  client,
  filters,
  latest,
}: {
  /** The week's cells, whatever the filters. */
  readonly cells: readonly StoredCell[];
  readonly prompts: readonly MatrixPrompt[];
  readonly client: ClientRef;
  readonly filters: CompetitorFilters;
  readonly latest: boolean;
}): MatrixRow[] {
  const engines = enginesShown(filters);
  const counted = countedCells(cells);
  const countedPrompts = new Set(counted.map((cell) => cell.prompt_id));
  const branded = latestCells(cells.filter((cell) => cell.branded && !countedPrompts.has(cell.prompt_id)));
  const byPrompt = new Map<string, StoredCell[]>();
  for (const cell of [...counted, ...branded])
    byPrompt.set(cell.prompt_id, [...(byPrompt.get(cell.prompt_id) ?? []), cell]);

  return prompts.flatMap(({ current, versions }) =>
    versions.flatMap((version): MatrixRow[] => {
      const own = byPrompt.get(version.id);
      const queued = !own && latest && version === current && version.status === 'active';
      if (!own && !queued) return [];
      if (filters.intent !== null && (own?.[0]?.intent ?? version.intent) !== filters.intent) return [];
      const isBranded = own?.[0]?.branded ?? version.is_branded;
      const row = engines.map((engine): MatrixCell => {
        const cell = own?.find((each) => each.engine === engine);
        if (cell) return matrixCell(cell, client, filters.label);
        return { engine, dim: filters.label !== null, ...(own ? MISSING_CELL : QUEUED_CELL) };
      });
      if (filters.label !== null && (isBranded || !row.some((cell) => cell.label === filters.label)))
        return [];
      return [
        {
          promptId: version.id,
          text: version.text,
          language: version.language,
          branded: isBranded,
          note:
            version.superseded_at !== null ? 'Edited since' : version.status === 'paused' ? 'Paused' : null,
          cells: row,
        },
      ];
    }),
  );
}

// Each rival ---------------------------------------------------------------------------------------

export interface RecordWords {
  /** What the count is: "PipeLoop ahead in", "Each ahead in", "Level in". */
  readonly lead: string;
  readonly count: number;
  readonly both: number;
  /** The rest of the cells where both are named: "Corvana in 6, level in 1"; null when there is none. */
  readonly rest: string | null;
}

/** A head-to-head record in words, or null when the two never meet: "Not enough overlap". */
export function recordWords(
  record: HeadToHeadRecord,
  rivalName: string,
  clientName: string,
): RecordWords | null {
  const { both, rival_higher: rival, client_higher: client, level } = record;
  if (both === 0) return null;
  if (rival === 0 && client === 0) return { lead: 'Level in', count: level, both, rest: null };
  const levelToo = level > 0 ? `Level in ${formatCount(level)}` : null;
  if (rival === client) return { lead: 'Each ahead in', count: rival, both, rest: levelToo };
  const [ahead, behind] =
    rival > client
      ? [
          { name: rivalName, count: rival },
          { name: clientName, count: client },
        ]
      : [
          { name: clientName, count: client },
          { name: rivalName, count: rival },
        ];
  const other = behind.count > 0 ? `${behind.name} in ${formatCount(behind.count)}` : null;
  return {
    lead: `${ahead.name} ahead in`,
    count: ahead.count,
    both,
    rest: other && levelToo ? `${other}, ${levelToo.toLowerCase()}` : (other ?? levelToo),
  };
}

export interface SourcesWords {
  /** "Review sites 46%, own site 28%, YouTube 11%", or why there is nothing to name. */
  readonly text: string;
  /** "210 citations in the 38 cells it wins". */
  readonly basis: string | null;
}

/** The source types behind a rival's wins (F4-05), the leading few or every one. */
export function sourcesWords(
  { wins, win_sources: mix }: Pick<RivalSummary, 'wins' | 'win_sources'>,
  all = false,
): SourcesWords {
  if (wins === 0) return { text: 'No win yet', basis: null };
  const cells = `in the ${plural(wins, 'cell')} it wins`;
  if (mix.total === 0) return { text: 'No sources shown', basis: cells };
  return {
    text: capitalised(sharesWords(all ? mix.sources : leadingSources(mix))),
    basis: `${plural(mix.total, 'citation')} ${cells}`,
  };
}

const sharesWords = (sources: WinSources['sources']): string =>
  sources.map(({ kind, share }) => `${WIN_SOURCE_LABELS[kind]} ${formatPercent(share, 0)}`).join(', ');

export interface RivalLine {
  readonly id: string;
  readonly name: string;
  readonly sites: readonly string[];
  /** The week was computed before this rival was tracked: its numbers follow in a few minutes. */
  readonly pending: boolean;
  readonly gaps: number;
  readonly prompts: number;
  readonly gapRate: string;
  readonly record: RecordWords | null;
  readonly sources: SourcesWords;
}

/** Every rival against the client (F4-05), the one with the most gaps first. */
export function rivalLines(
  rivals: readonly {
    readonly id: string;
    readonly name: string;
    readonly sites: readonly string[];
    readonly summary: RivalSummary;
    readonly pending: boolean;
  }[],
  clientName: string,
): RivalLine[] {
  return [...rivals]
    .sort(
      (a, b) =>
        b.summary.gaps.length - a.summary.gaps.length ||
        b.summary.wins - a.summary.wins ||
        a.name.localeCompare(b.name),
    )
    .map(({ id, name, sites, summary, pending }) => ({
      id,
      name,
      sites,
      pending,
      gaps: summary.gaps.length,
      prompts: summary.gap_prompts,
      gapRate: formatMetric('gap_rate', summary.gap_rate, 0),
      record: recordWords(summary.record, name, clientName),
      sources: sourcesWords(summary),
    }));
}

const ABOUT_RIVAL_LABEL: Readonly<Record<RivalLabel, (rival: string, client: string) => string>> = {
  they_win_you_absent: (rival, client) =>
    `${rival} is named in at least 2 runs and ${client} in none. Where ${rival} is strongest comes first.`,
  they_rank_higher: (rival, client) =>
    `Both are named, and ${rival} ranks above ${client} or is named in more runs.`,
  even: () => 'Both hold the same average position in as many runs.',
  you_rank_higher: (rival, client) =>
    `Both are named in at least 2 runs, and ${client} ranks above ${rival}.`,
  sometimes: (rival) => `${rival} is named in 1 of 3 runs: “sometimes”, never a win.`,
  you_win: (rival, client) => `${client} wins, and ${rival} is not named.`,
  other_wins: (rival) => `Another brand wins, and ${rival} is not named.`,
  nobody_wins: (rival) => `Nobody wins, and ${rival} is not named or the engine showed no answer.`,
};

/**
 * What a rival's label means (F4-03), over the list of its cells. "They rank higher" also holds the
 * cells that name the client only once, which the head-to-head record leaves out (S11-01), so the
 * two counts beside each other say why they differ.
 */
export function rivalLabelWords(
  label: RivalLabel,
  { labels, record }: Pick<RivalSummary, 'labels' | 'record'>,
  rivalName: string,
  clientName: string,
): string {
  const about = ABOUT_RIVAL_LABEL[label](rivalName, clientName);
  const once = labels.they_rank_higher - record.rival_higher;
  if (label !== 'they_rank_higher' || once <= 0) return about;
  return `${about} ${formatCount(once)} of them ${once === 1 ? 'names' : 'name'} ${clientName} in only 1 run, so the head-to-head leaves ${once === 1 ? 'it' : 'them'} out.`;
}

/** A brand's runs in a cell: "3 of 3 runs · wins", "1 of 3 runs · sometimes", "not named". */
export function presenceWords(cell: StoredCell, key: string): string {
  if (cell.state) return METRIC_STATE_LABELS[cell.state];
  const brand = brandInCell(cell, key);
  if (!brand) return 'Not named';
  const winners = winnersOf(cell);
  const note = winsCell(cell, key)
    ? winners.length > 1
      ? ' · shares the win'
      : ' · wins'
    : isWinPresence(brand.k)
      ? ''
      : ' · sometimes';
  return `${brand.k} of ${cell.runs} runs${note}`;
}

export interface RivalCellLine {
  readonly checkId: string;
  readonly engine: Engine;
  readonly text: string;
  readonly language: Language;
  readonly rival: string;
  readonly client: string;
  /** Who does win, where it is neither of the two. */
  readonly winner: string | null;
  /** The kind of source its answers cite most, of all they cite: "Review sites (4 of 9)". */
  readonly sources: string;
}

/** A rival's cells as its page lists them (F4-05), each with what its answers cite most. */
export function rivalCellLines(
  cells: readonly StoredCell[],
  rivalId: string,
  clientId: string,
  promptOf: (id: string) => { readonly text: string; readonly language: Language } | undefined,
): RivalCellLine[] {
  return cells.map((cell) => {
    const prompt = promptOf(cell.prompt_id);
    const mix = sourcesFor(rivalId, cell.sources);
    const most = mix.sources[0];
    const winners = winnersOf(cell);
    return {
      checkId: cell.check_id,
      engine: cell.engine,
      text: prompt?.text ?? 'A prompt',
      language: prompt?.language ?? 'en',
      rival: presenceWords(cell, rivalId),
      client: presenceWords(cell, clientId),
      winner:
        winners.length === 0 || winners.some((brand) => brand.key === rivalId || brand.key === clientId)
          ? null
          : winnerWords(cell),
      sources: most
        ? `${capitalised(WIN_SOURCE_LABELS[most.kind])} (${formatCount(most.count)} of ${formatCount(mix.total)})`
        : 'No sources shown',
    };
  });
}

/** A brand's share of voice with its range (DR-02): "27.9% (runs 26.1% to 29.4%)". */
export function voiceWords(row: MetricRow | undefined): string {
  if (!row) return METRIC_STATE_LABELS.not_checked.toLowerCase();
  const range = formatRange('share_of_voice', row.result.range);
  return `${formatMetric('share_of_voice', row.result)}${range ? ` (runs ${range})` : ''}`;
}

export interface GapPoint {
  readonly week: string;
  readonly value: number | null;
  readonly low: null;
  readonly high: null;
  readonly text: string;
  /** "23 of 100 cells". */
  readonly range: string | null;
}

/** A rival's stored gap rate by week, oldest first, as its trend draws it (F4-09). */
export function gapPoints(rows: readonly MetricRow[], weeks: readonly string[]): GapPoint[] {
  return [...weeks].sort().map((week) => {
    const result = rows.find((row) => row.week === week && row.metric === 'gap_rate')?.result;
    return {
      week,
      value: result?.value ?? null,
      low: null,
      high: null,
      text: result ? formatMetric('gap_rate', result) : METRIC_STATE_LABELS.not_checked,
      range:
        result?.value !== null && result?.value !== undefined
          ? `${formatCount(result.numerator ?? 0)} of ${plural(result.denominator ?? 0, 'cell')}`
          : null,
    };
  });
}

export interface ChangeMark {
  /** Its letter on the trend; null when its week is not on it. */
  readonly letter: string | null;
  readonly week: string;
  readonly on: string;
  readonly text: string;
}

/** One rival's own changes. The log keeps the name of that day, since the brand itself may be gone. */
export const changesOf = (changes: readonly RivalChangeRow[], name: string): RivalChangeRow[] =>
  changes.filter((change) => change.name.toLowerCase() === name.toLowerCase());

/**
 * The days the rival list changed, newest first (F4-09, section 4.6). The weeks shown on a trend get
 * a letter there, in time order.
 */
export function changeMarks(changes: readonly RivalChangeRow[], weeks: readonly string[] = []): ChangeMark[] {
  const marks = [...changes]
    .sort((a, b) => a.changed_at.localeCompare(b.changed_at) || a.id - b.id)
    .map((change) => ({
      week: weekOf(new Date(change.changed_at)),
      on: new Date(change.changed_at).toISOString().slice(0, 10),
      text: change.change === 'added' ? `${change.name} added as a rival` : `${change.name} removed`,
    }));
  let next = 0;
  return marks
    .map((mark) => ({
      ...mark,
      letter: weeks.includes(mark.week) ? String.fromCharCode(65 + (next++ % 26)) : null,
    }))
    .reverse();
}
