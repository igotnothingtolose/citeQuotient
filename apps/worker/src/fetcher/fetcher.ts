import { performance } from 'node:perf_hooks';
import {
  CONTENT_PARSING_MICROS,
  microsFromDollars,
  type ContentParsingRequest,
  type DfsTask,
} from '@cq/adapters';
import { BOT_NAME, cutText } from '@cq/core';
import {
  iso,
  PAGE_TITLE_CHARS,
  type FetchLogEntry,
  type FetchMethod,
  type PageRecord,
  type PageStatus,
  type RobotsRecord,
  type StoredPage,
} from '@cq/db/pipeline';
import type { AddressPolicy } from './address';
import { decodeBody, looksLikeChallenge, looksLikeChallengeText, readHtml } from './html';
import { safeGet, urlRefusal, type GetResult } from './http';
import { parseRobots, robotsAllows, robotsPath, ROBOTS_MAX_BYTES } from './robots';
import { normalizeUrl } from './url';

/**
 * The page fetcher F1, F5 and F8 share (step 04 section 4.10; SP-25, SP-26, SP-37): a page is read
 * once and kept 30 days by normalised URL; robots.txt is obeyed, and a disallowed page is "not
 * checked", never routed around; a page that answers 403, a bot challenge or a page that renders
 * only with scripts goes to DataForSEO Content Parsing; whatever still cannot be read is "not
 * checked" with its reason (SP-35). Every attempt is logged with its method, status, time and cost.
 */

export const PAGE_TIMEOUT_MS = 10_000;
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
export const MAX_REDIRECTS = 5;
const HOUR_MS = 3_600_000;
export const PAGE_KEEP_MS = 30 * 24 * HOUR_MS;
/** A "not checked" result (robots, a block, a missing page) is kept a day, so a fixed one clears. */
export const NOT_CHECKED_KEEP_MS = 24 * HOUR_MS;
/** One that may pass within the hour (a timeout, a server error) is kept an hour. */
export const RETRY_KEEP_MS = HOUR_MS;
export const ROBOTS_KEEP_MS = 24 * HOUR_MS;
/** Below this many characters of text, a page that runs scripts is taken to render only with them. */
export const SCRIPT_ONLY_TEXT_CHARS = 200;

const ACCEPT = 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8,*/*;q=0.5';
const PASSING = new Set(['timeout', 'unreachable', 'server_error', 'rate_limited', 'robots_unreachable']);
const VIDEO_EXTENSION = /\.(?:mp4|m4v|mov|webm|mkv|avi|wmv|flv|mpe?g|3gp|ogv)$/i;

/** Whether a page that was not read may be readable soon: the fetcher kept the failure for an hour, not a day. */
export const mayPass = (page: Pick<StoredPage, 'status' | 'fetched_at' | 'expires_at'>): boolean =>
  page.status === 'not_checked' &&
  new Date(page.expires_at).getTime() - new Date(page.fetched_at).getTime() <= RETRY_KEEP_MS;

/** Where the fetcher keeps pages, robots.txt files, its log and usage: Postgres in the worker. */
export interface PageStore {
  cachedPage(normalizedUrl: string, now: Date): Promise<StoredPage | null>;
  savePage(page: Omit<PageRecord, 'expires_at'>, keepMs: number): Promise<string>;
  logFetch(entry: FetchLogEntry): Promise<void>;
  cachedRobots(origin: string, now: Date): Promise<RobotsRecord | null>;
  saveRobots(origin: string, robots: RobotsRecord, now: Date, keepMs: number): Promise<void>;
  recordPageUsage(
    usage: {
      readonly workspaceId: string;
      readonly projectId: string | null;
      readonly costMicros: number;
      readonly source: string;
    },
    now: Date,
  ): Promise<void>;
}

