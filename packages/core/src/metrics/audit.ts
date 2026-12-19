import { AUDIT_PAGES_MICROS, AUDIT_REASONING_MICROS } from '../audits';
import { EXTRACTION_BUDGET_MICROS } from '../extraction';
import { ENGINES, RUNS_PER_CHECK, type Engine } from '../scope';
import { brandInCell, isWinPresence, winnerOf, type Cell } from './gaps';

/*
 * The instant audit's maths (F1-16; step 06 section 4.3): answers and cost, the lost-question rule,
 * the fix score and the time budget. Coverage, mention rate, the non-branded headline, share of
 * voice and the question winner are the tracking and gap functions, called on the audit's answers.
 * Money is in whole micros of its currency (decision S04-02).
 */

/** N = Q × E × R. */
export function auditAnswers(
  questions: number,
  engines: number = ENGINES.length,
  runs: number = RUNS_PER_CHECK,
): number {
  return questions * engines * runs;
}

/** cost = N × queue price, plus the Live re-requests for stragglers, in micros. */
export function auditCostMicros(input: {
  readonly answers: number;
  readonly priceMicros: number;
  readonly liveRequests?: number;
  readonly livePriceMicros?: number;
}): number {
  return input.answers * input.priceMicros + (input.liveRequests ?? 0) * (input.livePriceMicros ?? 0);
}

/**
 * What an audit is expected to cost in all (F1-18), in micros: its answers, $0.0005 each to parse,
 * and what its pages and its drafting, facts and fixes calls take. About $0.76 for 20 questions on
 * the priority queue.
 */
export function auditEstimateMicros(questions: number, priceMicros: number): number {
  const answers = auditAnswers(questions);
  return (
    auditCostMicros({ answers, priceMicros }) +
    answers * EXTRACTION_BUDGET_MICROS +
    AUDIT_PAGES_MICROS +
    AUDIT_REASONING_MICROS
  );
}

/** The rival that takes a question from the prospect. */
export interface LostQuestion {
  readonly key: string;
  readonly name: string;
  /** The engines it wins, the prospect in none of their runs. */
  readonly engines: readonly Engine[];
}

/**
 * A lost question (F1): some rival wins on at least 2 engines, and the prospect appears in none of
 * the 3 runs on those engines. Cells are the question's cells, one per engine; any brand but the
 * prospect counts as a rival, since an audit finds the rivals in the answers. When several rivals
 * take it, the one that wins on most engines is named, then the one named in most runs.
 */
export function lostQuestion(cells: readonly Cell[], prospectKey: string): LostQuestion | null {
  const winsByBrand = new Map<string, { name: string; won: Cell[] }>();
  for (const cell of cells) {
    for (const brand of winnerOf(cell)?.brands ?? []) {
      if (brand.key === prospectKey) continue;
      const entry = winsByBrand.get(brand.key) ?? { name: brand.name, won: [] };
      entry.won.push(cell);
      winsByBrand.set(brand.key, entry);
    }
  }
  const runsNaming = (key: string): number =>
    cells.reduce((sum, cell) => sum + (brandInCell(cell, key)?.k ?? 0), 0);
  const takers = [...winsByBrand]
    .filter(
      ([, { won }]) => won.length >= 2 && won.every((cell) => (brandInCell(cell, prospectKey)?.k ?? 0) === 0),
    )
    .map(([key, { name, won }]) => ({ key, name, engines: won.map((cell) => cell.engine) }))
    .sort(
      (a, b) =>
        b.engines.length - a.engines.length ||
        runsNaming(b.key) - runsNaming(a.key) ||
        a.name.localeCompare(b.name),
    );
  return takers[0] ?? null;
}

export const isLostQuestion = (cells: readonly Cell[], prospectKey: string): boolean =>
  lostQuestion(cells, prospectKey) !== null;

/** How many of the questions asked a brand turns up in: the headline's two counts (S10-02). */
export interface QuestionCounts {
  readonly questions: number;
  /** Some engine names the brand in at least 2 of 3 runs, the presence a win needs: "recommended". */
  readonly recommended: number;
  /** At least one valid answer names the brand: "appears in". */
  readonly named: number;
}

