import { ENGINES, type Engine } from '../scope';
import {
  clientLabel,
  gapRate,
  headToHead,
  headToHeadRecord,
  isGap,
  rivalLabel,
  brandInCell,
  winsCell,
  CLIENT_LABELS,
  RIVAL_LABELS,
  type Cell,
  type CellBrand,
  type ClientLabel,
  type HeadToHeadRecord,
  type RivalLabel,
} from './gaps';
import type { BrandRole } from './input';
import type { MetricRow } from './materialise';
import { addSourceCounts, SOURCE_KINDS, sourcesFor, type SourceCount, type WinSources } from './sources';
import {
  basisOfValue,
  numberValue,
  stateValue,
  type MetricBasis,
  type MetricState,
  type MetricValue,
} from './value';

/*
 * F4's views (step 11 section 4.2): who wins each question, and each rival against the client. The
 * metrics job stores one `cell` row per check, prompt and engine; the screens read them back here and
 * the job's own week totals come from the same functions, so a filtered view and the stored numbers
 * always agree (SP-34).
 */

/** A cell with what F4's views group and count it by. */
export interface StoredCell extends Cell {
  readonly check_id: string;
  readonly checked_on: string;
  readonly intent: string;
  readonly language: string;
  /** Branded cells are shown, marked, and counted nowhere (F4-04). */
  readonly branded: boolean;
  /** The sources its answers cite, by kind. */
  readonly sources: readonly SourceCount[];
  /** The answers behind it: how many, their model labels and their coverage (DR-02, SP-36). */
  readonly basis: MetricBasis;
}

const ROLES: readonly BrandRole[] = ['client', 'rival', 'unknown'];
const isText = (value: unknown): value is string => typeof value === 'string';
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? (value as unknown[]).filter(
        (item): item is Record<string, unknown> => typeof item === 'object' && item !== null,
      )
    : [];

/** A stored `cell` row as a cell; null for any other row. */
export function storedCellOf(row: MetricRow): StoredCell | null {
  if (row.metric !== 'cell' || row.engine === null) return null;
  if (row.prompt_id === null || row.check_id === null || row.checked_on === null) return null;
  const brands: CellBrand[] = [];
  for (const item of records(row.detail?.brands)) {
    const role = ROLES.find((known) => known === item.role);
    if (!isText(item.key) || !isText(item.name) || !isCount(item.k) || !role) continue;
    brands.push({
      key: item.key,
      brand_id: isText(item.brand_id) ? item.brand_id : null,
      name: item.name,
      role,
      k: item.k,
      average_position: isCount(item.average_position) ? item.average_position : null,
      ...(isCount(item.week_mentions) ? { week_mentions: item.week_mentions } : {}),
    });
  }
  const sources: SourceCount[] = [];
  for (const item of records(row.detail?.sources)) {
    const kind = SOURCE_KINDS.find((known) => known === item.kind);
    if (!kind || !isCount(item.count)) continue;
    sources.push({ kind, brand_id: isText(item.brand_id) ? item.brand_id : null, count: item.count });
  }
  return {
    prompt_id: row.prompt_id,
    engine: row.engine,
    state: row.result.state,
    runs: isCount(row.detail?.runs) ? row.detail.runs : 0,
    brands,
    check_id: row.check_id,
    checked_on: row.checked_on,
    intent: row.intent ?? '',
    language: row.language ?? '',
    branded: row.branded,
    sources,
    basis: basisOfValue(row.result),
  };
}

/** The cells of each prompt's latest check among these (F4-01), as the week's own totals pick them. */
export function latestCells<T extends Pick<StoredCell, 'prompt_id' | 'check_id' | 'checked_on'>>(
  cells: readonly T[],
): T[] {
  const latest = new Map<string, T>();
  for (const cell of cells) {
    const known = latest.get(cell.prompt_id);
    if (!known || isLater(cell, known)) latest.set(cell.prompt_id, cell);
  }
  return cells.filter((cell) => latest.get(cell.prompt_id)?.check_id === cell.check_id);
}

const isLater = (
  a: Pick<StoredCell, 'check_id' | 'checked_on'>,
  b: Pick<StoredCell, 'check_id' | 'checked_on'>,
): boolean => a.checked_on > b.checked_on || (a.checked_on === b.checked_on && a.check_id > b.check_id);

/** The cells F4 counts (F4-01, F4-04): the latest check of each prompt that does not name the client. */
export const countedCells = <T extends Pick<StoredCell, 'prompt_id' | 'check_id' | 'checked_on' | 'branded'>>(
  cells: readonly T[],
): T[] => latestCells(cells.filter((cell) => !cell.branded));

/** The client over a set of cells (F4-04). */
export interface ClientSummary {
  readonly counts: Readonly<Record<ClientLabel, number>>;
  /** Cells with a label: what each share is out of. */
  readonly labelled: number;
  readonly shares: Readonly<Record<ClientLabel, MetricValue>>;
  /** Cells without a label, by why: not checked, or too few runs. */
  readonly unlabelled: Readonly<Partial<Record<MetricState, number>>>;
  /** Open cells where the engine showed no answer, or no AI Overview, so no brand could win. */
  readonly open_unanswered: Readonly<Partial<Record<MetricState, number>>>;
}

