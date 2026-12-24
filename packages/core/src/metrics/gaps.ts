import { RUNS_PER_CHECK, type Engine } from '../scope';
import {
  answersState,
  brandsOnce,
  isValid,
  type BrandRole,
  type MetricAnswer,
  type MetricBrand,
} from './input';
import { numberValue, stateValue, type MetricState, type MetricValue } from './value';

/*
 * Who wins each question (F1, F4; step 06 section 4.3; F4-02, F4-04, F4-10): presence, the winner
 * rule and its ties, client and rival labels, gaps, gap rate, head-to-head, open questions and the
 * new-brand threshold. A cell is one prompt on one engine in one check. The screens read the stored
 * cells through `cells.ts`, with these same functions.
 */

/** One brand's presence in a cell. */
export interface CellBrand {
  readonly key: string;
  readonly brand_id: string | null;
  readonly name: string;
  readonly role: BrandRole;
  /** Valid runs that name it. */
  readonly k: number;
  /** Mean position over the runs that name it; null when no run does. */
  readonly average_position: number | null;
  /**
   * The week's headline answers that name it. All brands of a week are out of the same mentions, so
   * the one with more has the higher share of voice, which settles a tie (S11-05). Absent where there
   * is no week, as in an audit.
   */
  readonly week_mentions?: number;
}

export interface Cell {
  readonly prompt_id: string;
  readonly engine: Engine;
  /** Why the cell has no value (no AI Overview, not enough runs, …), or null. */
  readonly state: MetricState | null;
  /** Valid runs in the cell. */
  readonly runs: number;
  /** Every brand named in at least one valid run, best average position first. */
  readonly brands: readonly CellBrand[];
}

/** π_b(p, e) = k ÷ 3. */
export const presence = (k: number, runs: number = RUNS_PER_CHECK): number => k / runs;

/** Present in at least 2 of 3 runs: the bar for a win and for a gap. */
export const WIN_PRESENCE = 2 / 3;
const EPSILON = 1e-9;
export const isWinPresence = (k: number): boolean => presence(k) >= WIN_PRESENCE - EPSILON;

/** Builds a cell from the answers of one prompt on one engine; `week` holds each brand's mentions that week. */
export function cellOf(
  prompt_id: string,
  engine: Engine,
  answers: readonly MetricAnswer[],
  week?: ReadonlyMap<string, number>,
): Cell {
  const valid = answers.filter(isValid);
  const sums = new Map<string, { brand: CellBrand; positions: number[] }>();
  for (const answer of valid) {
    for (const brand of brandsOnce(answer)) {
      const known = sums.get(brand.key);
      if (known) known.positions.push(brand.position);
      else
        sums.set(brand.key, {
          brand: {
            key: brand.key,
            brand_id: brand.brand_id,
            name: brand.name,
            role: brand.role,
            k: 0,
            average_position: null,
          },
          positions: [brand.position],
        });
    }
  }
  const brands = [...sums.values()]
    .map(({ brand, positions }) => ({
      ...brand,
      k: positions.length,
      average_position: positions.reduce((a, b) => a + b, 0) / positions.length,
      ...(week ? { week_mentions: week.get(brand.key) ?? 0 } : {}),
    }))
    .sort(
      (a, b) =>
        (a.average_position ?? Infinity) - (b.average_position ?? Infinity) ||
        b.k - a.k ||
        a.name.localeCompare(b.name),
    );
  return { prompt_id, engine, state: answersState(answers), runs: valid.length, brands };
}

/** Every cell of a set of answers: one per prompt and engine asked, in the order first asked. */
export function cellsOf(answers: readonly MetricAnswer[]): Cell[] {
  const groups = new Map<string, { prompt_id: string; engine: Engine; answers: MetricAnswer[] }>();
  for (const answer of answers) {
    const key = `${answer.prompt_id}\u0000${answer.engine}`;
    const group = groups.get(key);
    if (group) group.answers.push(answer);
    else groups.set(key, { prompt_id: answer.prompt_id, engine: answer.engine, answers: [answer] });
  }
  return [...groups.values()].map((group) => cellOf(group.prompt_id, group.engine, group.answers));
}

export const brandInCell = (cell: Cell, key: string): CellBrand | undefined =>
  cell.brands.find((brand) => brand.key === key);

