import { crawlerAccess, type CrawlerAccess, type LlmsTxtState } from '@cq/audit';
import { SITE_CHECK_PAGES } from '@cq/core';
import { FACT_PAGE_PATHS, KEY_PAGES } from '@cq/onboarding';
import {
  hasFaq,
  isComparison,
  likelyPage,
  servesAs,
  USUAL_PATHS,
  type OwnPage,
  type SitePageRole,
} from '@cq/source-gaps';
import { eachOf } from '../audit/limits';
import { pageKey } from '../audit/pages';
import type { FetcherDeps } from '../fetcher/fetcher';
import { robotsPath } from '../fetcher/robots';
import { llmsTxt, siteCrawlers, sitemapUrls } from '../fetcher/site-files';
import { markupOf, readable, readKeyPages, type KeyPage } from '../setup/key-pages';
import type { PageRead } from '../setup/site-check';

/**
 * The client's own site as its monthly check reads it (step 12 section 4.4; F5-07, F5-08): the key
 * pages at their usual addresses, a comparison page and an FAQ wherever the answers, the sitemap or
 * the usual addresses lead to one, then the pages the answers cite most, about ten in all; and what
 * robots.txt allows the AI crawlers on them. What could not be read is "not checked" (SP-35).
 */

/** Pages of the client's site read at once. */
const PAGES_AT_ONCE = 4;
const OTHER_PAGES = KEY_PAGES.filter((page) => page !== 'home');

export interface OwnSiteRequest {
  readonly homeUrl: string;
  /** The client's pages the answers cite, the most cited first. */
  readonly cited: readonly string[];
  /** The rivals' names, by which a comparison page is told from others. */
  readonly rivals: readonly string[];
}

export interface OwnSite {
  /** The home page first. */
  readonly pages: readonly OwnPage[];
  readonly crawlers: readonly CrawlerAccess[];
  readonly llmsTxt: LlmsTxtState;
}

export type OwnSiteReading =
  | (OwnSite & { readonly down: null })
  /** The site did not answer, for a reason that may be gone tomorrow: nothing was checked. */
  | { readonly down: string };

/** `readPage` gets the address and a name for the read, by which its use is recorded once. */
export async function readOwnSite(
  fetcher: FetcherDeps,
  readPage: (url: string, name: string) => Promise<PageRead>,
  { homeUrl, cited, rivals }: OwnSiteRequest,
): Promise<OwnSiteReading> {
  const reads = new Map<string, PageRead>();
  const read = async (url: string, name: string): Promise<PageRead> => {
    const got = await readPage(url, name);
    reads.set(got.finalUrl ?? url, got);
    return got;
  };
  const datesOf = (url: string): Pick<OwnPage, 'lastModified' | 'fetchedAt'> => ({
    lastModified: reads.get(url)?.lastModified ?? null,
    fetchedAt: reads.get(url)?.fetchedAt ?? fetcher.now(),
  });
  const ownPage = (role: SitePageRole, url: string, got: PageRead): OwnPage =>
    readable(got)
      ? {
          role,
          url: got.finalUrl ?? url,
          state: 'read',
          reason: null,
          title: got.title,
          text: got.text,
          jsonLd: markupOf(got),
          ...datesOf(got.finalUrl ?? url),
        }
      : unread(role, url, got.reason ?? got.status);
  const unread = (role: SitePageRole, url: string, reason: string): OwnPage => ({
    role,
    url,
    state: reason === 'not_found' ? 'missing' : 'not_checked',
    reason,
    title: null,
    text: null,
    jsonLd: null,
    ...datesOf(url),
  });
  const keyPage = ({ page, url, read: got, missing, reason }: KeyPage): OwnPage => {
    if (got) return { role: page, state: 'read', reason: null, ...got, ...datesOf(url) };
    if (page === 'home' || missing)
      return unread(page, url, missing ? 'not_found' : (reason ?? 'not_checked'));
    // One of its usual addresses could not be read, so nobody knows whether the site has the page.
    const [address, shut] = FACT_PAGE_PATHS[page]
      .map((path) => new URL(path, url).href)
      .map((each) => [each, reads.get(each)] as const)
      .find(([, tried]) => tried && !readable(tried) && tried.reason !== 'not_found') ?? [url, null];
    return { ...unread(page, address, shut?.reason ?? reason ?? 'not_checked'), state: 'not_checked' };
  };

  const pages = (await readKeyPages(read, homeUrl, OTHER_PAGES)).map(keyPage);
  const home = pages[0]!;
  if (home.state !== 'read' && reads.get(home.url)?.passing) return { down: home.reason ?? 'unreachable' };
  const site = new URL(home.url);

  if (home.state === 'read') {
    const seen = new Set(pages.flatMap((page) => (page.state === 'read' ? [pageKey(page.url)] : [])));
    const listed = await sitemapUrls(fetcher, site);
    // A page that promises to be one, by whoever leads to it, then the usual addresses.
    const find = async (role: 'comparison' | 'faq'): Promise<OwnPage> => {
      const usual = USUAL_PATHS[role].map((path) => new URL(path, site).href);
      const likely = likelyPage(role, [...cited, ...listed], rivals);
      const reasons: string[] = [];
      const addresses = [...new Set([...(likely === null ? [] : [likely]), ...usual])];
      for (const [place, url] of addresses.entries()) {
        const got = await read(url, `${role}:${place}`);
        const found = readable(got) && servesAs(role, got) && !seen.has(pageKey(got.finalUrl ?? url));
        if (found) return ownPage(role, url, got);
        reasons.push(readable(got) ? 'not_found' : (got.reason ?? got.status));
      }
      return unread(role, usual[0]!, reasons.find((reason) => reason !== 'not_found') ?? 'not_found');
    };
    for (const [role, has] of [
      ['comparison', (page: OwnPage) => isComparison(page.url, page.title)],
      ['faq', hasFaq],
    ] as const) {
      if (pages.some((page) => page.state === 'read' && has(page))) continue;
      const page = await find(role);
      pages.push(page);
      if (page.state === 'read') seen.add(pageKey(page.url));
    }

    const room = SITE_CHECK_PAGES - pages.filter((page) => page.state === 'read').length;
    const more = cited.filter((url) => !seen.has(pageKey(url))).slice(0, Math.max(0, room));
    const others = await eachOf([...more.entries()], PAGES_AT_ONCE, async ([place, url]) =>
      ownPage('cited', url, await read(url, `cited:${place}`)),
    );
    // An address that leads to a page read already adds nothing.
    for (const page of others) {
      const key = pageKey(page.url);
      if (!seen.has(key)) pages.push(page);
      if (page.state === 'read') seen.add(key);
    }
  }

  // Pages on another address (help.corvana.com) answer to another robots.txt. One it keeps our own
  // reader from is shut to the crawlers its rule names as well, so it counts here.
  const paths = pages
    .filter((page) => page.state !== 'missing' && new URL(page.url).origin === site.origin)
    .map((page) => robotsPath(new URL(page.url)));
  const [crawlers, llms] = await Promise.all([
    siteCrawlers(fetcher, site, [...new Set(paths)]).catch(() =>
      crawlerAccess('could_not_check', [], () => true),
    ),
    llmsTxt(fetcher, site).catch((): LlmsTxtState => 'not_checked'),
  ]);
  return { down: null, pages, crawlers, llmsTxt: llms };
}
