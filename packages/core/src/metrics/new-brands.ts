import { NEW_RIVAL_PREVIOUS_SHARE, NEW_RIVAL_PREVIOUS_WEEKS, newBrandSignal } from './gaps';
import { isValid, type MetricAnswer, type MetricNewBrand, type MetricReviewItem } from './input';
import type { MetricRow } from './materialise';
import { previousWeek } from './planning';
import { SOURCE_KINDS, sourceKind, type SourceKind } from './sources';

/*
 * The new-brand queue's numbers (F4-07, F4-11; step 11 section 4.4): the names a week's non-branded
 * answers use that match no tracked brand's, how many answers and prompts use each, and which of them
 * reach the queue; and the names that may be a tracked brand's but count for none (F4-12). The metrics
 * job stores them with the week, so the queue, its history and step 14's new-rival alert read the same
 * counts.
 */

/** A website the same answers cite that goes by a name: SaaSReviewHub's is saasreviewhub.com. */
export interface NamedSite {
  readonly site: string;
  readonly kind: SourceKind;
  /** The tracked brand whose site it is. */
  readonly brand_id: string | null;
}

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
  /** What the name probably is: the publisher, or the brand, whose site it is. Null when none is cited. */
  readonly site: NamedSite | null;
  /** In the queue: at least 2% of valid answers, or 3 or more prompts. */
  readonly queued: boolean;
}

/** A name left out of every number because it is not certain whose it is. */
export interface DoubtfulName {
  readonly key: string;
  readonly name: string;
  readonly reason: MetricReviewItem['reason'];
  /** The brand it may be; two or more when they share it. */
  readonly brand_ids: readonly string[];
  readonly answers: number;
  readonly prompts: number;
}

export interface NewBrandCounts {
  /** The valid answers the counts are out of. */
  readonly valid: number;
  /** The most used first, by answers and then prompts. */
  readonly names: readonly NewBrandCount[];
  /** The same order. */
  readonly doubtful: readonly DoubtfulName[];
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

const mostUsed = (
  a: { readonly answers: number; readonly prompts: number; readonly name: string },
  b: { readonly answers: number; readonly prompts: number; readonly name: string },
): number => b.answers - a.answers || b.prompts - a.prompts || a.name.localeCompare(b.name);

/** Letters and digits alone, so "SaaS Review Hub" reads like saasreviewhub.com. */
const squeezed = (value: string): string =>
  value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

/** The websites these answers cite, by the names they go by: with their ending and without. */
function sitesByName(answers: readonly MetricAnswer[]): Map<string, NamedSite> {
  const sites = new Map<string, NamedSite>();
  for (const answer of answers)
    for (const citation of answer.citations) {
      if (citation.kind !== 'website') continue;
      // A brand's own blog publishes ranked lists too, so a listicle says nothing about whose site it is.
      const found: NamedSite = {
        site: citation.site,
        kind: sourceKind({ ...citation, listicle: false }),
        brand_id: citation.brand_id,
      };
      for (const name of [citation.site, citation.site.split('.')[0] ?? ''])
        if (!sites.has(squeezed(name))) sites.set(squeezed(name), found);
    }
  sites.delete('');
  return sites;
}

/** The names no answer could be counted for, each once per answer. */
function doubtfulNames(answers: readonly MetricAnswer[]): DoubtfulName[] {
  const found = new Map<
    string,
    Pick<DoubtfulName, 'key' | 'name' | 'reason'> & {
      readonly brands: Set<string>;
      readonly answers: Set<MetricAnswer>;
      readonly prompts: Set<string>;
    }
  >();
  for (const answer of answers)
    for (const { key, name, reason, brand_id } of answer.review ?? []) {
      const entry = found.get(`${reason} ${key}`) ?? {
        key,
        name,
        reason,
        brands: new Set<string>(),
        answers: new Set<MetricAnswer>(),
        prompts: new Set<string>(),
      };
      entry.brands.add(brand_id);
      entry.answers.add(answer);
      entry.prompts.add(answer.prompt_id);
      found.set(`${reason} ${key}`, entry);
    }
  return [...found.values()]
    .map(({ brands, answers: named, prompts, ...name }) => ({
      ...name,
      brand_ids: [...brands].sort(),
      answers: named.size,
      prompts: prompts.size,
    }))
    .sort(mostUsed);
}

/** Every such name in these answers, counted once per answer. */
export function newBrandCounts(answers: readonly MetricAnswer[]): NewBrandCounts {
  const valid = answers.filter(isValid);
  const sites = sitesByName(valid);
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
        site: sites.get(squeezed(mostCommon(entry.forms))) ?? null,
        queued: newBrandSignal({
          named: entry.answers,
          valid: valid.length,
          prompts: entry.prompts.size,
        }).queued,
      }))
      .sort(mostUsed),
    doubtful: doubtfulNames(valid),
  };
}

/** A week keeps at most this many names, and as many doubtful ones. */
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

/** The objects of a stored list; none when it is missing, as in rows from before it was kept. */
const objectsOf = (list: unknown): Record<string, unknown>[] =>
  Array.isArray(list)
    ? (list as unknown[]).filter(
        (item): item is Record<string, unknown> => typeof item === 'object' && item !== null,
      )
    : [];

function storedSite(value: unknown): NamedSite | null {
  const { site, kind, brand_id } = objectsOf([value])[0] ?? {};
  const known = SOURCE_KINDS.find((name) => name === kind);
  return isText(site) && known ? { site, kind: known, brand_id: isText(brand_id) ? brand_id : null } : null;
}

/** A stored `new_brands` row read back; null for any other row. */
export function storedNewBrandCounts(row: MetricRow): NewBrandCounts | null {
  if (row.metric !== 'new_brands' || row.grain !== 'week') return null;
  const names: NewBrandCount[] = [];
  for (const item of objectsOf(row.detail?.names)) {
    const { key, name, answers, prompts, seen_by, counts_for, site, queued } = item;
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
      site: storedSite(site),
      queued: queued === true,
    });
  }
  const doubtful: DoubtfulName[] = [];
  for (const { key, name, reason, brand_ids, answers, prompts } of objectsOf(row.detail?.doubtful)) {
    if (!isText(key) || !isText(name) || !isCount(answers) || !isCount(prompts)) continue;
    if (reason !== 'no_context_word' && reason !== 'shared_alias') continue;
    const brands = Array.isArray(brand_ids) ? brand_ids.filter(isText) : [];
    doubtful.push({ key, name, reason, brand_ids: brands, answers, prompts });
  }
  return { valid: row.result.n_valid, names, doubtful };
}

/**
 * A name's share of valid answers in each of the 4 weeks right before `week`, oldest first, as
 * `newRivalAlert` takes them: 0 where the week stored no such name (under 1%), null where nobody
 * counted, because the project was paused or the week is from before names were counted.
 */
export function earlierShares(rows: readonly MetricRow[], week: string, key: string): (number | null)[] {
  const weeks: string[] = [];
  for (let at = previousWeek(week); weeks.length < NEW_RIVAL_PREVIOUS_WEEKS; at = previousWeek(at))
    weeks.unshift(at);
  return weeks.map((earlier) => {
    const [counts] = rows
      .filter((row) => row.week === earlier)
      .flatMap((row) => storedNewBrandCounts(row) ?? []);
    if (!counts || counts.valid === 0) return null;
    return (counts.names.find((name) => name.key === key)?.answers ?? 0) / counts.valid;
  });
}
