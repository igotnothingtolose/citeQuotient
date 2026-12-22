import { NEW_RIVAL_PREVIOUS_SHARE, NEW_RIVAL_PREVIOUS_WEEKS, newBrandSignal } from './gaps';
import { isValid, type MetricAnswer, type MetricNewBrand } from './input';
import type { MetricRow } from './materialise';

/*
 * The new-brand queue's numbers (F4-07, F4-11; step 11 section 4.4): the names a week's non-branded
 * answers use that match no tracked brand's, how many answers and prompts use each, and which of them
 * reach the queue. The metrics job stores them with the week, so the queue, its history and step 14's
 * new-rival alert read the same counts.
 */

export interface NewBrandCount {
  readonly key: string;
  /** The name, as most answers write it. */
  readonly name: string;
  /** Valid answers using it, each counted once. */
  readonly answers: number;
  /** Prompts with at least one such answer. */
  readonly prompts: number;
  readonly seen_by: MetricNewBrand['seen_by'];
  /** The tracked brand those answers count for today, because the name contains one of its names. */
  readonly counts_for: string | null;
  /** In the queue: at least 2% of valid answers, or 3 or more prompts. */
  readonly queued: boolean;
}

export interface NewBrandCounts {
  /** The valid answers the counts are out of. */
  readonly valid: number;
  /** The most used first, by answers and then prompts. */
  readonly names: readonly NewBrandCount[];
}

type SeenBy = MetricNewBrand['seen_by'][number];

interface Tally {
  answers: number;
  readonly prompts: Set<string>;
  /** How answers write the name, with how many write it so. */
  readonly forms: Map<string, number>;
  readonly seen: Set<SeenBy>;
  countsFor: string | null;
}

const mostCommon = (counts: ReadonlyMap<string, number>): string =>
  [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0]?.[0] ?? '';

/** Every such name in these answers, counted once per answer. */
export function newBrandCounts(answers: readonly MetricAnswer[]): NewBrandCounts {
  const valid = answers.filter(isValid);
  const found = new Map<string, Tally>();
  for (const answer of valid) {
    const inAnswer = new Set<string>();
    for (const brand of answer.new_brands ?? []) {
      const entry: Tally = found.get(brand.key) ?? {
        answers: 0,
        prompts: new Set<string>(),
        forms: new Map<string, number>(),
        seen: new Set<SeenBy>(),
        countsFor: null,
      };
      for (const seen of brand.seen_by) entry.seen.add(seen);
      entry.countsFor ??= brand.counts_for;
      if (!inAnswer.has(brand.key)) {
        inAnswer.add(brand.key);
        entry.answers += 1;
        entry.prompts.add(answer.prompt_id);
        entry.forms.set(brand.name, (entry.forms.get(brand.name) ?? 0) + 1);
      }
      found.set(brand.key, entry);
    }
  }
  return {
    valid: valid.length,
    names: [...found]
      .map(([key, entry]) => ({
        key,
        name: mostCommon(entry.forms),
        answers: entry.answers,
        prompts: entry.prompts.size,
        seen_by: [...entry.seen].sort(),
        counts_for: entry.countsFor,
        queued: newBrandSignal({
          named: entry.answers,
          valid: valid.length,
          prompts: entry.prompts.size,
        }).queued,
      }))
      .sort((a, b) => b.answers - a.answers || b.prompts - a.prompts || a.name.localeCompare(b.name)),
  };
}

/** A week keeps at most this many names. */
export const NEW_BRANDS_STORED = 200;

/**
 * The names worth storing with a week: every queued one, and any in at least 1% of valid answers, so
 * a name missing from an earlier week was under 1% in it (what F7's new-rival rule asks).
 */
export const newBrandsToStore = (counts: NewBrandCounts): readonly NewBrandCount[] =>
  counts.names
    .filter((name) => name.queued || name.answers >= NEW_RIVAL_PREVIOUS_SHARE * counts.valid)
    .slice(0, NEW_BRANDS_STORED);

const isText = (value: unknown): value is string => typeof value === 'string';
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A stored `new_brands` row read back; null for any other row. */
export function storedNewBrandCounts(row: MetricRow): NewBrandCounts | null {
  if (row.metric !== 'new_brands' || row.grain !== 'week') return null;
  const names: NewBrandCount[] = [];
  for (const item of Array.isArray(row.detail?.names) ? (row.detail.names as unknown[]) : []) {
    if (typeof item !== 'object' || item === null) continue;
    const { key, name, answers, prompts, seen_by, counts_for, queued } = item as Record<string, unknown>;
    if (!isText(key) || !isText(name) || !isCount(answers) || !isCount(prompts)) continue;
    names.push({
      key,
      name,
      answers,
      prompts,
      seen_by: Array.isArray(seen_by)
        ? seen_by.filter((seen): seen is 'llm' | 'chatgpt' => seen === 'llm' || seen === 'chatgpt')
        : [],
      counts_for: isText(counts_for) ? counts_for : null,
      queued: queued === true,
    });
  }
  return { valid: row.result.n_valid, names };
}

/**
 * A name's share of valid answers in each of up to 4 weeks before `week`, oldest first; 0 where the
 * week stored no such name (under 1%). A week with no counts is left out: nobody looked.
 */
export function earlierShares(rows: readonly MetricRow[], week: string, key: string): number[] {
  return rows
    .filter((row) => row.week < week)
    .sort((a, b) => a.week.localeCompare(b.week))
    .flatMap((row) => storedNewBrandCounts(row) ?? [])
    .filter((counts) => counts.valid > 0)
    .slice(-NEW_RIVAL_PREVIOUS_WEEKS)
    .map((counts) => (counts.names.find((name) => name.key === key)?.answers ?? 0) / counts.valid);
}
