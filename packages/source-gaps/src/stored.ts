import { AI_CRAWLERS, CRAWLER_STATUSES } from '@cq/audit/crawlers';
import type { CrawlerAccess, CrawlerStatus, CrawlerToken, LlmsTxtState } from '@cq/audit/crawlers';
import {
  FACT_FIELDS,
  VERDICTS,
  claimKey,
  cutText,
  type FactField,
  type FixEvidence,
  type Freshness,
} from '@cq/core';

/**
 * What the worker stores of a checked page, a site check, a fix's brief and its before and after, and
 * what the screens read back: `source_pages.named`, `site_checks.findings`, `fixes.brief` and
 * `fixes.evidence`. JSON from the database is read here field by field, and a row that does not have
 * the shape reads as nothing rather than breaking a page.
 */

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const listOf = <T>(value: unknown, read: (item: Record<string, unknown>) => T | null): T[] =>
  (Array.isArray(value) ? (value as unknown[]) : []).flatMap((item) => {
    const fields = record(item);
    const got = fields === null ? null : read(fields);
    return got === null ? [] : [got];
  });
const textOr = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? (value as unknown[]) : []).filter(
    (item): item is string => typeof item === 'string',
  );
const oneOf = <T extends string>(value: unknown, all: readonly T[]): T | null =>
  all.find((each) => each === value) ?? null;
const numberOr = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

// A page of somebody else's -----------------------------------------------------------------------

/** A brand a page names: a tracked one by its id, or null for one nobody tracks. */
export interface NamedBrand {
  readonly id: string | null;
  readonly name: string;
}

export const readNamed = (value: unknown): NamedBrand[] =>
  listOf(value, ({ id, name }) => {
    const said = textOr(name);
    return said === null ? null : { id: textOr(id), name: said };
  });

// The client's own site ---------------------------------------------------------------------------

/** The schema types a site check looks for (F5-07). */
export const SCHEMA_TYPES = [
  'Organization',
  'SoftwareApplication',
  'Product',
  'FAQPage',
  'LocalBusiness',
] as const;
export type SchemaType = (typeof SCHEMA_TYPES)[number];

/** What a page of the client's was read as: a key page, or one that answers cite. */
export const SITE_PAGE_ROLES = [
  'home',
  'about',
  'pricing',
  'services',
  'contact',
  'comparison',
  'faq',
  'cited',
] as const;
export type SitePageRole = (typeof SITE_PAGE_ROLES)[number];

export interface SitePageFinding {
  readonly role: SitePageRole;
  readonly url: string;
  /** `missing`: none of the usual addresses has it. */
  readonly state: 'read' | 'missing' | 'not_checked';
  /** Why it could not be read, as the fetcher says it. */
  readonly reason: string | null;
}

/** There, not there, or not something this check could see (SP-35). */
export const PRESENCES = ['present', 'missing', 'not_checked'] as const;
export type Presence = (typeof PRESENCES)[number];

export interface SchemaFinding {
  readonly type: SchemaType;
  /** `not_needed`: another type says it already; `optional`: only some businesses have use for it. */
  readonly state: Presence | 'not_needed' | 'optional';
  /** The page it was found on. */
  readonly url: string | null;
}

/** A page of the client's own that says something else than its facts sheet. */
export interface FactConflict {
  readonly field: FactField;
  /** The facts sheet's word. */
  readonly sheet: string;
  /** The page's, in a few words: "₹499 a month". */
  readonly says: string;
  /** And the sentence it stands in, exactly. */
  readonly quote: string;
  readonly url: string;
}

export interface PageDateFinding {
  readonly url: string;
  /** The day it was last updated, `YYYY-MM-DD`; null when the page gives no date. */
  readonly updated: string | null;
  readonly from: 'header' | 'schema' | null;
  readonly state: Freshness;
}

/** A page's path, without the slash at its end: "/pricing". */
export function pathOf(url: string): string {
  try {
    return new URL(url).pathname.replace(/\/+$/, '') || '/';
  } catch {
    return url;
  }
}

/** Facts that are figures, which a page gives in digits however it words them. */
export const FIGURE_FIELDS: ReadonlySet<FactField> = new Set(['price', 'founding_year']);
/** Enough of a fact to tell it from the others. */
const FACT_KEY_CHARS = 120;

/**
 * The key of each finding a fix can answer: `fixes.finding`, by which the screen opens the fix. A
 * contradicted fact is known by the figure the page gives, or, without one, by the fact itself: a model
 * words what a page says a little differently every month, and that is not another finding.
 */
export const FINDING = {
  comparison: 'comparison',
  faq: 'faq',
  crawlers: 'crawlers',
  schema: (type: SchemaType): string => `schema:${type}`,
  fact: ({ field, sheet, says, url }: Omit<FactConflict, 'quote'>): string => {
    const about = claimKey(field, FIGURE_FIELDS.has(field) ? says : sheet);
    return `fact:${field}:${cutText(about, FACT_KEY_CHARS)}:${pathOf(url)}`;
  },
  refresh: (url: string): string => `refresh:${pathOf(url)}`,
} as const;

/** One check of the client's own site, as it was found (F5-07, F5-08). */
export interface SiteFindings {
  readonly version: 1;
  readonly domain: string;
  readonly pages: readonly SitePageFinding[];
  readonly comparison: { readonly state: Presence; readonly url: string | null };
  /** Questions and answers on the site, and whether FAQPage markup says so to machines. */
  readonly faq: { readonly state: Presence; readonly url: string | null; readonly markup: Presence };
  readonly schema: readonly SchemaFinding[];
  readonly facts: {
    /** `no_facts`: the facts sheet is empty, so there is nothing to compare with. */
    readonly state: 'agree' | 'conflict' | 'no_facts' | 'not_checked';
    /** The pages compared. */
    readonly pages: number;
    readonly conflicts: readonly FactConflict[];
  };
  readonly crawlers: readonly CrawlerAccess[];
  readonly llmsTxt: LlmsTxtState;
  readonly freshness: readonly PageDateFinding[];
  /** The keys of what a fix can answer, by which the next check knows a finding that came back. */
  readonly open: readonly string[];
}

