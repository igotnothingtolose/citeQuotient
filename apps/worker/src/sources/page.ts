import { PAGE_RECHECK_DAYS } from '@cq/core';
import {
  closeSourceRequest,
  pageToCheck,
  postponePageCheck,
  storePageCheck,
  type ClaimedSourceRequest,
  type MeteredCall,
} from '@cq/db/pipeline';
import {
  pageQuestionRequest,
  readPageAnswer,
  reasonWords,
  settlePage,
  sourcePageChecker,
  type SourcePage,
} from '@cq/source-gaps';
import { askModel } from '../extract/ask';
import { metered } from '../extract/project';
import { fetchPage, mayPass, type FetcherDeps } from '../fetcher/fetcher';
import type { SourceDeps } from './deps';
import { unasked, type SourceProject } from './project';

/**
 * One cited page (step 12 section 4.2; F5-04, F5-05): read by the page fetcher, which obeys robots.txt
 * and never logs in, searched for the client and its rivals, and, where the search is in doubt, put to
 * a small model as a question. What nobody could read is "not checked" (SP-35).
 */

const DAY_MS = 86_400_000;
/** What an earlier reading found stands this long while the page does not answer. */
const STANDS_MS = 2 * PAGE_RECHECK_DAYS * DAY_MS;
/** A page's question is short, and so is the wait for its answer. */
const ANSWER_WITHIN_MS = 60_000;

export async function checkPage(
  deps: SourceDeps,
  request: ClaimedSourceRequest,
  project: SourceProject,
  calls: MeteredCall[],
): Promise<void> {
  const { db, models, log } = deps;
  const page = request.pageId === null ? null : await pageToCheck(db, request.pageId);
  if (!page) {
    await closeSourceRequest(db, request.id, deps.now());
    return;
  }
  const at = { id: request.id, pageId: page.id };
  const fetcher = request.fresh ? readsRobotsAnew(deps.fetcher) : deps.fetcher;
  const result = await fetchPage(fetcher, {
    url: page.url,
    workspaceId: request.workspaceId,
    projectId: request.projectId,
    usageSource: `source:${request.id}:page`,
    ...(request.fresh ? { maxAgeMs: sinceAsked(request, deps.now()) } : {}),
  });
  const stored =
    result.normalizedUrl === null ? null : await fetcher.store.cachedPage(result.normalizedUrl, deps.now());
  const now = deps.now();
  const tomorrow = new Date(now.getTime() + DAY_MS);
  const passing = stored !== null && mayPass(stored);

  // The site is down today, and what we know of the page is not old: that stands, with its date.
  const knownAt = page.verdict === null || page.verdict === 'not_checked' ? null : page.checkedAt;
  if (passing && knownAt !== null && now.getTime() - knownAt.getTime() < STANDS_MS) {
    const failure = request.fresh ? reasonWords(stored.reason, project.client.short) : null;
    await postponePageCheck(db, at, { recheckAt: tomorrow, failure }, now);
    return;
  }

  const source: SourcePage = {
    url: page.url,
    finalUrl: stored?.final_url ?? null,
    status: stored?.status ?? 'not_checked',
    reason: stored?.reason ?? result.reason,
    // Of a PDF, and of a page without a title, the engines' own words are all there is.
    title: stored?.title ?? page.title,
    text: stored?.text ?? null,
    otherText: stored?.other_text ?? null,
    jsonLd: stored?.json_ld ?? [],
    truncated: stored?.truncated ?? false,
    community: page.class === 'community',
  };
  const reading = sourcePageChecker(project.brands)(source);
  const { question } = reading;
  let { check } = reading;
  let key = project.key;
  if (question) {
    const model = models.current;
    const asked = await askModel({
      call: model ? (ask) => model.extract(ask) : null,
      request: pageQuestionRequest(question),
      read: (json) => readPageAnswer(json, question),
      onFailure: (reason) => log.warn(`sources: the model failed on a cited page (${reason})`),
      withinMs: ANSWER_WITHIN_MS,
    });
    calls.push(...metered(asked.calls, `source:${request.id}:${request.attempts}`));
    if (asked.value) check = settlePage(reading, asked.value);
    else if (asked.llm === 'unavailable') key = unasked(key);
  }

  const readAt = stored ? new Date(stored.fetched_at) : now;
  await storePageCheck(
    db,
    at,
    {
      title: stored?.title ?? null,
      verdict: check.verdict,
      decidedBy: check.decidedBy,
      reason: check.reason,
      kind: source.status === 'not_checked' ? null : check.kind,
      named: check.named,
      snippet: check.snippet,
      paymentNote: check.paymentNote,
      checkedAt: readAt,
      recheckAt: passing ? tomorrow : new Date(readAt.getTime() + PAGE_RECHECK_DAYS * DAY_MS),
      brandsKey: key,
    },
    calls,
    deps.now(),
  );
}

/** How old our copy may be when a person asked to read again: not older than the asking. */
export const sinceAsked = (request: Pick<ClaimedSourceRequest, 'createdAt'>, now: Date): number =>
  Math.max(0, now.getTime() - request.createdAt.getTime());

/**
 * The fetcher for a person who asked to look again, perhaps because the site's owner has just changed
 * robots.txt: each site's file is read anew once, not taken from the day's copy.
 */
export function readsRobotsAnew(fetcher: FetcherDeps): FetcherDeps {
  const { store } = fetcher;
  const read = new Map<string, Awaited<ReturnType<typeof store.cachedRobots>>>();
  return {
    ...fetcher,
    store: {
      cachedPage: (url, now) => store.cachedPage(url, now),
      savePage: (page, keepMs) => store.savePage(page, keepMs),
      logFetch: (entry) => store.logFetch(entry),
      recordPageUsage: (usage, now) => store.recordPageUsage(usage, now),
      cachedRobots: (origin) => Promise.resolve(read.get(origin) ?? null),
      saveRobots: async (origin, robots, now, keepMs) => {
        read.set(origin, robots);
        await store.saveRobots(origin, robots, now, keepMs);
      },
    },
  };
}
