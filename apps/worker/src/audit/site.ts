import { crawlerAccess, type CrawlerAccess, type LlmsTxtState, type SiteRead } from '@cq/audit';
import { KEY_PAGES } from '@cq/onboarding';
import { robotsPath } from '../fetcher/robots';
import { llmsTxt, siteCrawlers } from '../fetcher/site-files';
import { readKeyPages, type KeyPage } from '../setup/key-pages';
import { reachableHost, type PageRead } from '../setup/site-check';
import type { AuditDeps } from './deps';
import type { TimeLimit } from './limits';

/**
 * Stage 4's reading (step 10 section 4.1; F1-05, F1-06): the prospect's five key pages, what its
 * robots.txt allows the AI crawlers on them, and whether it has an llms.txt file. The site is the one
 * its redirects end on (F1-17). What could not be read in time is "not checked" (SP-35).
 */

export interface SiteRequest {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string;
  /** The prospect's first domain: the others count as its own, but this is the site that is read. */
  readonly domain: string;
}

export interface SiteReading {
  /** The home page, then the other key pages when the home page could be read. */
  readonly pages: readonly KeyPage[];
  readonly crawlers: readonly CrawlerAccess[];
  readonly llmsTxt: LlmsTxtState;
  readonly pricing: SiteRead['pricing'];
}

const OTHER_PAGES = KEY_PAGES.filter((page) => page !== 'home');

/** A page nobody waited for any longer. */
const unread = (url: string): PageRead => ({
  status: 'not_checked',
  reason: 'timeout',
  method: 'own',
  httpStatus: null,
  finalUrl: url,
  title: null,
  text: null,
});

export async function readSite(
  deps: AuditDeps,
  audit: SiteRequest,
  attempt: number,
  limit: TimeLimit,
): Promise<SiteReading> {
  const { host } = await reachableHost(deps.resolve, audit.domain);
  const pages = await readKeyPages(
    (url, name) =>
      limit.or(
        () => deps.readPage(url, audit.workspaceId, `audit:${audit.id}:${attempt}:${name}`, audit.projectId),
        unread(url),
      ),
    `https://${host}/`,
    OTHER_PAGES,
  );
  const site = new URL(pages[0]!.url);
  // Pages on another address (pricing.corvana.com) answer to another robots.txt.
  const paths = pages
    .filter((page) => page.read !== null && new URL(page.url).origin === site.origin)
    .map((page) => robotsPath(new URL(page.url)));
  const [crawlers, llms] = await Promise.all([
    limit.or(
      () => siteCrawlers(deps.fetcher, site, [...new Set(paths)]),
      crawlerAccess('could_not_check', [], () => true),
    ),
    limit.or(() => llmsTxt(deps.fetcher, site), 'not_checked'),
  ]);
  return { pages, crawlers, llmsTxt: llms, pricing: pricingPage(pages) };
}

/** The pricing page as the fixes look at it: whether there is one, and whether it carries FAQ markup. */
export function pricingPage(pages: readonly KeyPage[]): SiteRead['pricing'] {
  const page = pages.find((each) => each.page === 'pricing');
  if (!page) return { state: 'not_checked' };
  if (page.missing) return { state: 'missing' };
  const jsonLd = page.read?.jsonLd ?? null;
  return jsonLd === null ? { state: 'not_checked' } : { state: 'read', hasFaq: hasFaqMarkup(jsonLd) };
}

const FAQ_PAGE = /(?:^|[/#:])FAQPage$/i;

/** FAQ markup (schema.org's FAQPage) anywhere in a page's structured data. */
export function hasFaqMarkup(value: unknown, depth = 0): boolean {
  if (typeof value !== 'object' || value === null || depth > 8) return false;
  if (Array.isArray(value)) return value.some((item) => hasFaqMarkup(item, depth + 1));
  const type = (value as { readonly '@type'?: unknown })['@type'];
  const types: readonly unknown[] = Array.isArray(type) ? type : [type];
  return (
    types.some((name) => typeof name === 'string' && FAQ_PAGE.test(name)) ||
    Object.values(value).some((item) => hasFaqMarkup(item, depth + 1))
  );
}
