import type { CrawlerAccess, LlmsTxtState } from '@cq/audit/crawlers';
import { pageFreshness } from '@cq/core';
import { fold } from '@cq/extraction/text';
import { pageUpdated, schemaTypes } from './markup';
import type { FactConflict, Presence, SchemaFinding, SchemaType, SiteFindings, SitePageRole } from './stored';
import { SCHEMA_TYPES } from './stored';

/**
 * The monthly check of the client's own site (step 12 section 4.4; F5-07, F5-08): whether it has a
 * page that compares the client with a rival, answers to common questions, the schema types that say
 * what it sells, facts that agree with the facts sheet, doors open to the AI crawlers, and pages
 * somebody has updated in the last 12 months. The worker reads the pages; this module says what they
 * show, and "not checked" for whatever nobody could see (SP-35).
 */

/** A page of the client's own, as the page fetcher left it. */
export interface OwnPage {
  readonly role: SitePageRole;
  readonly url: string;
  /** `missing`: none of its usual addresses has such a page. */
  readonly state: 'read' | 'missing' | 'not_checked';
  readonly reason: string | null;
  readonly title: string | null;
  readonly text: string | null;
  /** Null when only its text reached us, so nothing can be said about its markup. */
  readonly jsonLd: readonly unknown[] | null;
  readonly lastModified: Date | null;
  readonly fetchedAt: Date;
}

export interface SiteCheckInput {
  readonly domain: string;
  /** Whether the client sells software (`sellsSoftware`), which decides the schema type it needs. */
  readonly software: boolean;
  readonly pages: readonly OwnPage[];
  readonly facts: {
    /** Whether the facts sheet has anything in it. */
    readonly known: boolean;
    /** The pages a model compared with it; none when no model could. */
    readonly compared: number;
    readonly conflicts: readonly FactConflict[];
  };
  readonly crawlers: readonly CrawlerAccess[];
  readonly llmsTxt: LlmsTxtState;
  readonly now: Date;
}

export function siteFindings(input: SiteCheckInput): SiteFindings {
  const { domain, pages, facts, crawlers, llmsTxt, now } = input;
  const read = pages.filter((page) => page.state === 'read');
  const marked = read.filter((page) => page.jsonLd !== null);
  const typesOn = new Map(marked.map((page) => [page.url, schemaTypes(page.jsonLd ?? [])] as const));
  const pageWith = (type: SchemaType): string | null =>
    marked.find((page) => typesOn.get(page.url)?.has(type))?.url ?? null;
  // What was not found is only missing when somebody could look: a page, or a page's markup.
  const absent = (looked: boolean): Presence => (looked ? 'missing' : 'not_checked');
  const unread = (role: SitePageRole): boolean =>
    pages.some((page) => page.role === role && page.state === 'not_checked');

  const comparison = read.find((page) => page.role === 'comparison' || isComparison(page.url, page.title));
  const faqMarkup = pageWith('FAQPage');
  const faq = faqMarkup ?? read.find((page) => page.role === 'faq' || hasFaq(page))?.url ?? null;

  return {
    version: 1,
    domain,
    pages: pages.map(({ role, url, state, reason }) => ({ role, url, state, reason })),
    comparison: {
      state: comparison ? 'present' : absent(read.length > 0 && !unread('comparison')),
      url: comparison?.url ?? null,
    },
    faq: {
      state: faq ? 'present' : absent(read.length > 0 && !unread('faq')),
      url: faq,
      markup: faqMarkup ? 'present' : absent(marked.length > 0),
    },
    schema: schemaFindings(input, pageWith, absent(marked.length > 0)),
    facts: {
      state: !facts.known
        ? 'no_facts'
        : facts.conflicts.length > 0
          ? 'conflict'
          : facts.compared > 0
            ? 'agree'
            : 'not_checked',
      pages: facts.compared,
      conflicts: facts.conflicts,
    },
    crawlers,
    llmsTxt,
    freshness: read.map((page) => {
      const { updated, from } = pageUpdated(page);
      return {
        url: page.url,
        updated: updated?.toISOString().slice(0, 10) ?? null,
        from,
        state: pageFreshness(updated, now),
      };
    }),
    open: [],
  };
}

/**
 * The types the site has, and which of the others it could use (F5-07). `Product` and
 * `SoftwareApplication` say the same thing, what is sold, so one of them is enough; a site without
 * prices or software may have no use for either. `LocalBusiness` is for places customers visit.
 */
