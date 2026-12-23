import { crawlerAccess, robotsFileState, type CrawlerAccess, type LlmsTxtState } from '@cq/audit';
import { registeredDomain } from '@cq/onboarding';
import {
  MAX_REDIRECTS,
  PAGE_TIMEOUT_MS,
  mediaKind,
  robotsChecker,
  robotsFile,
  type FetcherDeps,
} from './fetcher';
import { decodeBody } from './html';
import { safeGet } from './http';
import { parseRobots, robotsAllows } from './robots';

/**
 * The files a check of a site reads beside its pages: robots.txt, for what it allows nine AI crawlers,
 * and llms.txt, noted for information (step 10 section 4.2; F1-05), and the sitemap, for where a page
 * is (step 12 section 4.4; F5-07). All are read as every page is: by our own crawler, never from a
 * private network.
 */

/** What robots.txt allows each AI crawler on the paths given, all of them of one site. */
export async function siteCrawlers(
  deps: FetcherDeps,
  site: URL,
  paths: readonly string[],
): Promise<CrawlerAccess[]> {
  const file = await robotsFile(deps, site, deps.now());
  const rules = parseRobots(file.body ?? '');
  return crawlerAccess(robotsFileState(file.http_status), paths, (token, path) =>
    robotsAllows(rules, token, path),
  );
}

const LLMS_TXT_MAX_BYTES = 64 * 1024;
const LOOKS_LIKE_HTML = /^\s*<(?:!doctype|html|head|body)\b/i;

/**
 * Whether the site has an llms.txt file. Many sites answer every address with a page, so HTML is not
 * one; a refusal, a server error or no answer says nothing either way.
 */
export async function llmsTxt(deps: FetcherDeps, site: URL): Promise<LlmsTxtState> {
  const result = await safeGet(new URL('/llms.txt', site), {
    userAgent: deps.userAgent,
    accept: 'text/plain,text/markdown;q=0.9,*/*;q=0.1',
    maxBytes: LLMS_TXT_MAX_BYTES,
    maxRedirects: MAX_REDIRECTS,
    signal: AbortSignal.timeout(deps.timeoutMs ?? PAGE_TIMEOUT_MS),
    ...(deps.allowAddress ? { allowAddress: deps.allowAddress } : {}),
    beforeRequest: robotsChecker(deps, deps.now()),
    wantBody: (status) => status >= 200 && status < 300,
  });
  if (result.kind === 'stopped') return 'not_checked';
  const { status, contentType, url } = result;
  if (status === 401 || status === 403 || status === 429 || status >= 500) return 'not_checked';
  if (status < 200 || status >= 300) return 'absent';
  const text = decodeBody(result.body, contentType);
  const isPage =
    (contentType !== null && mediaKind(contentType, url) === 'html') || LOOKS_LIKE_HTML.test(text);
  return isPage || text.trim() === '' ? 'absent' : 'present';
}

const SITEMAP_MAX_BYTES = 5 * 1024 * 1024;
/** Files read under an index of sitemaps: a large site has hundreds. */
const SITEMAPS_UNDER_INDEX = 3;
const SITEMAP_URLS = 20_000;
const LOC = /<loc>\s*(?:<!\[CDATA\[\s*)?([^<\]\s]+)/gi;

/**
 * The addresses a site lists in its sitemap: the files its robots.txt names, else /sitemap.xml, and a
 * few of the files under an index, those that hold its pages before those that hold its posts. Empty
 * when there is none, or none that could be read: then nothing is known, not that the site has nothing.
 */
export async function sitemapUrls(deps: FetcherDeps, site: URL): Promise<string[]> {
  const own = registeredDomain(site.hostname);
  const onSite = (raw: string, base: URL): URL[] => {
    try {
      const url = new URL(raw, base);
      return registeredDomain(url.hostname) === own ? [url] : [];
    } catch {
      return [];
    }
  };
  const robots = await robotsFile(deps, site, deps.now());
  const named = [...(robots.body ?? '').matchAll(/^[ \t]*sitemap[ \t]*:[ \t]*(\S+)/gim)].flatMap((line) =>
    onSite(line[1]!, site),
  );
  const first = named.length > 0 ? named.slice(0, SITEMAPS_UNDER_INDEX) : [new URL('/sitemap.xml', site)];
  const read = async (file: URL): Promise<{ readonly index: boolean; readonly urls: readonly URL[] }> => {
    const xml = await sitemapFile(deps, file);
    const urls: URL[] = [];
    let listed = 0;
    for (const loc of xml.matchAll(LOC)) {
      urls.push(...onSite(loc[1]!.replaceAll('&amp;', '&'), file));
      listed += 1;
      if (listed === SITEMAP_URLS) break;
    }
    return { index: /<sitemapindex\b/i.test(xml.slice(0, 2_000)), urls };
  };
  const files = await Promise.all(first.map(read));
  const holdsPages = (file: URL): number => (/page/i.test(file.pathname) ? 0 : 1);
  const under = files
    .filter((file) => file.index)
    .flatMap((file) => file.urls)
    .sort((a, b) => holdsPages(a) - holdsPages(b))
    .slice(0, SITEMAPS_UNDER_INDEX);
  const more = await Promise.all(under.map(read));
  return [...files, ...more]
    .filter((file) => !file.index)
    .flatMap((file) => file.urls.map((url) => url.href))
    .slice(0, SITEMAP_URLS);
}

/** A sitemap's text; empty when there is no such file, or it is not XML. */
async function sitemapFile(deps: FetcherDeps, file: URL): Promise<string> {
  const result = await safeGet(file, {
    userAgent: deps.userAgent,
    accept: 'application/xml,text/xml;q=0.9,*/*;q=0.1',
    maxBytes: SITEMAP_MAX_BYTES,
    maxRedirects: MAX_REDIRECTS,
    signal: AbortSignal.timeout(deps.timeoutMs ?? PAGE_TIMEOUT_MS),
    ...(deps.allowAddress ? { allowAddress: deps.allowAddress } : {}),
    beforeRequest: robotsChecker(deps, deps.now()),
    wantBody: (status) => status >= 200 && status < 300,
  });
  if (result.kind === 'stopped' || result.status < 200 || result.status >= 300) return '';
  return decodeBody(result.body, result.contentType);
}