const kIn = (cell: Cell, key: string): number => brandInCell(cell, key)?.k ?? 0;

export interface Winner {
  /** One brand, or several when the win is shared. */
  readonly brands: readonly CellBrand[];
  readonly shared: boolean;
}

const withMost = (brands: readonly CellBrand[], count: (brand: CellBrand) => number): CellBrand[] => {
  const most = Math.max(...brands.map(count));
  return brands.filter((brand) => count(brand) === most);
};

/** The winner rule in one sentence, as every screen that shows winners states it (F4-13). */
export const WINNER_RULE =
  'The winner is the brand named in at least 2 of the 3 runs with the best average position; a tie goes to the higher share of voice, first in the cell and then over the week, and stays shared if they are level on both.';

/**
 * The winner rule (F1, F4-02): among brands with π ≥ 2/3, the best (lowest) average position. Ties go
 * to the higher share of voice, first in the cell (the brand named in more runs) and then over the
 * week; brands level on that too share the win. Null when nobody qualifies, or the cell has no value.
 */
export function winnerOf(cell: Cell): Winner | null {
  if (cell.state) return null;
  const candidates = cell.brands.filter((brand) => isWinPresence(brand.k) && brand.average_position !== null);
  if (candidates.length === 0) return null;
  const best = Math.min(...candidates.map((brand) => brand.average_position ?? Infinity));
  const atBest = candidates.filter((brand) => (brand.average_position ?? Infinity) - best < EPSILON);
  const winners = withMost(
    withMost(atBest, (brand) => brand.k),
    (brand) => brand.week_mentions ?? 0,
  );
  return { brands: winners, shared: winners.length > 1 };
}

export const winsCell = (cell: Cell, key: string): boolean =>
  winnerOf(cell)?.brands.some((brand) => brand.key === key) ?? false;

/**
 * The engine was asked and showed no answer, or no AI Overview: nobody can win the cell, so it is
 * open (S11-02). A cell nobody could check, or with too few runs, stays out of every label.
 */
const NOBODY_ANSWERED: ReadonlySet<MetricState> = new Set(['no_ai_overview', 'no_answer']);

/** Nobody wins the cell: no brand is in at least 2 runs, or the engine showed no answer to win. */
const isOpen = (cell: Cell): boolean =>
  cell.state ? NOBODY_ANSWERED.has(cell.state) : winnerOf(cell) === null;

/** F4-04's client labels. */
export const CLIENT_LABELS = ['strong', 'weak', 'missing', 'open'] as const;
export type ClientLabel = (typeof CLIENT_LABELS)[number];

export const CLIENT_LABEL_NAMES: Readonly<Record<ClientLabel, string>> = {
  strong: 'Strong',
  weak: 'Weak',
  missing: 'Missing',
  open: 'Open',
};

/**
 * Open (nobody wins, or the engine showed no answer); Strong (the client wins, alone or shared); Weak
 * (another brand wins, the client is named in 1–3 runs); Missing (another brand wins, the client in no
 * run). Null for a cell not checked or with too few runs, which keeps its own state.
 */
export function clientLabel(cell: Cell, clientKey: string): ClientLabel | null {
  if (isOpen(cell)) return 'open';
  const winner = winnerOf(cell);
  if (!winner) return null;
  if (winner.brands.some((brand) => brand.key === clientKey)) return 'strong';
  return kIn(cell, clientKey) > 0 ? 'weak' : 'missing';
}

/**
 * Step 11's per-rival labels. The requirements name five; `even` is an exact tie, `sometimes` a rival
 * in 1 of 3 runs (section 4.6), and `other_wins` a cell another brand wins without this rival, which
 * would otherwise read "nobody wins" (S11-03).
 */
export const RIVAL_LABELS = [
  'they_win_you_absent',
  'they_rank_higher',
  'even',
  'you_rank_higher',
  'sometimes',
  'you_win',
  'other_wins',
  'nobody_wins',
] as const;
export type RivalLabel = (typeof RIVAL_LABELS)[number];

export const RIVAL_LABEL_NAMES: Readonly<Record<RivalLabel, string>> = {
  they_win_you_absent: 'They win, you’re absent',
  they_rank_higher: 'Both present, they rank higher',
  even: 'Both present, level',
  you_rank_higher: 'Both present, you rank higher',
  sometimes: 'Sometimes named',
  you_win: 'You win',
  other_wins: 'Another brand wins',
  nobody_wins: 'Nobody wins',
};

