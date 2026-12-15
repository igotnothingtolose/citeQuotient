import type { CitationClass, CitationKind, SourceSubtype } from '@cq/core';
import { belongsTo, siteOf, withinDomain, withinPath, type Site } from './domains';
import { listedSource } from './lists';
import type { TrackedBrand } from './matcher';
import { ProfileMatcher } from './profiles';
import { bareHost, cleanUrl } from './urls';

/**
 * Citation classification and the answer's source flags (step 05 section 4.3; F3-01, F3-05,
 * F3-06, F3-07, F3-12, F3-13): rules, not the model. Each cited URL is cleaned, then classified in
 * order:
 *
 * 1. the project's own labels for a domain (an agency relabels a rival that is also a partner, or
 *    a site that is really a marketplace; F3-13, F3-14);
 * 2. own domains, their subdomains and country sites;
 * 3. rival domains (narrowed to a product path when one is set), with the same rule;
 * 4. the community list (Reddit, Quora, YouTube, forums);
 * 5. business profiles, matched to the client or a rival by business name (exact, then fuzzy;
 *    doubtful ones go to review and count as third party until a person decides);
 * 6. third party, with a sub-type from the fixed lists or from the per-domain classifier's cache
 *    (F3-12). A site neither knows is returned as unseen, for the classifier to label once.
 *
 * Brands are never found in citation titles: a brand that appears only in a source title is not a
 * mention (F3-13). Mentions come from the answer text alone (the alias matcher and the LLM pass);
 * the title stays visible in the source list.
 */

/** A cited source as the adapters store it (`answers.citations`). */
export interface CitationInput {
  readonly url: string | null;
  readonly title: string | null;
  readonly kind: CitationKind;
  /** 1-based order in the answer's source list. */
  readonly position: number;
}

/** A rival's domain, as `rival_domains` stores it. */
export interface RivalDomain {
  readonly brandId: string;
  readonly domain: string;
  /** Only URLs under this path count as the rival (`/crm` for a multi-product company). */
  readonly productPath?: string | null;
}

/** A project's own label for a domain, overriding every rule below it. */
export interface DomainLabel {
  readonly domain: string;
  readonly class: CitationClass;
  /** The rival (or client brand) the domain belongs to. */
  readonly brandId?: string | null;
  readonly subtype?: SourceSubtype | null;
}

/** What the per-domain classifier learned about a site (cached once per site, F3-12). */
export type LearnedSource =
  { readonly class: 'community' } | { readonly class: 'third_party'; readonly subtype: SourceSubtype | null };

/** Everything a project knows about sources. */
export interface ProjectSources {
  /** The client's domains (`project_domains.domain` and each checked `final_domain`). */
  readonly ownDomains: readonly string[];
  readonly rivalDomains: readonly RivalDomain[];
  readonly labels: readonly DomainLabel[];
  /** The client, its sub-brands and its rivals, for business profiles and the flags. */
  readonly brands: readonly TrackedBrand[];
}

/** Which rule classified a citation. */
export type ClassifiedBy =
  | 'label'
  | 'own_domain'
  | 'rival_domain'
  | 'community_list'
  | 'profile'
  | 'source_list'
  | 'learned'
  | 'default';

export interface ClassifiedCitation {
  readonly position: number;
  readonly kind: CitationKind;
  readonly title: string | null;
  /** The cleaned URL; null when the source had none or it was not an http(s) URL. */
  readonly url: string | null;
  /** The URL as the engine gave it, kept only when cleaning changed it. */
  readonly sourceUrl: string | null;
  /** Host without `www.`, and its registered domain. */
  readonly host: string | null;
  readonly site: string | null;
  readonly class: CitationClass;
  /** The client or rival brand the source belongs to (own and rival sources, matched profiles). */
  readonly brandId: string | null;
  readonly subtype: SourceSubtype | null;
  readonly by: ClassifiedBy;
  /** For a doubtful business profile: the brands it may belong to, waiting for review. */
  readonly reviewBrandIds: readonly string[] | null;
}

