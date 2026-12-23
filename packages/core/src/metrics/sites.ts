import type { CitationKind } from '../answers';
import type { CitationClass, SourceSubtype } from '../citations';
import { ENGINES, type Engine } from '../scope';
import { isValid, metricAnswerOf, namedIn, type MetricAnswer, type StoredRun } from './input';

/*
 * The sites and pages answers cite, and who each site helps (F1-10, F1-14, F5-02). The audit shows
 * them in step 10 and step 12's source gaps read the same functions. A site or page counts once per
 * answer however often the answer cites it, as in the source mix (F3-11). Callers pass the
 * non-branded answers: a question that names the client all but guarantees the mention.
 */

/** Who a cited site helps (F5-02). */
export const SITE_LABELS = ['missing', 'shared', 'unique'] as const;
export type SiteLabel = (typeof SITE_LABELS)[number];

export const SITE_LABEL_NAMES: Readonly<Record<SiteLabel, string>> = {
  missing: 'Missing',
  shared: 'Shared',
  unique: 'Unique',
};

/** A site cited in fewer answers than this stays unlabelled (F5-02). */
export const SITE_LABEL_MIN_ANSWERS = 3;

/** m_s = answers citing the site that name the client ÷ answers citing it (F5-02). */
export const siteShare = (citing: number, naming: number): number => (citing === 0 ? 0 : naming / citing);

/** m_s of 0 is Missing, 1 is Unique, anything between is Shared; null under 3 citing answers. */
export function siteLabelOf(citing: number, naming: number): SiteLabel | null {
  if (citing < SITE_LABEL_MIN_ANSWERS) return null;
  if (naming === 0) return 'missing';
  return naming === citing ? 'unique' : 'shared';
}

export interface CitedSite {
  /** The registered domain, or `profile:<name>` for a business profile. */
  readonly site: string;
  readonly kind: CitationKind;
  readonly class: CitationClass;
  readonly subtype: SourceSubtype | null;
  /** The brand an own or rival site belongs to. */
  readonly brand_id: string | null;
  /** Valid answers citing it: the "Citations" a report shows. */
  readonly answers: number;
  /** Of those, the answers that name the client. */
  readonly naming: number;
  readonly label: SiteLabel | null;
  readonly prompts: readonly string[];
  readonly engines: readonly Engine[];
}

/** The answers a count is made of, as the caller passed them: what a screen opens behind it (F2-17). */
export interface Citing<T> {
  readonly citing: readonly T[];
}

const inEngineOrder = (engines: ReadonlySet<Engine>): Engine[] =>
  ENGINES.filter((engine) => engines.has(engine));

/** Every site the valid answers cite, the most cited first. */
export function citedSites<T extends MetricAnswer>(
  answers: readonly T[],
  clientKey: string,
): (CitedSite & Citing<T>)[] {
  const sites = new Map<
    string,
    {
      first: Pick<CitedSite, 'site' | 'kind' | 'class' | 'subtype' | 'brand_id'>;
      citing: T[];
      naming: number;
      prompts: Set<string>;
      engines: Set<Engine>;
    }
  >();
  for (const answer of answers) {
    if (!isValid(answer)) continue;
    const names = namedIn(answer, clientKey) !== undefined;
    const seen = new Set<string>();
    for (const citation of answer.citations) {
      if (seen.has(citation.site)) continue;
      seen.add(citation.site);
      const entry = sites.get(citation.site) ?? {
        first: {
          site: citation.site,
          kind: citation.kind,
          class: citation.class,
          subtype: citation.subtype,
          brand_id: citation.brand_id,
        },
        citing: [],
        naming: 0,
        prompts: new Set<string>(),
        engines: new Set<Engine>(),
      };
      entry.citing.push(answer);
      if (names) entry.naming += 1;
      entry.prompts.add(answer.prompt_id);
      entry.engines.add(answer.engine);
      sites.set(citation.site, entry);
    }
  }
  return [...sites.values()]
    .map(({ first, citing, naming, prompts, engines }) => ({
      ...first,
      answers: citing.length,
      naming,
      label: siteLabelOf(citing.length, naming),
      prompts: [...prompts],
      engines: inEngineOrder(engines),
      citing,
    }))
    .sort((a, b) => b.answers - a.answers || a.site.localeCompare(b.site));
}

export interface CitedPage {
  /** What made two links one page: the caller's normalised URL. */
  readonly key: string;
  readonly url: string;
  readonly title: string | null;
  readonly host: string | null;
  readonly site: string;
  readonly class: CitationClass;
  readonly subtype: SourceSubtype | null;
  /** Valid answers citing the page. */
  readonly answers: number;
  /** The questions those answers were given to, and the engines that gave them. */
  readonly prompts: readonly string[];
  readonly engines: readonly Engine[];
}

/** Sites that are neither the client's nor a rival's: where a brand can be listed (F1-10, F5-01). */
export const isThirdParty = (kind: CitationClass): boolean => kind === 'third_party' || kind === 'community';

/**
 * Every web page the valid answers cite, the most cited first, then the one cited for most
 * questions. `keyOf` says when two links are one page (the page fetcher's normalised URL).
 */
export function citedPages<T extends StoredRun>(
  runs: readonly T[],
  keyOf: (url: string) => string = (url) => url,
): (CitedPage & Citing<T>)[] {
  const pages = new Map<
    string,
    {
      first: Omit<CitedPage, 'title' | 'answers' | 'prompts' | 'engines'>;
      title: string | null;
      citing: T[];
      prompts: Set<string>;
      engines: Set<Engine>;
    }
  >();
  for (const run of runs) {
    if (!isValid(metricAnswerOf(run))) continue;
    const seen = new Set<string>();
    for (const citation of run.extraction?.citations ?? []) {
      if (citation.kind !== 'website' || citation.url === null || citation.site === null) continue;
      const key = keyOf(citation.url);
      const entry = pages.get(key) ?? {
        first: {
          key,
          url: citation.url,
          host: citation.host,
          site: citation.site,
          class: citation.class,
          subtype: citation.subtype,
        },
        title: null,
        citing: [],
        prompts: new Set<string>(),
        engines: new Set<Engine>(),
      };
      entry.title ??= citation.title?.trim() || null;
      if (!seen.has(key)) {
        seen.add(key);
        entry.citing.push(run);
        entry.prompts.add(run.prompt_id);
        entry.engines.add(run.engine);
      }
      pages.set(key, entry);
    }
  }
  return [...pages.values()]
    .map(({ first, title, citing, prompts, engines }) => ({
      ...first,
      title,
      answers: citing.length,
      prompts: [...prompts],
      engines: inEngineOrder(engines),
      citing,
    }))
    .sort(
      (a, b) => b.answers - a.answers || b.prompts.length - a.prompts.length || a.url.localeCompare(b.url),
    );
}
