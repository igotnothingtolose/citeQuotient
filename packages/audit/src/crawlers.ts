import { ENGINES, type Engine } from '@cq/core';

/**
 * The AI crawler check (step 10 section 4.2; F1-05): what the prospect's robots.txt allows each of
 * nine crawlers, and whether the site has an llms.txt file. Four decide what the engines an audit
 * asks can show, so only they can give a fix its reach; five are read for information. The table
 * says what the file allows, not what each bot does.
 *
 * Reading the file is the page fetcher's work (its parser follows RFC 9309); this module asks it
 * about each crawler and puts the answer into words.
 */

export interface AiCrawler {
  /** The product token robots.txt files name. */
  readonly token: string;
  readonly purpose: string;
  /** The engines whose answers the crawler feeds; none for the five read for information. */
  readonly engines: readonly Engine[];
}

export const AI_CRAWLERS = [
  { token: 'OAI-SearchBot', purpose: 'ChatGPT search answers', engines: ['chatgpt'] },
  { token: 'GPTBot', purpose: 'OpenAI model training', engines: ['chatgpt'] },
  {
    token: 'Googlebot',
    purpose: 'Google Search, AI Overviews and AI Mode',
    engines: ['ai_overview', 'ai_mode'],
  },
  { token: 'Google-Extended', purpose: 'Gemini training and grounding', engines: ['gemini'] },
  { token: 'ChatGPT-User', purpose: 'Pages opened for a user’s question', engines: [] },
  { token: 'PerplexityBot', purpose: 'Perplexity search', engines: [] },
  { token: 'Perplexity-User', purpose: 'Pages opened for a Perplexity user', engines: [] },
  { token: 'Claude-SearchBot', purpose: 'Claude search', engines: [] },
  { token: 'Claude-User', purpose: 'Pages opened for a Claude user', engines: [] },
] as const satisfies readonly AiCrawler[];

export type CrawlerToken = (typeof AI_CRAWLERS)[number]['token'];

/** Whether a crawler decides what an engine we track can show, and so adds reach to a fix. */
export const countsTowardReach = (crawler: AiCrawler): boolean => crawler.engines.length > 0;

/**
 * - `allowed`: the file lets the crawler read every page checked (or there is no file);
 * - `partly`: it shuts the crawler out of some of them;
 * - `blocked`: it shuts the crawler out of all of them;
 * - `could_not_check`: the file did not answer in time, or the server failed;
 * - `not_checked`: the site refuses our page reader, so the file was never seen.
 */
export const CRAWLER_STATUSES = ['allowed', 'partly', 'blocked', 'could_not_check', 'not_checked'] as const;
export type CrawlerStatus = (typeof CRAWLER_STATUSES)[number];

export const CRAWLER_STATUS_LABELS: Readonly<Record<CrawlerStatus, string>> = {
  allowed: 'Allowed',
  partly: 'Partly blocked',
  blocked: 'Blocked',
  could_not_check: 'Could not check',
  not_checked: 'Not checked',
};

/** What became of the request for robots.txt, from its HTTP status. */
export type RobotsFileState = 'read' | 'missing' | 'could_not_check' | 'not_checked';

/**
 * A 2xx file is read. 404 and the other 4xx answers mean there is no file, so every crawler is
 * allowed (RFC 9309), except a refusal of our reader (401, 403), which says nothing about other
 * crawlers. No answer, 429 and 5xx are "could not check". More than five redirects count as no file.
 */
export function robotsFileState(httpStatus: number | null): RobotsFileState {
  if (httpStatus === null || httpStatus === 429 || httpStatus >= 500) return 'could_not_check';
  if (httpStatus === 401 || httpStatus === 403) return 'not_checked';
  return httpStatus >= 200 && httpStatus < 300 ? 'read' : 'missing';
}

export interface CrawlerAccess {
  readonly token: CrawlerToken;
  readonly status: CrawlerStatus;
  /** For `partly`: the paths it may not read. */
  readonly blockedPaths: readonly string[];
}

/**
 * The nine crawlers against the pages checked (the home page and whichever key pages the site has).
 * `allows` is the robots.txt parser's answer for one crawler and one path.
 */
export function crawlerAccess(
  state: RobotsFileState,
  paths: readonly string[],
  allows: (token: string, path: string) => boolean,
): CrawlerAccess[] {
  const checked = paths.length > 0 ? paths : ['/'];
  return AI_CRAWLERS.map(({ token }) => {
    if (state === 'could_not_check' || state === 'not_checked')
      return { token, status: state, blockedPaths: [] };
    if (state === 'missing') return { token, status: 'allowed', blockedPaths: [] };
    const blocked = checked.filter((path) => !allows(token, path));
    if (blocked.length === 0) return { token, status: 'allowed', blockedPaths: [] };
    if (blocked.length === checked.length) return { token, status: 'blocked', blockedPaths: [] };
    return { token, status: 'partly', blockedPaths: blocked };
  });
}

/** An llms.txt file is noted, never scored (section 4.2). */
export type LlmsTxtState = 'present' | 'absent' | 'not_checked';

export const crawlerOf = (token: string): AiCrawler | undefined =>
  AI_CRAWLERS.find((crawler) => crawler.token === token);

/** The engines shut out by the crawlers that are blocked, in the product's order. */
export function enginesShutOut(access: readonly CrawlerAccess[]): Engine[] {
  const out = new Set<Engine>();
  for (const { token, status } of access) {
    if (status !== 'blocked') continue;
    for (const engine of crawlerOf(token)?.engines ?? []) out.add(engine);
  }
  return ENGINES.filter((engine) => out.has(engine));
}

const list = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** The note under the crawler table: what the statuses mean for the engines, and llms.txt. */
export function crawlerNote(access: readonly CrawlerAccess[], llmsTxt: LlmsTxtState): string {
  const statusOf = new Map(access.map((entry) => [entry.token, entry.status] as const));
  const notes: string[] = [];
  if ([...statusOf.values()].some((status) => status === 'could_not_check')) {
    notes.push('robots.txt did not answer, so what it allows could not be checked.');
  } else if ([...statusOf.values()].some((status) => status === 'not_checked')) {
    notes.push('The site refuses automated readers, so what robots.txt allows was not checked.');
  } else {
    if (statusOf.get('GPTBot') === 'blocked') notes.push('Blocking GPTBot affects OpenAI’s training only.');
    if (statusOf.get('Google-Extended') === 'blocked')
      notes.push('Blocking Google-Extended keeps pages out of Gemini, not out of AI Overviews or AI Mode.');
  }
  notes.push('AI Overviews and AI Mode follow Googlebot, not Google-Extended.');
  notes.push(
    `${list(AI_CRAWLERS.filter((crawler) => !countsTowardReach(crawler)).map((crawler) => crawler.token))} are listed for information: none decides what the engines in this audit can show.`,
  );
  notes.push(
    llmsTxt === 'present'
      ? 'The site has an llms.txt file, noted for information only.'
      : llmsTxt === 'absent'
        ? 'The site has no llms.txt file; that is optional and noted for information only.'
        : 'Whether the site has an llms.txt file was not checked.',
  );
  return notes.join(' ');
}
