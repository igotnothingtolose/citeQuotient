import { isValid, type MetricAnswer, type MetricCitation } from './input';

/*
 * F4's source types behind a rival's wins (F4-05; decision S11-04). They are F3's source mix, each
 * site once per answer, told apart further: a rival's own site from the others', YouTube from Reddit,
 * and ranked lists from the rest of the third parties no list names. So each F3 share is the sum of
 * its kinds here, and the two screens never disagree.
 */

export const SOURCE_KINDS = [
  'review_site',
  'listicle',
  'news',
  'directory',
  'marketplace',
  'youtube',
  'reddit',
  'quora',
  'community',
  'business_profile',
  'own',
  'rival',
  'other',
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/**
 * The kinds whose sites go by a name that is no brand's that competes: a publisher's, a shop's or a
 * community's. The new-brand queue suggests ignoring such a name, and no alert calls it a rival.
 */
export const PUBLISHER_KINDS = [
  'review_site',
  'news',
  'directory',
  'marketplace',
  'youtube',
  'reddit',
  'quora',
  'community',
] as const satisfies readonly SourceKind[];
export type PublisherKind = (typeof PUBLISHER_KINDS)[number];

/** How many answers cite a kind of source, each site once per answer. */
export interface SourceCount {
  readonly kind: SourceKind;
  /** Whose site or profile it is, when it is a tracked brand's. */
  readonly brand_id: string | null;
  readonly count: number;
}

const COMMUNITY_KINDS: Readonly<Record<string, SourceKind>> = {
  'youtube.com': 'youtube',
  'youtu.be': 'youtube',
  'reddit.com': 'reddit',
  'redd.it': 'reddit',
  'quora.com': 'quora',
};

export function sourceKind(citation: MetricCitation): SourceKind {
  if (citation.kind === 'business_profile') return 'business_profile';
  if (citation.class === 'community') return COMMUNITY_KINDS[citation.site] ?? 'community';
  if (citation.class !== 'third_party') return citation.class;
  return citation.subtype ?? (citation.listicle ? 'listicle' : 'other');
}

const kindOrder = new Map<SourceKind, number>(SOURCE_KINDS.map((kind, index) => [kind, index]));

const mostFirst = (a: SourceCount, b: SourceCount): number =>
  b.count - a.count ||
  (kindOrder.get(a.kind) ?? 0) - (kindOrder.get(b.kind) ?? 0) ||
  (a.brand_id ?? '').localeCompare(b.brand_id ?? '');

/** Adds counts of the same kind and brand together, the most cited first. */
export function addSourceCounts(counts: Iterable<SourceCount>): SourceCount[] {
  const sums = new Map<string, SourceCount>();
  for (const entry of counts) {
    const key = `${entry.kind}\u0000${entry.brand_id ?? ''}`;
    sums.set(key, { ...entry, count: (sums.get(key)?.count ?? 0) + entry.count });
  }
  return [...sums.values()].sort(mostFirst);
}

/** The sources of these answers by kind, each site once per answer, as `sourceMix` counts them. */
export function sourceCounts(answers: readonly MetricAnswer[]): SourceCount[] {
  const counts: SourceCount[] = [];
  for (const answer of answers) {
    if (!isValid(answer)) continue;
    const seen = new Set<string>();
    for (const citation of answer.citations) {
      if (seen.has(citation.site)) continue;
      seen.add(citation.site);
      counts.push({ kind: sourceKind(citation), brand_id: citation.brand_id, count: 1 });
    }
  }
  return addSourceCounts(counts);
}

/** The same kinds from one rival's side: its own site, the client's, and other rivals'. */
export const WIN_SOURCE_KINDS = [
  'their_site',
  'client_site',
  'other_rival_site',
  'review_site',
  'listicle',
  'news',
  'directory',
  'marketplace',
  'youtube',
  'reddit',
  'quora',
  'community',
  'business_profile',
  'other',
] as const;
export type WinSourceKind = (typeof WIN_SOURCE_KINDS)[number];

export const WIN_SOURCE_LABELS: Readonly<Record<WinSourceKind, string>> = {
  their_site: 'own site',
  client_site: 'your own site',
  other_rival_site: 'other rivals’ sites',
  review_site: 'review sites',
  listicle: 'listicles',
  news: 'news',
  directory: 'directories',
  marketplace: 'marketplaces',
  youtube: 'YouTube',
  reddit: 'Reddit',
  quora: 'Quora',
  community: 'forums',
  business_profile: 'business profiles',
  other: 'other sites',
};

export interface WinSource {
  readonly kind: WinSourceKind;
  readonly count: number;
  /** Of every source these answers cite. */
  readonly share: number;
}

export interface WinSources {
  readonly total: number;
  /** The most cited kind first. */
  readonly sources: readonly WinSource[];
}

/** Source counts as one rival's: "review sites 46%, own site 28%". */
export function sourcesFor(rivalKey: string, counts: readonly SourceCount[]): WinSources {
  const sums = new Map<WinSourceKind, number>();
  let total = 0;
  for (const { kind, brand_id, count } of counts) {
    const seen: WinSourceKind =
      kind === 'own'
        ? 'client_site'
        : kind === 'rival'
          ? brand_id === rivalKey
            ? 'their_site'
            : 'other_rival_site'
          : kind;
    sums.set(seen, (sums.get(seen) ?? 0) + count);
    total += count;
  }
  const order = new Map<WinSourceKind, number>(WIN_SOURCE_KINDS.map((kind, index) => [kind, index]));
  return {
    total,
    sources: [...sums]
      .map(([kind, count]) => ({ kind, count, share: count / total }))
      .sort((a, b) => b.count - a.count || (order.get(a.kind) ?? 0) - (order.get(b.kind) ?? 0)),
  };
}

/** A summary names at most this many kinds, each at least this share of the sources. */
export const LEADING_SOURCES = 3;
export const LEADING_SOURCE_SHARE = 0.1;

/** The kinds worth naming in one line; always the first, however small its share. */
export const leadingSources = (mix: WinSources): readonly WinSource[] =>
  mix.sources
    .slice(0, LEADING_SOURCES)
    .filter((source, index) => index === 0 || source.share >= LEADING_SOURCE_SHARE);