export interface FetcherDeps {
  readonly store: PageStore;
  /** `CiteQuotientBot/1.0 (+<APP_URL>/bot)`. */
  readonly userAgent: string;
  /** DataForSEO Content Parsing; null without DataForSEO credentials (local development). */
  readonly contentParsing: ((request: ContentParsingRequest) => Promise<DfsTask>) | null;
  /** True while DataForSEO calls are paused for the balance (40200, 40210). */
  readonly contentParsingPaused: () => Promise<boolean>;
  readonly now: () => Date;
  readonly log: Pick<Console, 'warn'>;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  /** Tests allow their own loopback server; the worker reaches the public internet only. */
  readonly allowAddress?: AddressPolicy;
}

export interface FetchPageRequest {
  readonly url: string;
  /** The workspace the page is read for, which gets a usage event (F8-21). */
  readonly workspaceId?: string;
  readonly projectId?: string | null;
  /** Names the request, so a retried job records its usage once. */
  readonly usageSource?: string;
  /**
   * Reads the page again when the stored copy is older than this. Guided setup's checks (step 07)
   * look at a site as it is now: a domain parked last week may be live today.
   */
  readonly maxAgeMs?: number;
}

export interface FetchPageResult {
  /** The stored result; null for an address that was never tried (invalid, credentials, private). */
  readonly pageId: string | null;
  readonly normalizedUrl: string | null;
  readonly status: PageStatus;
  readonly reason: string | null;
  readonly method: FetchMethod;
  readonly fromCache: boolean;
  /** What this request spent, in micros: nothing when the page came from the cache. */
  readonly costMicros: number;
}

interface Outcome {
  readonly method: FetchMethod;
  readonly status: PageStatus;
  readonly reason: string | null;
  readonly httpStatus: number | null;
  readonly contentType: string | null;
  readonly finalUrl: string;
  readonly title: string | null;
  readonly text: string | null;
  /** What reader mode leaves out, and the page's own `Last-Modified`: from our own fetch only (step 12). */
  readonly otherText: string | null;
  readonly lastModified: string | null;
  readonly jsonLd: readonly unknown[];
  readonly truncated: boolean;
  readonly bytes: number;
  readonly elapsedMs: number;
  readonly keepMs: number;
  /** Content Parsing should try: plain first (then with JavaScript), or with JavaScript at once. */
  readonly fallback?: 'plain' | 'javascript';
}

interface Attempt {
  readonly url: string;
  readonly method: FetchMethod;
  readonly status: PageStatus;
  readonly reason: string | null;
  readonly httpStatus: number | null;
  readonly elapsedMs: number;
  readonly costMicros: number;
}

export async function fetchPage(deps: FetcherDeps, request: FetchPageRequest): Promise<FetchPageResult> {
  const now = deps.now();
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return untried('invalid_url');
  }
  url.hash = '';
  const refusal = urlRefusal(url, deps.allowAddress);
  if (refusal) return untried(refusal);
  const normalizedUrl = normalizeUrl(url);

  const stored = await deps.store.cachedPage(normalizedUrl, now);
  const cached =
    stored &&
    (request.maxAgeMs === undefined || now.getTime() - Date.parse(stored.fetched_at) <= request.maxAgeMs)
      ? stored
      : null;
  if (cached) {
    await recordUsage(deps, request, 0, now);
    return {
      pageId: cached.id,
      normalizedUrl,
      status: cached.status,
      reason: cached.reason,
      method: cached.method,
      fromCache: true,
      costMicros: 0,
    };
  }

  const attempts: Attempt[] = [];
  let outcome = await ownFetch(deps, url, robotsChecker(deps, now), attempts);
  if (outcome.fallback) outcome = await fallback(deps, outcome, attempts);

  const costMicros = attempts.reduce((sum, attempt) => sum + attempt.costMicros, 0);
  const pageId = await deps.store.savePage(
    {
      normalized_url: normalizedUrl,
      url: url.href,
      final_url: outcome.finalUrl,
      method: outcome.method,
      status: outcome.status,
      reason: outcome.status === 'not_checked' ? (outcome.reason ?? 'not_checked') : null,
      http_status: outcome.httpStatus,
      content_type: outcome.contentType,
      title: outcome.title === null ? null : cutText(outcome.title, PAGE_TITLE_CHARS),
      text: outcome.status === 'not_checked' ? null : outcome.text,
      other_text: outcome.status === 'not_checked' ? null : outcome.otherText,
      last_modified: outcome.status === 'not_checked' ? null : outcome.lastModified,
      json_ld: outcome.jsonLd,
      truncated: outcome.truncated,
      bytes: outcome.bytes,
      elapsed_ms: outcome.elapsedMs,
      cost_micros: costMicros,
      fetched_at: iso(now),
    },
    outcome.keepMs,
  );
  for (const attempt of attempts) await deps.store.logFetch({ ...attempt, pageId, fetchedAt: now });
  await recordUsage(deps, request, costMicros, now);
  return {
    pageId,
    normalizedUrl,
    status: outcome.status,
    reason: outcome.status === 'not_checked' ? outcome.reason : null,
    method: outcome.method,
    fromCache: false,
    costMicros,
  };
}