function schemaFindings(
  { software, pages }: SiteCheckInput,
  pageWith: (type: SchemaType) => string | null,
  absent: Presence,
): SchemaFinding[] {
  const priced = pages.some((page) => page.role === 'pricing' && page.state === 'read');
  const [product, application] = [pageWith('Product'), pageWith('SoftwareApplication')];
  const without = (type: SchemaType): SchemaFinding['state'] => {
    if (type === 'LocalBusiness') return 'optional';
    if (type !== 'Product' && type !== 'SoftwareApplication') return absent;
    if (product !== null || application !== null) return 'not_needed';
    if (type === 'SoftwareApplication') return software ? absent : priced ? 'not_needed' : 'optional';
    return software ? 'not_needed' : priced ? absent : 'optional';
  };
  return SCHEMA_TYPES.map((type) => {
    const url = pageWith(type);
    return url === null ? { type, state: without(type), url } : { type, state: 'present', url };
  });
}

const QUESTIONS_HEADING =
  /^\W{0,3}(?:(?:our |pricing |common |general )?(?:faqs?|frequently asked questions|common questions|questions (?:and|&) answers)|अक्सर पूछे जाने वाले (?:प्रश्न|सवाल)|सामान्य प्रश्न)(?=$|[^\p{L}])/imu;

/** A heading of its own that opens a page's questions and answers. */
const hasQuestions = (text: string | null): boolean => text !== null && QUESTIONS_HEADING.test(text);

/** Whether a page answers common questions, by its markup or by a heading that says so. */
export const hasFaq = ({ text, jsonLd }: Pick<OwnPage, 'text' | 'jsonLd'>): boolean =>
  hasQuestions(text) || schemaTypes(jsonLd ?? []).has('FAQPage');

// Finding the pages -------------------------------------------------------------------------------

const COMPARES = /(?:^|[^\p{L}])(?:vs|versus|compar(?:e|ed|ison|isons)|alternatives?)(?:$|[^\p{L}])/iu;
const ANSWERS_QUESTIONS = /(?:^|[^\p{L}])(?:faqs?|frequently[- ]asked(?:[- ]questions)?)(?:$|[^\p{L}])/iu;

function wordsIn(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return '';
  }
}

/** A page that weighs the client against others, by its address or its title: "corvana-vs-pipeloop". */
export const isComparison = (url: string, title: string | null = null): boolean =>
  COMPARES.test(wordsIn(url)) || COMPARES.test(title ?? '');

export const isFaq = (url: string): boolean => ANSWERS_QUESTIONS.test(wordsIn(url));

/**
 * Whether a page is what its address promises. Some sites answer an address they do not have with
 * another page, or with "not found" and no error, so the page has to say it itself, in its title or
 * its text.
 */
export function servesAs(
  role: 'comparison' | 'faq',
  { title, text }: Pick<OwnPage, 'title' | 'text'>,
): boolean {
  if (role === 'comparison') return COMPARES.test(title ?? '') || COMPARES.test(text ?? '');
  const asked = (text ?? '').split('\n').filter((line) => /[?？]\s*$/u.test(line)).length;
  return ANSWERS_QUESTIONS.test(title ?? '') || hasQuestions(text) || asked >= 2;
}

/** Where a comparison page and an FAQ usually are, tried when nothing else leads to one. */
export const USUAL_PATHS = {
  comparison: ['/compare', '/comparison', '/alternatives'],
  faq: ['/faq', '/faqs', '/help/faq'],
} as const;

/**
 * The best address for a comparison page or an FAQ among those a site's map and the answers'
 * citations give: one that names a rival first, then the shortest, which is seldom a blog post.
 */
export function likelyPage(
  role: 'comparison' | 'faq',
  urls: readonly string[],
  rivals: readonly string[] = [],
): string | null {
  const plain = (value: string): string => fold(value).replace(/[^\p{L}\p{N}]+/gu, '');
  const names = rivals.map(plain).filter((name) => name.length >= 3);
  const namesRival = (url: string): boolean => names.some((name) => plain(wordsIn(url)).includes(name));
  const best = urls
    .filter((url) => (role === 'comparison' ? isComparison(url) : isFaq(url)))
    .map((url) => ({ url, rival: role === 'comparison' && namesRival(url) }))
    .sort(
      (a, b) =>
        Number(b.rival) - Number(a.rival) || a.url.length - b.url.length || a.url.localeCompare(b.url),
    )[0];
  return best?.url ?? null;
}
