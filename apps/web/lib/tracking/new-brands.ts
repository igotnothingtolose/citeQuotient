import {
  NEW_BRAND_PROMPTS,
  NEW_RIVAL_PREVIOUS_SHARE,
  earlierShares,
  formatPercent,
  storedNewBrandCounts,
  type DoubtfulName,
  type MetricRow,
  type NewBrandCount,
  type NewBrandCounts,
  type PublisherKind,
  type SourceKind,
} from '@cq/core';
import { fold } from '@cq/extraction/text';
import { ownerOf, sameName, type TrackedBrand } from '../workspaces/aliases';
import type { IgnoredItem } from '../workspaces/queue';
import {
  NOT_COUNTED,
  QUEUE_BAR,
  times,
  type BrandChoice,
  type DoubtLine,
  type QueueLine,
  type QueueSuggestion,
  type QueueView,
} from './queue-words';

/*
 * The new-brand queue as the Competitors page shows it (step 11 section 4.4; F4-07, F4-08, F4-11).
 * The counts are the metric layer's, stored with the week (S11-06). What is added here is what a
 * person needs to decide: what the name probably is and why. A name decided on a moment ago is left
 * out at once, before the past answers are read again; and an evidence card can ask for a name that
 * is not in the queue (S09-05).
 */

/** The brands of a project a name can be merged into, the client first. */
export function brandChoices(brands: readonly TrackedBrand[]): BrandChoice[] {
  const top = brands.filter((brand) => brand.parent_brand_id === null);
  return top.flatMap((brand) => [
    {
      id: brand.id,
      name: brand.name,
      label: brand.role === 'client' ? `${brand.name} (client)` : brand.name,
      client: brand.role === 'client',
      product: false,
    },
    ...brands
      .filter((product) => product.parent_brand_id === brand.id)
      .map((product) => ({
        id: product.id,
        name: product.name,
        label: `${product.name} (product of ${brand.name})`,
        client: brand.role === 'client',
        product: true,
      })),
  ]);
}

/** Sites whose name is a publisher's, a shop's or a community's, not a brand's that competes. */
const PUBLISHERS: Readonly<Partial<Record<SourceKind, string>>> = {
  review_site: 'review site',
  news: 'news site',
  directory: 'directory',
  marketplace: 'marketplace',
  youtube: 'community site',
  reddit: 'community site',
  quora: 'community site',
  community: 'community site',
} satisfies Record<PublisherKind, string>;

const squeezed = (name: string): string => fold(name).replace(/[^\p{L}\p{M}\p{N}]/gu, '');
const wordsOf = (name: string): string[] => fold(name).split(/\s+/).filter(Boolean);

/**
 * Whether a name is one of the brand's written together or apart ("Pipe-Loop"), or its own name cut
 * short ("Kestrel" of Kestrel Sales).
 */
function readsLike(name: string, brand: TrackedBrand): boolean {
  const joined = squeezed(name);
  if (joined.length < 3) return false;
  if ([brand.name, ...brand.aliases.map((alias) => alias.alias)].some((known) => squeezed(known) === joined))
    return true;
  const words = wordsOf(name);
  const own = wordsOf(brand.name);
  return words.length < own.length && words.every((word, index) => own[index] === word);
}

/** The tracked brand a name probably belongs to, and what says so. */
function likelyBrand(
  count: Pick<NewBrandCount, 'name' | 'counts_for' | 'site'>,
  brands: readonly TrackedBrand[],
): { readonly brand: TrackedBrand; readonly why: string } | null {
  const byId = (id: string | null) => brands.find((brand) => brand.id === id);
  const counted = byId(count.counts_for);
  if (counted)
    return { brand: counted, why: `Contains ${counted.name}’s name, so its answers count for it today` };
  const owner = byId(count.site?.brand_id ?? null);
  if (owner && count.site) return { brand: owner, why: `${count.site.site} is ${owner.name}’s website` };
  const alike = brands.find((brand) => readsLike(count.name, brand));
  return alike ? { brand: alike, why: `Reads like ${alike.name}` } : null;
}

/**
 * "Under 1% of answers in each of the previous 4 weeks": whether the name is new, by the weeks right
 * before this one, as far back as each was counted; null when the week before was not.
 */
function historyWords(shares: readonly (number | null)[]): string | null {
  const counted = shares.slice(shares.lastIndexOf(null) + 1).filter((share) => share !== null);
  const last = counted.at(-1);
  if (last === undefined) return null;
  const bar = `Under ${formatPercent(NEW_RIVAL_PREVIOUS_SHARE, 0)} of answers`;
  if (last >= NEW_RIVAL_PREVIOUS_SHARE) return `${formatPercent(last)} of answers the week before`;
  const quiet = counted.every((share) => share < NEW_RIVAL_PREVIOUS_SHARE);
  return quiet && counted.length > 1
    ? `${bar} in each of the previous ${counted.length} weeks`
    : `${bar} the week before`;
}

/** ChatGPT names brands itself, which the candidates are checked against (F4-11). */
function listWords(seenBy: NewBrandCount['seen_by']): string | null {
  if (!seenBy.includes('chatgpt')) return null;
  return seenBy.includes('llm')
    ? 'ChatGPT’s own brand list has it too'
    : 'Only ChatGPT’s own brand list has it, so check that it is a brand';
}

