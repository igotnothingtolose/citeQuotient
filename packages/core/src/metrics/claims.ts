import type { FactField, StoredClaim } from '../extraction';
import type { Engine } from '../scope';

/*
 * Wrong facts (F1-14, F2-14): claims about the client that contradict its facts, counted over the
 * runs of one question on one engine. One run saying something odd is the ordinary variation between
 * runs; the same claim in 2 of 3 runs is what the engine tells people.
 */

/** The same wrong claim must turn up in this many runs of a question on an engine. */
export const REPEATED_CLAIM_RUNS = 2;

/** The claims of one valid answer. */
export interface ClaimsOfAnswer {
  readonly prompt_id: string;
  readonly engine: Engine;
  readonly run: number;
  readonly claims: readonly StoredClaim[];
}

export interface RepeatedClaim {
  readonly prompt_id: string;
  readonly engine: Engine;
  readonly fact_field: FactField;
  /** The claim as the first run words it. */
  readonly claimed_value: string;
  /** The sentence it was said in, word for word, from that run. */
  readonly quote: string;
  /** Runs that say it, of the valid runs: "3 of 3 runs". */
  readonly runs: number;
  readonly of: number;
}

const DEVANAGARI_ZERO = 0x0966;

/** Digits of other scripts as 0–9, and thousands separators gone: "₹१,४९९" reads 1499. */
function plainNumbers(value: string): string[] {
  const ascii = value.replace(/[\u0966-\u096F]/g, (digit) =>
    String((digit.codePointAt(0) ?? DEVANAGARI_ZERO) - DEVANAGARI_ZERO),
  );
  return (ascii.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((number) => number.replaceAll(',', ''));
}

/**
 * What makes two claims the same one: a price or a year by its numbers ("₹499 a month" and "Rs 499
 * per month"), anything else by its words.
 */
export function claimKey(field: FactField, value: string): string {
  if (field === 'price' || field === 'founding_year') {
    const numbers = plainNumbers(value);
    if (numbers.length > 0) return numbers.join(' ');
  }
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim();
}

/** Contradicting claims said in 2 or more runs of one question on one engine, the most repeated first. */
export function repeatedWrongFacts(answers: readonly ClaimsOfAnswer[]): RepeatedClaim[] {
  const runsOf = new Map<string, Set<number>>();
  const claims = new Map<string, { first: Omit<RepeatedClaim, 'runs' | 'of'>; runs: Set<number> }>();
  for (const answer of answers) {
    const cell = `${answer.prompt_id}\u0000${answer.engine}`;
    runsOf.set(cell, (runsOf.get(cell) ?? new Set<number>()).add(answer.run));
    for (const claim of answer.claims) {
      if (!claim.contradicts) continue;
      const key = `${cell}\u0000${claim.fact_field}\u0000${claimKey(claim.fact_field, claim.claimed_value)}`;
      const entry = claims.get(key) ?? {
        first: {
          prompt_id: answer.prompt_id,
          engine: answer.engine,
          fact_field: claim.fact_field,
          claimed_value: claim.claimed_value.trim(),
          quote: claim.quote,
        },
        runs: new Set<number>(),
      };
      entry.runs.add(answer.run);
      claims.set(key, entry);
    }
  }
  return [...claims.values()]
    .filter((claim) => claim.runs.size >= REPEATED_CLAIM_RUNS)
    .map(({ first, runs }) => ({
      ...first,
      runs: runs.size,
      of: runsOf.get(`${first.prompt_id}\u0000${first.engine}`)?.size ?? runs.size,
    }))
    .sort((a, b) => b.runs - a.runs);
}
