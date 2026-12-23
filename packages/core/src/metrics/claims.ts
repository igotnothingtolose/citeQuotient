import type { FactField, StoredClaim } from '../extraction';
import { dayStart } from '../reports';
import { ENGINES, type Engine } from '../scope';
import { weekKey } from './reports';

/*
 * Wrong facts (F1-14, F2-14, F6-04): claims about the client that contradict its facts, counted over
 * the runs of one question on one engine. One run saying something odd is the ordinary variation
 * between runs; the same claim in 2 of 3 runs is what the engine tells people. A report also says
 * which of them engines have stopped repeating, and since when.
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

// Over time ---------------------------------------------------------------------------------------

/** The claims of one valid answer, with the day its check was scheduled for (`YYYY-MM-DD`). */
export interface DatedClaims extends ClaimsOfAnswer {
  readonly checked_on: string;
}

/** One wrong fact on one engine, over the weeks looked at. */
export interface ClaimStory {
  readonly engine: Engine;
  readonly fact_field: FactField;
  /** The claim and its sentence as they were last said. */
  readonly claimed_value: string;
  readonly quote: string;
  /** The questions it was repeated on. */
  readonly prompt_ids: readonly string[];
  /** The last day a run said it. */
  readonly last_seen: string;
  /** Runs that say it in the latest week of those questions, of their valid runs: 0 when it is gone. */
  readonly runs: number;
  readonly of: number;
}

/**
 * The wrong facts each engine repeated in some week (in 2 or more runs of one question), and whether
 * it still says them (F2-14, F6-04). One it no longer says keeps the day it was last seen: "not seen on
 * ChatGPT since 19 Nov". A question without an answer since then says nothing either way, so its last
 * answers stand. Those still said come first, the most repeated first.
 */
export function claimStories(answers: readonly DatedClaims[]): ClaimStory[] {
  const weeks = new Map<string, DatedClaims[]>();
  for (const answer of answers) {
    const week = weekKey(dayStart(answer.checked_on));
    weeks.set(week, [...(weeks.get(week) ?? []), answer]);
  }
  const says = (answer: DatedClaims, field: FactField, key: string): StoredClaim | undefined =>
    answer.claims.find(
      (claim) =>
        claim.contradicts && claim.fact_field === field && claimKey(field, claim.claimed_value) === key,
    );

  const stories = new Map<string, { engine: Engine; field: FactField; key: string; prompts: Set<string> }>();
  for (const week of [...weeks.keys()].sort()) {
    for (const claim of repeatedWrongFacts(weeks.get(week) ?? [])) {
      const key = claimKey(claim.fact_field, claim.claimed_value);
      const id = `${claim.engine}\u0000${claim.fact_field}\u0000${key}`;
      const story = stories.get(id) ?? {
        engine: claim.engine,
        field: claim.fact_field,
        key,
        prompts: new Set<string>(),
      };
      story.prompts.add(claim.prompt_id);
      stories.set(id, story);
    }
  }

  return [...stories.values()]
    .map(({ engine, field, key, prompts }): ClaimStory => {
      const asked = answers.filter((answer) => answer.engine === engine && prompts.has(answer.prompt_id));
      const saying = asked
        .flatMap((answer) => {
          const claim = says(answer, field, key);
          return claim ? [{ answer, claim }] : [];
        })
        .sort(
          (a, b) => a.answer.checked_on.localeCompare(b.answer.checked_on) || b.answer.run - a.answer.run,
        );
      const last = saying.at(-1);
      const latest = [...prompts].flatMap((prompt) => {
        const own = asked.filter((answer) => answer.prompt_id === prompt);
        const week = own
          .map((answer) => weekKey(dayStart(answer.checked_on)))
          .sort()
          .at(-1);
        return own.filter((answer) => weekKey(dayStart(answer.checked_on)) === week);
      });
      return {
        engine,
        fact_field: field,
        claimed_value: last?.claim.claimed_value.trim() ?? key,
        quote: last?.claim.quote ?? '',
        prompt_ids: [...prompts],
        last_seen: last?.answer.checked_on ?? '',
        runs: latest.filter((answer) => says(answer, field, key)).length,
        of: latest.length,
      };
    })
    .sort(
      (a, b) =>
        b.runs - a.runs ||
        b.last_seen.localeCompare(a.last_seen) ||
        ENGINES.indexOf(a.engine) - ENGINES.indexOf(b.engine) ||
        a.claimed_value.localeCompare(b.claimed_value),
    );
}