/**
 * A domain the answer cites, once per answer however many of its URLs are cited (F3-13): domain
 * shares count these, while the source list shows every URL. Business profiles are not domains
 * (they all live on google.com); they count through their brand.
 */
export interface CitedDomain {
  readonly host: string;
  readonly site: string;
  readonly class: CitationClass;
  readonly brandId: string | null;
  readonly subtype: SourceSubtype | null;
  /** How many of the answer's URLs are on this domain with this class. */
  readonly urls: number;
}

/** The answer-level source flags (F3-07). */
export interface CitationFlags {
  /** The engine showed no sources; step 06 leaves the answer out of citation denominators. */
  readonly noSources: boolean;
  /** An own source is cited (site or profile) but the client is not named. */
  readonly citedNotNamed: boolean;
  /** The client is named, the answer shows sources, and none of them is the client's. */
  readonly namedNotCited: boolean;
}

export interface CitationResult {
  readonly citations: readonly ClassifiedCitation[];
  readonly domains: readonly CitedDomain[];
  readonly flags: CitationFlags;
  /** Registered domains no list or cache knows, for the per-domain classifier (F3-12). */
  readonly unseenSites: readonly string[];
}

export interface ClassifyOptions {
  /** Brands the answer names (alias matcher and LLM pass), for the flags. */
  readonly named: ReadonlySet<string>;
  /** The per-domain classifier's cache, by registered domain. */
  readonly learned?: (site: string) => LearnedSource | undefined;
  /** The day the answer was captured (`YYYY-MM-DD`), for alias date ranges. */
  readonly on?: string | null;
}

interface Listed<T> {
  readonly site: Site;
  readonly value: T;
}

type Verdict = Pick<ClassifiedCitation, 'class' | 'brandId' | 'subtype' | 'by'>;

/** Classifies one project's citations; build once per project and reuse for every answer. */
export class SourceClassifier {
  private readonly own: readonly Site[];
  private readonly rivals: readonly Listed<RivalDomain>[];
  private readonly labels: readonly Listed<DomainLabel>[];
  private readonly clientIds: ReadonlySet<string>;
  private readonly profiles: ProfileMatcher;

  constructor(project: ProjectSources) {
    this.own = unique(project.ownDomains).map((domain) => siteOf(domain));
    this.rivals = project.rivalDomains.map((value) => ({ site: siteOf(value.domain), value }));
    this.labels = project.labels.map((value) => ({ site: siteOf(value.domain), value }));
    this.clientIds = new Set(
      project.brands.filter((brand) => brand.role === 'client').map((brand) => brand.id),
    );
    this.profiles = new ProfileMatcher(project.brands);
  }

  classify(citations: readonly CitationInput[], options: ClassifyOptions): CitationResult {
    const classified = [...citations]
      .sort((a, b) => a.position - b.position)
      .map((citation) => this.classifyOne(citation, options));

    const unseen = new Set<string>();
    const domains = new Map<string, CitedDomain>();
    for (const citation of classified) {
      if (citation.by === 'default' && citation.kind === 'website' && citation.site !== null) {
        unseen.add(citation.site);
      }
      if (citation.kind !== 'website' || citation.host === null || citation.site === null) continue;
      const key = `${citation.host} ${citation.class} ${citation.brandId ?? ''}`;
      const seen = domains.get(key);
      domains.set(key, {
        host: citation.host,
        site: citation.site,
        class: citation.class,
        brandId: citation.brandId,
        subtype: seen?.subtype ?? citation.subtype,
        urls: (seen?.urls ?? 0) + 1,
      });
    }

    const clientNamed = [...this.clientIds].some((id) => options.named.has(id));
    const ownCited = classified.some((citation) => citation.class === 'own');
    const noSources = classified.length === 0;
    return {
      citations: classified,
      domains: [...domains.values()],
      flags: {
        noSources,
        citedNotNamed: ownCited && !clientNamed,
        namedNotCited: clientNamed && !noSources && !ownCited,
      },
      unseenSites: [...unseen],
    };
  }