function untried(reason: string): FetchPageResult {
  return {
    pageId: null,
    normalizedUrl: null,
    status: 'not_checked',
    reason,
    method: 'own',
    fromCache: false,
    costMicros: 0,
  };
}

async function recordUsage(deps: FetcherDeps, request: FetchPageRequest, costMicros: number, now: Date) {
  if (!request.workspaceId) return;
  if (!request.usageSource) throw new Error('a page read for a workspace needs a usage source');
  await deps.store.recordPageUsage(
    {
      workspaceId: request.workspaceId,
      projectId: request.projectId ?? null,
      costMicros,
      source: request.usageSource,
    },
    now,
  );
}

// robots.txt ---------------------------------------------------------------------------------------

/**
 * What a robots.txt record says about our crawler and a path: a 2xx file decides; a 4xx (no file)
 * or a redirect loop allows everything; 429, 5xx or no answer allows nothing (RFC 9309 2.3.1).
 */
export function robotsVerdict(
  record: RobotsRecord,
  path: string,
): 'allowed' | 'robots' | 'robots_unreachable' {
  const status = record.http_status;
  if (status === null || status === 429 || status >= 500) return 'robots_unreachable';
  if (status >= 200 && status < 300) {
    return robotsAllows(parseRobots(record.body ?? ''), BOT_NAME, path) ? 'allowed' : 'robots';
  }
  return 'allowed';
}

/** A site's robots.txt, from the day's copy or read now and kept for the day. */
export async function robotsFile(deps: FetcherDeps, target: URL, now: Date): Promise<RobotsRecord> {
  const kept = await deps.store.cachedRobots(target.origin, now);
  if (kept) return kept;
  const { record, keepMs } = await readRobots(deps, target);
  await deps.store.saveRobots(target.origin, record, now, keepMs);
  return record;
}

/** Asks robots.txt about each URL the fetch reaches, reading each origin's file once a day. */
export function robotsChecker(deps: FetcherDeps, now: Date): (target: URL) => Promise<string | null> {
  const seen = new Map<string, RobotsRecord>();
  return async (target) => {
    const record = seen.get(target.origin) ?? (await robotsFile(deps, target, now));
    seen.set(target.origin, record);
    const verdict = robotsVerdict(record, robotsPath(target));
    return verdict === 'allowed' ? null : verdict;
  };
}

async function readRobots(deps: FetcherDeps, target: URL): Promise<{ record: RobotsRecord; keepMs: number }> {
  const result = await safeGet(new URL('/robots.txt', target), {
    userAgent: deps.userAgent,
    accept: 'text/plain,*/*;q=0.5',
    maxBytes: ROBOTS_MAX_BYTES,
    maxRedirects: MAX_REDIRECTS,
    signal: AbortSignal.timeout(deps.timeoutMs ?? PAGE_TIMEOUT_MS),
    ...(deps.allowAddress ? { allowAddress: deps.allowAddress } : {}),
    wantBody: (status) => status >= 200 && status < 300,
  });
  if (result.kind === 'stopped') {
    // More than five redirects: the file counts as missing (RFC 9309 2.3.1.2).
    if (result.reason === 'too_many_redirects') {
      return { record: { body: null, http_status: result.status ?? 300 }, keepMs: ROBOTS_KEEP_MS };
    }
    return { record: { body: null, http_status: null }, keepMs: RETRY_KEEP_MS };
  }
  const status = result.status;
  if (status >= 200 && status < 300) {
    // robots.txt is UTF-8 (RFC 9309 2.2).
    return {
      record: { body: new TextDecoder('utf-8').decode(result.body), http_status: status },
      keepMs: ROBOTS_KEEP_MS,
    };
  }
  const passing = status === 429 || status >= 500;
  return { record: { body: null, http_status: status }, keepMs: passing ? RETRY_KEEP_MS : ROBOTS_KEEP_MS };
}

