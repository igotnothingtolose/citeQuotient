import { createHash } from 'node:crypto';
import type { PageText } from '@cq/audit';
import type { CitedPage } from '@cq/core';
import { fetchPage } from '../fetcher/fetcher';
import { normalizeUrl } from '../fetcher/url';
import type { AuditDeps } from './deps';
import { eachOf, type TimeLimit } from './limits';

/**
 * The pages the answers cite (step 10 section 4.1, stage 8; F1-10), through the page fetcher: one
 * copy of a page serves every audit for 30 days, robots.txt is obeyed, and what cannot be read is
 * "not checked" (SP-25, SP-35).
 */

/** Pages read at once. They are on many sites, and each answers within 10 seconds or not at all. */
const PAGES_AT_ONCE = 12;

/** What makes two cited addresses one page: the address the fetcher keeps it under. */
export function pageKey(url: string): string {
  try {
    return normalizeUrl(new URL(url));
  } catch {
    return url;
  }
}

const NOT_CHECKED: PageText = { status: 'not_checked', title: null, text: null, truncated: false };

/** Reads the pages given; one that the limit cuts off goes on in the background and fills the cache. */
export async function readCitedPages(
  deps: AuditDeps,
  audit: { readonly id: string; readonly workspaceId: string; readonly projectId: string },
  pages: readonly CitedPage[],
  limit: TimeLimit,
): Promise<{ page: CitedPage; stored: PageText }[]> {
  return eachOf(pages, PAGES_AT_ONCE, async (page) => ({
    page,
    stored: await limit.or(() => readPage(deps, audit, page), NOT_CHECKED),
  }));
}

async function readPage(
  deps: AuditDeps,
  audit: { readonly id: string; readonly workspaceId: string; readonly projectId: string },
  page: CitedPage,
): Promise<PageText> {
  try {
    const result = await fetchPage(deps.fetcher, {
      url: page.url,
      workspaceId: audit.workspaceId,
      projectId: audit.projectId,
      // Read ahead and again at the score, a page is one use of the fetcher.
      usageSource: `audit:${audit.id}:page:${createHash('sha256').update(page.key).digest('hex').slice(0, 32)}`,
    });
    if (result.normalizedUrl === null || result.status === 'not_checked') return NOT_CHECKED;
    const stored = await deps.fetcher.store.cachedPage(result.normalizedUrl, deps.fetcher.now());
    if (!stored) return NOT_CHECKED;
    const { status, title, text, truncated } = stored;
    return { status, title, text, truncated };
  } catch (error) {
    // One page that breaks the reader says nothing about the others.
    deps.fetcher.log.warn(
      `audit ${audit.id}: a cited page was not checked (${error instanceof Error ? error.message : 'error'})`,
    );
    return NOT_CHECKED;
  }
}