export function questionCounts(cells: readonly Cell[], key: string): QuestionCounts {
  const questions = new Set<string>();
  const recommended = new Set<string>();
  const named = new Set<string>();
  for (const cell of cells) {
    questions.add(cell.prompt_id);
    const k = brandInCell(cell, key)?.k ?? 0;
    if (k > 0) named.add(cell.prompt_id);
    if (isWinPresence(k)) recommended.add(cell.prompt_id);
  }
  return { questions: questions.size, recommended: recommended.size, named: named.size };
}

export interface FixInput {
  /** Question-engine cells the fix should move. */
  readonly cells: number;
  readonly questions: number;
  readonly engines?: number;
  /** 1 to 3. */
  readonly severity: number;
  /** 0 to 1. */
  readonly confidence: number;
  /** 1 to 3. */
  readonly effort: number;
}

/** Fix score = (reach × severity × confidence) ÷ effort, reach = cells affected ÷ (Q × E). */
export function fixScore(input: FixInput): number {
  const engines = input.engines ?? ENGINES.length;
  if (!(input.questions > 0 && engines > 0)) throw new RangeError('a fix needs questions and engines');
  if (!(input.severity >= 1 && input.severity <= 3)) throw new RangeError('severity runs from 1 to 3');
  if (!(input.effort >= 1 && input.effort <= 3)) throw new RangeError('effort runs from 1 to 3');
  if (!(input.confidence >= 0 && input.confidence <= 1)) throw new RangeError('confidence runs from 0 to 1');
  const reach = input.cells / (input.questions * engines);
  return (reach * input.severity * input.confidence) / input.effort;
}

/** The audit's internal time target (F1): max over engines of t_e + extraction tail + render ≤ 10 minutes. */
export const AUDIT_TIME_LIMIT_MINUTES = 10;
export const AUDIT_EXTRACTION_TAIL_MINUTES = 0.5;
export const AUDIT_RENDER_MINUTES = 0.5;

export function auditTimeBudget(engineMinutes: Partial<Readonly<Record<Engine, number>>>): {
  readonly minutes: number;
  readonly within: boolean;
} {
  const slowest = Math.max(0, ...Object.values(engineMinutes).filter((m): m is number => m !== undefined));
  const minutes = slowest + AUDIT_EXTRACTION_TAIL_MINUTES + AUDIT_RENDER_MINUTES;
  return { minutes, within: minutes <= AUDIT_TIME_LIMIT_MINUTES };
}

/** Whether an audit's link was live inside its 10 minutes (Gate 1). */
export const auditInTime = (seconds: number): boolean => seconds <= AUDIT_TIME_LIMIT_MINUTES * 60;

/** An audit's measured cost stays this close to its plan (F1-18; step 10 section 7). */
export const AUDIT_COST_TOLERANCE = 0.15;

/** How far a cost is from its plan, as a share of the plan, and whether that is close enough. */
export function auditCostGap(
  costMicros: number,
  plannedMicros: number,
): { readonly share: number; readonly close: boolean } {
  if (!(plannedMicros > 0)) throw new RangeError('an audit is planned to cost something');
  const gap = costMicros - plannedMicros;
  return { share: gap / plannedMicros, close: Math.abs(gap) <= plannedMicros * AUDIT_COST_TOLERANCE };
}

/** One audit that ran to its published link. */
export interface AuditRun {
  /** From the start to the link. */
  readonly seconds: number;
  readonly costMicros: number;
  readonly plannedMicros: number;
}

/** Audits taken together, as Gate 1 asks; null before one has run. */
export function auditRecord(runs: readonly AuditRun[]): {
  readonly inTime: number;
  /** Half of them took this long or less. */
  readonly typicalSeconds: number;
  readonly longestSeconds: number;
  readonly costMicros: number;
  readonly cost: ReturnType<typeof auditCostGap>;
} | null {
  if (runs.length === 0) return null;
  const seconds = runs.map((run) => run.seconds).sort((a, b) => a - b);
  const costMicros = runs.reduce((sum, run) => sum + run.costMicros, 0);
  return {
    inTime: seconds.filter(auditInTime).length,
    typicalSeconds: seconds[Math.ceil(seconds.length / 2) - 1]!,
    longestSeconds: seconds.at(-1)!,
    costMicros,
    cost: auditCostGap(
      costMicros,
      runs.reduce((sum, run) => sum + run.plannedMicros, 0),
    ),
  };
}