// Our own fetch ------------------------------------------------------------------------------------

async function ownFetch(
  deps: FetcherDeps,
  url: URL,
  robots: (target: URL) => Promise<string | null>,
  attempts: Attempt[],
): Promise<Outcome> {
  // robots.txt for the first address is read before the page's 10 seconds start.
  const refusal = await robots(url);
  const started = performance.now();
  const result: GetResult = refusal
    ? { kind: 'stopped', url, reason: refusal }
    : await safeGet(url, {
        userAgent: deps.userAgent,
        accept: ACCEPT,
        maxBytes: deps.maxBytes ?? MAX_PAGE_BYTES,
        maxRedirects: MAX_REDIRECTS,
        signal: AbortSignal.timeout(deps.timeoutMs ?? PAGE_TIMEOUT_MS),
        ...(deps.allowAddress ? { allowAddress: deps.allowAddress } : {}),
        beforeRequest: robots,
        wantBody: (status, contentType, target) =>
          status < 200 || status >= 300 || ['html', 'text'].includes(mediaKind(contentType, target)),
      });
  const elapsedMs = Math.round(performance.now() - started);
  const outcome = classify(result, elapsedMs);
  attempts.push({
    url: result.url.href,
    method: 'own',
    status: outcome.status,
    reason: outcome.status === 'not_checked' ? outcome.reason : null,
    httpStatus: outcome.httpStatus,
    elapsedMs,
    costMicros: 0,
  });
  return outcome;
}

type MediaKind = 'html' | 'text' | 'pdf' | 'video' | 'other';

/** PDFs and videos are recognised by content type (or, for a generic binary type, by extension). */
export function mediaKind(contentType: string | null, url: URL): MediaKind {
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const path = url.pathname.toLowerCase();
  if (type === 'application/pdf' || type === 'application/x-pdf') return 'pdf';
  if (type.startsWith('video/')) return 'video';
  if (type === '' || type === 'application/octet-stream' || type === 'binary/octet-stream') {
    if (path.endsWith('.pdf')) return 'pdf';
    if (VIDEO_EXTENSION.test(path)) return 'video';
    return type === '' ? 'html' : 'other';
  }
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html';
  if (type === 'text/plain') return 'text';
  return 'other';
}