/** Which of two brands present in a cell ranks higher: better average position, then more runs. */
function compareInCell(a: CellBrand, b: CellBrand): number {
  const byPosition = (a.average_position ?? Infinity) - (b.average_position ?? Infinity);
  if (Math.abs(byPosition) > EPSILON) return byPosition;
  return b.k - a.k;
}

/**
 * A rival against the client in one cell. A rival in 1 of 3 runs is "sometimes", whoever else is
 * there; one in 2 or 3 runs ranks above a client named only once, as the winner rule would have it.
 */
export function rivalLabel(cell: Cell, rivalKey: string, clientKey: string): RivalLabel | null {
  if (isOpen(cell) && cell.state) return 'nobody_wins';
  if (cell.state) return null;
  const rival = brandInCell(cell, rivalKey);
  const client = brandInCell(cell, clientKey);
  if (rival) {
    if (!isWinPresence(rival.k)) return 'sometimes';
    if (!client) return 'they_win_you_absent';
    if (!isWinPresence(client.k)) return 'they_rank_higher';
    const order = compareInCell(rival, client);
    return order < 0 ? 'they_rank_higher' : order > 0 ? 'you_rank_higher' : 'even';
  }
  if (winsCell(cell, clientKey)) return 'you_win';
  return isOpen(cell) ? 'nobody_wins' : 'other_wins';
}

/** A gap (F4-10): the rival in at least 2 runs, the client in none. */
export const isGap = (cell: Cell, rivalKey: string, clientKey: string): boolean =>
  !cell.state && isWinPresence(kIn(cell, rivalKey)) && kIn(cell, clientKey) === 0;

/**
 * Gap rate = G_r ÷ (P × E): the cells passed are every non-branded prompt on every engine, so a
 * cell with no value still counts in P × E. "No non-branded prompts" when there are none.
 */
export function gapRate(cells: readonly Cell[], rivalKey: string, clientKey: string): MetricValue {
  if (cells.length === 0) return stateValue('no_non_branded_prompts');
  const gaps = cells.filter((cell) => isGap(cell, rivalKey, clientKey)).length;
  return numberValue({ value: gaps / cells.length, numerator: gaps, denominator: cells.length });
}

/** The cells where a rival and the client meet, and who ranks higher in them. */
export interface HeadToHeadRecord {
  /** Cells where each is named in at least 2 of 3 runs. */
  readonly both: number;
  readonly rival_higher: number;
  readonly client_higher: number;
  /** Same average position in the same number of runs. */
  readonly level: number;
}

/**
 * The head-to-head record. Both must be named in at least 2 of 3 runs, the presence a win needs, so
 * one stray mention never counts as a meeting (S11-01).
 */
export function headToHeadRecord(
  cells: readonly Cell[],
  rivalKey: string,
  clientKey: string,
): HeadToHeadRecord {
  let rivalHigher = 0;
  let clientHigher = 0;
  let level = 0;
  for (const cell of cells) {
    if (cell.state) continue;
    const rival = brandInCell(cell, rivalKey);
    const client = brandInCell(cell, clientKey);
    if (!rival || !client || !isWinPresence(rival.k) || !isWinPresence(client.k)) continue;
    const order = compareInCell(rival, client);
    if (order < 0) rivalHigher += 1;
    else if (order > 0) clientHigher += 1;
    else level += 1;
  }
  return {
    both: rivalHigher + clientHigher + level,
    rival_higher: rivalHigher,
    client_higher: clientHigher,
    level,
  };
}

/**
 * Head-to-head H_r = cells where both appear and the rival ranks higher ÷ cells where both appear.
 * "Not enough mentions" when they never meet.
 */
export function headToHead(cells: readonly Cell[], rivalKey: string, clientKey: string): MetricValue {
  const { both, rival_higher } = headToHeadRecord(cells, rivalKey, clientKey);
  if (both === 0) return stateValue('not_enough_mentions');
  return numberValue({ value: rival_higher / both, numerator: rival_higher, denominator: both });
}

/** Open questions: cells nobody wins, the cheapest to win (F4-10). */
export const openQuestions = <T extends Cell>(cells: readonly T[]): T[] => cells.filter(isOpen);