const found = (value: unknown): { state: Presence; url: string | null } => {
  const fields = record(value);
  return { state: oneOf(fields?.state, PRESENCES) ?? 'not_checked', url: textOr(fields?.url) };
};

export function readSiteFindings(value: unknown): SiteFindings | null {
  const findings = record(value);
  const domain = textOr(findings?.domain);
  if (!findings || findings.version !== 1 || domain === null) return null;
  const facts = record(findings.facts);
  return {
    version: 1,
    domain,
    pages: listOf(findings.pages, (page) => {
      const [role, url] = [oneOf(page.role, SITE_PAGE_ROLES), textOr(page.url)];
      const state = oneOf(page.state, ['read', 'missing', 'not_checked'] as const);
      return role && url && state ? { role, url, state, reason: textOr(page.reason) } : null;
    }),
    comparison: found(findings.comparison),
    faq: {
      ...found(findings.faq),
      markup: oneOf(record(findings.faq)?.markup, PRESENCES) ?? 'not_checked',
    },
    schema: listOf(findings.schema, (entry) => {
      const type = oneOf(entry.type, SCHEMA_TYPES);
      const state = oneOf(entry.state, [...PRESENCES, 'not_needed', 'optional'] as const);
      return type && state ? { type, state, url: textOr(entry.url) } : null;
    }),
    facts: {
      state: oneOf(facts?.state, ['agree', 'conflict', 'no_facts', 'not_checked'] as const) ?? 'not_checked',
      pages: numberOr(facts?.pages) ?? 0,
      conflicts: listOf(facts?.conflicts, (conflict) => {
        const field = oneOf(conflict.field, FACT_FIELDS);
        const [sheet, says] = [textOr(conflict.sheet), textOr(conflict.says)];
        const [quote, url] = [textOr(conflict.quote), textOr(conflict.url)];
        return field && sheet && says && quote && url ? { field, sheet, says, quote, url } : null;
      }),
    },
    crawlers: listOf(findings.crawlers, (entry) => {
      const token = oneOf<CrawlerToken>(
        entry.token,
        AI_CRAWLERS.map((crawler) => crawler.token),
      );
      const status = oneOf<CrawlerStatus>(entry.status, CRAWLER_STATUSES);
      return token && status ? { token, status, blockedPaths: strings(entry.blockedPaths) } : null;
    }),
    llmsTxt: oneOf(findings.llmsTxt, ['present', 'absent', 'not_checked'] as const) ?? 'not_checked',
    freshness: listOf(findings.freshness, (page) => {
      const [url, state] = [textOr(page.url), oneOf(page.state, ['fresh', 'stale', 'unknown'] as const)];
      return url && state
        ? {
            url,
            updated: textOr(page.updated),
            from: oneOf(page.from, ['header', 'schema'] as const),
            state,
          }
        : null;
    }),
    open: strings(findings.open),
  };
}

// A fix's brief -----------------------------------------------------------------------------------

/** A fix's brief (F5-10): what to do, why, and an outline or a note to send. Never an article. */
export interface FixBrief {
  readonly version: 1;
  /** Written by a model from the project's data, or our plain wording when no model could. */
  readonly source: 'model' | 'template';
  readonly model: string | null;
  readonly what: string;
  readonly why: string;
  /** What the page or section should cover; empty when a note is what is needed. */
  readonly outline: readonly string[];
  /** A note to the site's editor, or a disclosed reply to a thread. */
  readonly outreach: string | null;
  /** The page's own words by which a place on it is likely paid for (F5-14). */
  readonly payment: string | null;
}

export function readFixBrief(value: unknown): FixBrief | null {
  const brief = record(value);
  const [what, why] = [textOr(brief?.what), textOr(brief?.why)];
  if (!brief || brief.version !== 1 || what === null || why === null) return null;
  return {
    version: 1,
    source: brief.source === 'model' ? 'model' : 'template',
    model: textOr(brief.model),
    what,
    why,
    outline: strings(brief.outline),
    outreach: textOr(brief.outreach),
    payment: textOr(brief.payment),
  };
}

// Before and after --------------------------------------------------------------------------------

/** A fix's before and after as the metric layer computed it (F5-12). */
export function readFixEvidence(value: unknown): FixEvidence | null {
  const evidence = record(value);
  const window = (side: unknown): FixEvidence['before'] | null => {
    const fields = record(side);
    const mentions = numberOr(fields?.mentions);
    const runs = numberOr(fields?.runs);
    const weeks = numberOr(fields?.weeks);
    return mentions === null || runs === null || weeks === null ? null : { mentions, runs, weeks };
  };
  const [before, after] = [window(evidence?.before), window(evidence?.after)];
  const verdict = oneOf(evidence?.verdict, VERDICTS);
  if (!evidence || !before || !after || !verdict) return null;
  return {
    before,
    after,
    delta: numberOr(evidence.delta),
    z: numberOr(evidence.z),
    z_eff: numberOr(evidence.z_eff),
    deff: numberOr(evidence.deff) ?? 1,
    verdict,
    left_out: numberOr(evidence.left_out) ?? 0,
  };
}