function classify(result: GetResult, elapsedMs: number): Outcome {
  const base: Outcome = {
    method: 'own',
    status: 'not_checked',
    reason: null,
    httpStatus: null,
    contentType: null,
    finalUrl: result.url.href,
    title: null,
    text: null,
    otherText: null,
    lastModified: null,
    jsonLd: [],
    truncated: false,
    bytes: 0,
    elapsedMs,
    keepMs: NOT_CHECKED_KEEP_MS,
  };
  const notChecked = (from: Outcome, reason: string, extra: Partial<Outcome> = {}): Outcome => ({
    ...from,
    status: 'not_checked',
    reason,
    keepMs: PASSING.has(reason) ? RETRY_KEEP_MS : NOT_CHECKED_KEEP_MS,
    ...extra,
  });
  if (result.kind === 'stopped')
    return notChecked(base, result.reason, { httpStatus: result.status ?? null });

  const { status, contentType, headers, body } = result;
  const http: Outcome = {
    ...base,
    httpStatus: status,
    contentType,
    lastModified: httpDate(headers['last-modified']),
    bytes: body.length,
    truncated: result.truncated,
  };
  // Nothing behind a login is fetched.
  if (status === 401 || status === 407) return notChecked(http, 'login');
  if (status === 403 || status === 429 || status === 503) {
    if (looksLikeChallenge(headers, decodeBody(body, contentType))) {
      return notChecked(http, 'blocked', { fallback: 'javascript' });
    }
    if (status === 403) return notChecked(http, 'blocked', { fallback: 'plain' });
    return notChecked(http, status === 429 ? 'rate_limited' : 'server_error');
  }
  if (status === 404 || status === 410) return notChecked(http, 'not_found');
  if (status >= 500) return notChecked(http, 'server_error');
  if (status < 200 || status >= 300) return notChecked(http, 'http_error');

  const startsAsPdf = body.subarray(0, 5).toString('latin1') === '%PDF-';
  const kind = startsAsPdf ? 'pdf' : mediaKind(contentType, result.url);
  // PDFs and videos are labelled, not parsed (step 12 reads their titles from the citation).
  if (kind === 'pdf' || kind === 'video') return { ...http, status: kind, keepMs: PAGE_KEEP_MS };
  if (kind === 'other') return notChecked(http, 'unsupported_type');
  const decoded = decodeBody(body, contentType);
  if (kind === 'text') return { ...http, status: 'ok', text: decoded.trim(), keepMs: PAGE_KEEP_MS };

  if (looksLikeChallenge(headers, decoded)) return notChecked(http, 'blocked', { fallback: 'javascript' });
  const page = readHtml(decoded);
  // A video page (YouTube, Vimeo) is labelled like a video file; its title and description are kept.
  if (page.ogType?.startsWith('video')) {
    return { ...http, status: 'video', title: page.title, text: page.description, keepMs: PAGE_KEEP_MS };
  }
  if (page.text.length < SCRIPT_ONLY_TEXT_CHARS && page.scripts > 0) {
    return notChecked(http, 'script_only', {
      title: page.title,
      jsonLd: page.jsonLd,
      fallback: 'javascript',
    });
  }
  return {
    ...http,
    status: 'ok',
    title: page.title,
    text: page.text,
    otherText: page.otherText,
    jsonLd: page.jsonLd,
    keepMs: PAGE_KEEP_MS,
  };
}

