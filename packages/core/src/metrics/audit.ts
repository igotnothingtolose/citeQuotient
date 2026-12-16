import { ENGINES, RUNS_PER_CHECK, type Engine } from '../scope';
import { brandInCell, winnerOf, type Cell } from './gaps';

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
 * A lost question (F1): some rival wins on at least 2 engines, and the prospect appears in none of
 * the 3 runs on those engines. Cells are the question's cells, one per engine; any brand but the
 * prospect counts as a rival, since an audit finds the rivals in the answers.
 */
export function isLostQuestion(cells: readonly Cell[], prospectKey: string): boolean {
  const winsByBrand = new Map<string, Cell[]>();
  for (const cell of cells) {
    for (const brand of winnerOf(cell)?.brands ?? []) {
      if (brand.key === prospectKey) continue;
      winsByBrand.set(brand.key, [...(winsByBrand.get(brand.key) ?? []), cell]);
    }
  }
  for (const won of winsByBrand.values()) {
    if (won.length >= 2 && won.every((cell) => (brandInCell(cell, prospectKey)?.k ?? 0) === 0)) return true;
  }
  return false;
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