  private classifyOne(citation: CitationInput, options: ClassifyOptions): ClassifiedCitation {
    const url = cleanUrl(citation.url);
    const host = url ? bareHost(url.hostname) : null;
    const site = host === null ? null : siteOf(host);
    const base = {
      position: citation.position,
      kind: citation.kind,
      title: citation.title,
      url: url?.href ?? null,
      sourceUrl: url !== null && citation.url !== null && url.href !== citation.url ? citation.url : null,
      host,
      site: site?.site ?? null,
      reviewBrandIds: null,
    };

    if (citation.kind === 'business_profile') {
      // A profile is matched by name, not by its google.com link.
      const match = this.profiles.match(citation.title, options.on);
      if (match.status === 'matched') {
        const own = this.clientIds.has(match.brandId);
        return {
          ...base,
          class: own ? 'own' : 'rival',
          brandId: match.brandId,
          subtype: null,
          by: 'profile',
        };
      }
      return {
        ...base,
        class: 'third_party',
        brandId: null,
        subtype: null,
        by: 'profile',
        reviewBrandIds: match.status === 'review' ? match.brandIds : null,
      };
    }

    if (site === null || url === null) {
      return { ...base, class: 'third_party', brandId: null, subtype: null, by: 'default' };
    }
    return { ...base, ...this.websiteVerdict(site, url, options) };
  }

  private websiteVerdict(site: Site, url: URL, options: ClassifyOptions): Verdict {
    const label = mostSpecific(this.labels.filter((entry) => withinDomain(site.host, entry.site.host)));
    if (label) {
      const brandId = label.value.brandId ?? null;
      return {
        class: label.value.class,
        brandId: label.value.class === 'own' && brandId === null ? this.clientBrandId() : brandId,
        subtype: label.value.class === 'third_party' ? (label.value.subtype ?? null) : null,
        by: 'label',
      };
    }

    if (this.own.some((listed) => belongsTo(site, listed) !== null)) {
      return { class: 'own', brandId: this.clientBrandId(), subtype: null, by: 'own_domain' };
    }

    const rival = this.rivalFor(site, url);
    if (rival) return { class: 'rival', brandId: rival.brandId, subtype: null, by: 'rival_domain' };

    const listed = listedSource(site.host);
    if (listed?.class === 'community')
      return { class: 'community', brandId: null, subtype: null, by: 'community_list' };
    if (listed) return { class: 'third_party', brandId: null, subtype: listed.subtype, by: 'source_list' };

    const learned = options.learned?.(site.site);
    if (learned?.class === 'community')
      return { class: 'community', brandId: null, subtype: null, by: 'learned' };
    if (learned) return { class: 'third_party', brandId: null, subtype: learned.subtype, by: 'learned' };

    return { class: 'third_party', brandId: null, subtype: null, by: 'default' };
  }

  /** The one client brand, when a project has exactly one (sub-brands make it ambiguous). */
  private clientBrandId(): string | null {
    return this.clientIds.size === 1 ? ([...this.clientIds][0] ?? null) : null;
  }

  /** The rival a site belongs to: a host match beats a country site, then the longer product path. */
  private rivalFor(site: Site, url: URL): RivalDomain | undefined {
    let best: { rival: RivalDomain; rank: number } | undefined;
    for (const entry of this.rivals) {
      const how = belongsTo(site, entry.site);
      if (how === null) continue;
      const path = entry.value.productPath ?? null;
      if (path !== null && !withinPath(url.pathname, path)) continue;
      const rank = (how === 'host' ? 10_000 : 0) + entry.site.host.length * 100 + (path?.length ?? 0);
      if (best === undefined || rank > best.rank) best = { rival: entry.value, rank };
    }
    return best?.rival;
  }
}

function mostSpecific<T>(entries: readonly Listed<T>[]): Listed<T> | undefined {
  let best: Listed<T> | undefined;
  for (const entry of entries) {
    if (best === undefined || entry.site.host.length > best.site.host.length) best = entry;
  }
  return best;
}

function unique(domains: readonly string[]): string[] {
  return [...new Set(domains.map((domain) => bareHost(domain)).filter((domain) => domain !== ''))];
}