/** A header's date as it is stored; what is no date says nothing. */
function httpDate(value: string | undefined): string | null {
  const at = Date.parse(value ?? '');
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

// Content Parsing ----------------------------------------------------------------------------------

/**
 * DataForSEO Content Parsing for a page our fetcher could not read (SP-26): after a plain 403,
 * first without JavaScript ($0.00015), then with it ($0.0015); after a bot challenge or for a
 * script-only page, with JavaScript at once. A page still blocked is "not checked".
 */
async function fallback(deps: FetcherDeps, own: Outcome, attempts: Attempt[]): Promise<Outcome> {
  const failed = (reason: string, keepMs: number, extra: Partial<Outcome> = {}): Outcome => ({
    ...own,
    status: 'not_checked',
    reason,
    keepMs,
    ...extra,
  });
  // Without DataForSEO credentials (local development) or while the account is paused, the page
  // stays "not checked" and is tried again within the hour.
  if (!deps.contentParsing || (await deps.contentParsingPaused()))
    return failed(own.reason ?? 'blocked', RETRY_KEEP_MS);

  const steps = own.fallback === 'plain' ? [false, true] : [true];
  let last: Outcome | null = null;
  for (const javascript of steps) {
    const outcome = await contentParsingAttempt(deps, own.finalUrl, javascript, attempts);
    if (outcome.status === 'ok') {
      // A script-only page's own HTML still carries its title and JSON-LD; Content Parsing returns text only.
      return own.reason === 'script_only'
        ? { ...outcome, title: outcome.title ?? own.title, jsonLd: own.jsonLd }
        : outcome;
    }
    last = outcome;
    if (outcome.reason === 'fallback_failed') break;
  }
  const elapsedMs = own.elapsedMs + attempts.slice(1).reduce((sum, attempt) => sum + attempt.elapsedMs, 0);
  return failed(
    own.reason === 'script_only' ? 'script_only' : 'blocked',
    last?.keepMs ?? NOT_CHECKED_KEEP_MS,
    {
      method: last?.method ?? own.method,
      elapsedMs,
    },
  );
}

async function contentParsingAttempt(
  deps: FetcherDeps,
  url: string,
  javascript: boolean,
  attempts: Attempt[],
): Promise<Outcome> {
  const method: FetchMethod = javascript ? 'content_parsing_js' : 'content_parsing';
  const started = performance.now();
  let task: DfsTask | null = null;
  try {
    task = await (deps.contentParsing as NonNullable<FetcherDeps['contentParsing']>)({
      url,
      enableJavascript: javascript,
    });
  } catch (error) {
    deps.log.warn(
      `page fetcher: Content Parsing failed (${error instanceof Error ? error.message : 'error'})`,
    );
  }
  const elapsedMs = Math.round(performance.now() - started);
  const listPrice = javascript ? CONTENT_PARSING_MICROS.javascript : CONTENT_PARSING_MICROS.plain;
  // A call DataForSEO refused costs nothing; an answer costs what it says, or the list price.
  const costMicros =
    task === null ? 0 : typeof task.cost === 'number' ? microsFromDollars(task.cost) : listPrice;
  const read = task ? readContentParsing(task) : null;

  const outcome: Outcome = {
    method,
    status: read?.ok ? 'ok' : 'not_checked',
    reason: read?.ok ? null : task ? 'blocked' : 'fallback_failed',
    httpStatus: read?.httpStatus ?? null,
    contentType: null,
    finalUrl: url,
    title: read?.title ?? null,
    text: read?.ok ? read.text : null,
    otherText: null,
    lastModified: null,
    jsonLd: [],
    truncated: false,
    bytes: read?.ok ? Buffer.byteLength(read.text) : 0,
    elapsedMs,
    keepMs: read?.ok ? PAGE_KEEP_MS : task ? NOT_CHECKED_KEEP_MS : RETRY_KEEP_MS,
  };
  attempts.push({
    url,
    method,
    status: outcome.status,
    reason: outcome.reason,
    httpStatus: outcome.httpStatus,
    elapsedMs,
    costMicros,
  });
  return outcome;
}

export interface ContentParsingRead {
  readonly ok: boolean;
  /** The page's own status, when the item's `status_code` is an HTTP status. */
  readonly httpStatus: number | null;
  readonly title: string | null;
  readonly text: string;
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null)
    : [];
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.replace(/\s+/g, ' ').trim() : null;
}

/**
 * Reads a Content Parsing task (`result[0].items[0]`): the main topics' titles and content as the
 * text, else `page_as_markdown`; the first topic's `h_title` as the title. Field names follow
 * DataForSEO's published models (ContentParsingElement, PageContentInfo, TopicInfo).
 */
export function readContentParsing(task: DfsTask): ContentParsingRead {
  const blocked = (httpStatus: number | null = null): ContentParsingRead => ({
    ok: false,
    httpStatus,
    title: null,
    text: '',
  });
  if (task.status_code !== 20000) return blocked();
  const item = records(records(task.result)[0]?.items)[0];
  if (!item) return blocked();
  const code = typeof item.status_code === 'number' ? item.status_code : null;
  const httpStatus = code !== null && code >= 100 && code < 600 ? code : null;
  if (httpStatus !== null && httpStatus >= 400) return blocked(httpStatus);

  const content =
    typeof item.page_content === 'object' && item.page_content !== null ? item.page_content : {};
  const topics = records((content as Record<string, unknown>).main_topic);
  const lines: string[] = [];
  for (const topic of topics) {
    const heading = str(topic.main_title);
    if (heading) lines.push(heading);
    for (const entry of [...records(topic.primary_content), ...records(topic.secondary_content)]) {
      const text = str(entry.text);
      if (text && lines[lines.length - 1] !== text) lines.push(text);
    }
  }
  const markdown = typeof item.page_as_markdown === 'string' ? item.page_as_markdown.trim() : '';
  const text = lines.length > 0 ? lines.join('\n') : markdown;
  const first = topics[0];
  const title = str(first?.h_title) ?? str(first?.main_title);
  if (text === '' || looksLikeChallengeText(text)) return { ...blocked(httpStatus), title };
  return { ok: true, httpStatus, title, text };
}