/** What a name probably is, and why: a tracked brand's, a publisher's, or a brand nobody tracks. */
function judged(
  count: Pick<NewBrandCount, 'name' | 'counts_for' | 'site'>,
  brands: readonly TrackedBrand[],
): { readonly suggestion: QueueSuggestion; readonly why: string | null } {
  const likely = likelyBrand(count, brands);
  if (likely)
    return {
      suggestion: { action: 'merge', text: `Merge into ${likely.brand.name}`, brandId: likely.brand.id },
      why: likely.why,
    };
  const publisher = count.site && PUBLISHERS[count.site.kind];
  if (count.site && publisher)
    return {
      suggestion: { action: 'ignore', text: `Ignore: ${publisher}`, brandId: null },
      why: `The answers also cite ${count.site.site}, a ${publisher}`,
    };
  return { suggestion: { action: 'rival', text: 'Add as rival', brandId: null }, why: null };
}

const sentences = (parts: readonly (string | null)[]): string =>
  parts.flatMap((part) => (part === null ? [] : `${part}.`)).join(' ');

function lineOf(
  count: NewBrandCount,
  valid: number,
  brands: readonly TrackedBrand[],
  shares: readonly (number | null)[],
): QueueLine {
  const { suggestion, why } = judged(count, brands);
  return {
    key: count.key,
    name: count.name,
    count: count.answers,
    answers: `${count.answers} (${formatPercent(count.answers / valid)})`,
    prompts: String(count.prompts),
    why: sentences([
      count.queued ? null : BELOW,
      // Its own reason says enough; without one, whether the name is new does.
      why ??
        (count.queued
          ? (historyWords(shares) ?? `Named in ${times(count.prompts, 'prompt')} this week`)
          : null),
      listWords(count.seen_by),
    ]),
    suggestion,
    countsFor: brands.some((brand) => brand.id === count.counts_for) ? count.counts_for : null,
    site: count.site?.kind === 'other' ? count.site.site : null,
    below: !count.queued,
  };
}

const BELOW = `Below the queue’s bar of ${QUEUE_BAR}, so it was not queued`;

/** A name an answer uses that the week kept no count of: too rare, or the week was never counted. */
function uncountedLine(
  name: string,
  counts: NewBrandCounts | null,
  brands: readonly TrackedBrand[],
): QueueLine {
  const { suggestion, why } = judged({ name, counts_for: null, site: null }, brands);
  const counted = counts !== null && counts.valid > 0;
  return {
    key: `asked ${fold(name)}`,
    name,
    count: null,
    // A week keeps every name in at least 1% of its answers or in 3 prompts.
    answers: counted ? `Under ${formatPercent(NEW_RIVAL_PREVIOUS_SHARE, 0)}` : NOT_COUNTED,
    prompts: counted ? `Under ${NEW_BRAND_PROMPTS}` : NOT_COUNTED,
    why: sentences([counted ? BELOW : 'The names of this week are not counted yet', why]),
    suggestion,
    countsFor: null,
    site: null,
    below: true,
  };
}

/** "Loop" in 5 answers across 3 prompts without one of its context words nearby. */
function doubtLine(doubt: DoubtfulName, brands: readonly TrackedBrand[]): DoubtLine | null {
  const known = brands.filter((brand) => doubt.brand_ids.includes(brand.id));
  if (known.length === 0) return null;
  const names = known.map((brand) => brand.name);
  const where = `in ${times(doubt.answers, 'answer')} across ${times(doubt.prompts, 'prompt')}`;
  return {
    key: `${doubt.reason} ${doubt.key}`,
    name: doubt.name,
    text:
      doubt.reason === 'shared_alias'
        ? `${where}. ${names.join(' and ')} both go by it, so it counts for neither.`
        : `${where} without one of its context words nearby, so not counted for ${names.join(' or ')}.`,
    card: known.some((brand) => brand.role === 'client') ? 'aliases' : 'rivals',
  };
}

/**
 * The queue of one week. `rows` are the project's `new_brands` rows of that week and the weeks before
 * it; `asked` is a name an evidence card sent.
 */
export function queueView({
  rows,
  week,
  brands,
  ignored,
  asked = null,
}: {
  rows: readonly MetricRow[];
  week: string;
  brands: readonly TrackedBrand[];
  ignored: readonly IgnoredItem[];
  asked?: string | null;
}): QueueView {
  const row = rows.find((candidate) => candidate.week === week);
  const counts = row ? storedNewBrandCounts(row) : null;
  const valid = counts?.valid ?? 0;
  const undecided = (name: string): boolean =>
    ownerOf(brands, name) === null && !ignored.some((item) => sameName(item.name, name));
  const line = (count: NewBrandCount) => lineOf(count, valid, brands, earlierShares(rows, week, count.key));
  const waiting = (counts?.names ?? []).filter((count) => undecided(count.name));
  const lines = waiting.filter((count) => count.queued).map(line);

  let focus: string | null = null;
  let settled: string | null = null;
  if (asked !== null) {
    const owner = ownerOf(brands, asked);
    const item = ignored.find((entry) => sameName(entry.name, asked));
    const queued = lines.find((entry) => sameName(entry.name, asked));
    const counted = waiting.find((entry) => sameName(entry.name, asked));
    if (owner)
      settled = sameName(owner.name, asked)
        ? `This project already tracks ${owner.name}, so there is nothing to decide.`
        : `“${asked}” already counts as ${owner.name}, so there is nothing to decide.`;
    else if (item)
      settled = `“${asked}” is on this project’s ignore list, so it is not queued. Put it back below to decide again.`;
    else if (queued) focus = queued.key;
    else {
      const found = counted ? line(counted) : uncountedLine(asked, counts, brands);
      focus = found.key;
      lines.unshift(found);
    }
  }
  return {
    valid: counts?.valid ?? null,
    lines,
    doubtful: (counts?.doubtful ?? []).flatMap((doubt) => doubtLine(doubt, brands) ?? []),
    // A name that became a brand's since counts for it whatever the list still holds (S11-09).
    ignored: ignored.filter((item) => ownerOf(brands, item.name) === null),
    brands: brandChoices(brands),
    focus,
    settled,
  };
}
