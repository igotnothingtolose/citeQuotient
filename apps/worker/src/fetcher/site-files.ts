import { crawlerAccess, robotsFileState, type CrawlerAccess, type LlmsTxtState } from '@cq/audit';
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
 * The two files an audit checks on the prospect's site (step 10 section 4.2; F1-05): robots.txt, for
 * what it allows nine AI crawlers, and llms.txt, noted for information. Both are read as every page
 * is: by our own crawler, never from a private network.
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