/** Counts of each client label over the cells that have one. */
export function clientLabelCounts(cells: readonly Cell[], clientKey: string): Record<ClientLabel, number> {
  const counts: Record<ClientLabel, number> = { strong: 0, weak: 0, missing: 0, open: 0 };
  for (const cell of cells) {
    const label = clientLabel(cell, clientKey);
    if (label) counts[label] += 1;
  }
  return counts;
}

/** A brand enters the new-brand queue at f ≥ 2% of valid answers, or in 3 or more prompts. */
export const NEW_BRAND_SHARE = 0.02;
export const NEW_BRAND_PROMPTS = 3;
/** F7 alerts on a new rival only if it was under 1% in each of the previous 4 weeks. */
export const NEW_RIVAL_PREVIOUS_SHARE = 0.01;
export const NEW_RIVAL_PREVIOUS_WEEKS = 4;

export interface NewBrandSignal {
  /** f = valid answers naming the brand ÷ valid answers. */
  readonly f: number | null;
  readonly answers: number;
  readonly prompts: number;
  readonly queued: boolean;
}

export function newBrandSignal(input: {
  readonly named: number;
  readonly valid: number;
  readonly prompts: number;
}): NewBrandSignal {
  const f = input.valid > 0 ? input.named / input.valid : null;
  return {
    f,
    answers: input.named,
    prompts: input.prompts,
    queued: (f !== null && f >= NEW_BRAND_SHARE) || input.prompts >= NEW_BRAND_PROMPTS,
  };
}

/** The same signal from answers: a brand's key, counted over valid answers and distinct prompts. */
export function newBrandSignalOf(answers: readonly MetricAnswer[], key: string): NewBrandSignal {
  const valid = answers.filter(isValid);
  const naming = valid.filter((answer) => brandsOnce(answer).some((brand) => brand.key === key));
  return newBrandSignal({
    named: naming.length,
    valid: valid.length,
    prompts: new Set(naming.map((answer) => answer.prompt_id)).size,
  });
}

/**
 * F7's new-rival rule (F7-03): queued now, after staying under 1% in each of the previous 4 weeks. All
 * four must have been counted: a name nobody could have seen before is not known to be new (S14-09).
 */
export function newRivalAlert(
  current: Pick<NewBrandSignal, 'queued'>,
  previousShares: readonly (number | null)[],
): boolean {
  const previous = previousShares.slice(-NEW_RIVAL_PREVIOUS_WEEKS);
  return (
    current.queued &&
    previous.length === NEW_RIVAL_PREVIOUS_WEEKS &&
    previous.every((share) => share !== null && share < NEW_RIVAL_PREVIOUS_SHARE)
  );
}

/** One brand the answers name, and how often. */
export interface BrandMentions {
  readonly key: string;
  readonly brand_id: string | null;
  /** The name, as most answers write it. */
  readonly name: string;
  readonly role: BrandRole;
  /** Valid answers naming it, each counted once. */
  readonly answers: number;
  /** Prompts with at least one such answer. */
  readonly prompts: number;
}

/**
 * Every brand the valid answers name, the most mentioned first. An audit without rivals takes its
 * five from here (F1-17), and a share-of-voice table its rows.
 */
export function brandMentions(answers: readonly MetricAnswer[]): BrandMentions[] {
  const found = new Map<
    string,
    { brand: MetricBrand; answers: number; prompts: Set<string>; forms: Map<string, number> }
  >();
  for (const answer of answers) {
    if (!isValid(answer)) continue;
    for (const brand of brandsOnce(answer)) {
      const entry = found.get(brand.key) ?? { brand, answers: 0, prompts: new Set(), forms: new Map() };
      entry.answers += 1;
      entry.prompts.add(answer.prompt_id);
      entry.forms.set(brand.name, (entry.forms.get(brand.name) ?? 0) + 1);
      found.set(brand.key, entry);
    }
  }
  return [...found.values()]
    .map(({ brand, answers: named, prompts, forms }) => ({
      key: brand.key,
      brand_id: brand.brand_id,
      name: [...forms].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0]?.[0] ?? brand.name,
      role: brand.role,
      answers: named,
      prompts: prompts.size,
    }))
    .sort((a, b) => b.answers - a.answers || b.prompts - a.prompts || a.name.localeCompare(b.name));
}