export function clientSummary(cells: readonly Cell[], client: string): ClientSummary {
  const counts: Record<ClientLabel, number> = { strong: 0, weak: 0, missing: 0, open: 0 };
  const unlabelled: Partial<Record<MetricState, number>> = {};
  const unanswered: Partial<Record<MetricState, number>> = {};
  let labelled = 0;
  for (const cell of cells) {
    const label = clientLabel(cell, client);
    if (label) {
      counts[label] += 1;
      labelled += 1;
    }
    if (!cell.state) continue;
    const states = label ? unanswered : unlabelled;
    states[cell.state] = (states[cell.state] ?? 0) + 1;
  }
  const share = (count: number): MetricValue =>
    labelled === 0
      ? stateValue('not_checked')
      : numberValue({ value: count / labelled, numerator: count, denominator: labelled });
  return {
    counts,
    labelled,
    shares: Object.fromEntries(CLIENT_LABELS.map((label) => [label, share(counts[label])])) as Record<
      ClientLabel,
      MetricValue
    >,
    unlabelled,
    open_unanswered: unanswered,
  };
}

/** One rival against the client over a set of cells (F4-05). */
export interface RivalSummary {
  /** The cells the rival is in and the client is not: the strongest first. */
  readonly gaps: readonly StoredCell[];
  readonly gap_prompts: number;
  /** Gaps ÷ every cell passed (P × E). */
  readonly gap_rate: MetricValue;
  readonly gaps_by_engine: Readonly<Record<Engine, number>>;
  /** By intent, only those with a gap. */
  readonly gaps_by_intent: Readonly<Record<string, number>>;
  readonly record: HeadToHeadRecord;
  readonly head_to_head: MetricValue;
  /** How many cells carry each label; cells not checked carry none. */
  readonly labels: Readonly<Record<RivalLabel, number>>;
  /** Cells the rival wins, alone or shared, and the sources of the answers in them. */
  readonly wins: number;
  readonly win_sources: WinSources;
}

export function rivalSummary(cells: readonly StoredCell[], rival: string, client: string): RivalSummary {
  const winSources = winSourcesOf(cells, rival);
  const gaps = strongestFirst(
    cells.filter((cell) => isGap(cell, rival, client)),
    rival,
    winSources,
  );
  const byEngine = Object.fromEntries(ENGINES.map((engine) => [engine, 0])) as Record<Engine, number>;
  const byIntent: Record<string, number> = {};
  for (const cell of gaps) {
    byEngine[cell.engine] += 1;
    byIntent[cell.intent] = (byIntent[cell.intent] ?? 0) + 1;
  }
  const labels = Object.fromEntries(RIVAL_LABELS.map((label) => [label, 0])) as Record<RivalLabel, number>;
  for (const cell of cells) {
    const label = rivalLabel(cell, rival, client);
    if (label) labels[label] += 1;
  }
  return {
    gaps,
    gap_prompts: new Set(gaps.map((cell) => cell.prompt_id)).size,
    gap_rate: gapRate(cells, rival, client),
    gaps_by_engine: byEngine,
    gaps_by_intent: byIntent,
    record: headToHeadRecord(cells, rival, client),
    head_to_head: headToHead(cells, rival, client),
    labels,
    wins: cells.filter((cell) => winsCell(cell, rival)).length,
    win_sources: winSources,
  };
}

/** The cells carrying one of a rival's labels (F4-03), in the order `rivalSummary` puts its gaps. */
export function cellsLabelled(
  cells: readonly StoredCell[],
  rival: string,
  client: string,
  label: RivalLabel,
): StoredCell[] {
  return strongestFirst(
    cells.filter((cell) => rivalLabel(cell, rival, client) === label),
    rival,
    winSourcesOf(cells, rival),
  );
}

const winSourcesOf = (cells: readonly StoredCell[], rival: string): WinSources =>
  sourcesFor(
    rival,
    addSourceCounts(cells.filter((cell) => winsCell(cell, rival)).flatMap((cell) => cell.sources)),
  );

/**
 * Gaps in working order (section 4.6: a client who appears nowhere has a gap in every cell): where the
 * rival is strongest first (it wins; more runs; a better position), then by the kind of source most
 * behind that rival's wins.
 */
function strongestFirst(gaps: readonly StoredCell[], rival: string, behind: WinSources): StoredCell[] {
  const rank = new Map(behind.sources.map((source, index) => [source.kind, index]));
  const sourceRank = (cell: StoredCell): number => {
    const leading = sourcesFor(rival, cell.sources).sources[0];
    return leading ? (rank.get(leading.kind) ?? behind.sources.length) : Infinity;
  };
  const compare = (a: number, b: number): number => (a === b ? 0 : a - b);
  return gaps
    .map((cell) => ({
      cell,
      own: brandInCell(cell, rival),
      wins: winsCell(cell, rival),
      sources: sourceRank(cell),
    }))
    .sort(
      (a, b) =>
        Number(b.wins) - Number(a.wins) ||
        (b.own?.k ?? 0) - (a.own?.k ?? 0) ||
        compare(a.own?.average_position ?? Infinity, b.own?.average_position ?? Infinity) ||
        compare(a.sources, b.sources),
    )
    .map(({ cell }) => cell);
}
