import { storableText } from '@cq/core';
import { iso, json, type Db } from './db';

/** Pages are kept 30 days by normalised URL (SP-25, SP-37); robots.txt 24 hours. */
export const PAGE_CACHE_DAYS = 30;
export const ROBOTS_CACHE_HOURS = 24;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** What is kept of a page's title: nobody writes a longer one but to fill it. */
export const PAGE_TITLE_CHARS = 500;

const storable = (text: string | null): string | null => (text === null ? null : storableText(text));

export type FetchMethod = 'own' | 'content_parsing' | 'content_parsing_js';
export type PageStatus = 'ok' | 'pdf' | 'video' | 'not_checked';

/** A page as the fetcher stores and serves it. */
export interface PageRecord {
  readonly normalized_url: string;
  readonly url: string;
  readonly final_url: string | null;
  readonly method: FetchMethod;
  readonly status: PageStatus;
  /** Why a page is "not checked" (robots, blocked, login, not_found, http_error, timeout ...). */
  readonly reason: string | null;
  readonly http_status: number | null;
  readonly content_type: string | null;
  readonly title: string | null;
  readonly text: string | null;
  /** What reader mode leaves out, one piece to a line; null when Content Parsing read the page (step 12). */
  readonly other_text: string | null;
  /** The page's `Last-Modified` header, when our own fetch read it. */
  readonly last_modified: string | null;
  readonly json_ld: readonly unknown[];
  readonly truncated: boolean;
  readonly bytes: number;
  readonly elapsed_ms: number;
  readonly cost_micros: number;
  readonly fetched_at: string;
  readonly expires_at: string;
}

const PAGE_COLUMNS = `id, normalized_url, url, final_url, method, status, reason, http_status, content_type, title,
  text, other_text, last_modified, json_ld, truncated, bytes, elapsed_ms, cost_micros::float8 as cost_micros,
  fetched_at, expires_at`;

export interface StoredPage extends PageRecord {
  readonly id: string;
}

/** The cached page, while it is still fresh: 30 days for a page, less for a "not checked" result. */
export async function cachedPage(db: Db, normalizedUrl: string, now: Date): Promise<StoredPage | null> {
  const [row] = await db<StoredPage[]>`
    select ${db.unsafe(PAGE_COLUMNS)} from public.pages
    where normalized_url = ${normalizedUrl} and expires_at > ${iso(now)}`;
  return row ?? null;
}

/**
 * Stores a fetch's result, replacing an older copy, and returns its id. A page is kept 30 days;
 * the fetcher keeps a "not checked" result for less (`keepMs`), so a fixed block clears sooner.
 */
export async function savePage(
  db: Db,
  page: Omit<PageRecord, 'expires_at'>,
  keepMs: number = PAGE_CACHE_DAYS * DAY_MS,
): Promise<string> {
  const expires = new Date(Date.parse(page.fetched_at) + keepMs);
  const [row] = await db<{ id: string }[]>`
    insert into public.pages (normalized_url, url, final_url, method, status, reason, http_status, content_type,
                              title, text, other_text, last_modified, json_ld, truncated, bytes, elapsed_ms,
                              cost_micros, currency, fetched_at, expires_at)
    values (${page.normalized_url}, ${page.url}, ${page.final_url}, ${page.method}, ${page.status}, ${page.reason},
            ${page.http_status}, ${page.content_type}, ${storable(page.title)}, ${storable(page.text)},
            ${storable(page.other_text)}, ${page.last_modified}, ${json(db, page.json_ld)}, ${page.truncated},
            ${page.bytes}, ${page.elapsed_ms}, ${page.cost_micros}, 'USD', ${page.fetched_at}, ${iso(expires)})
    on conflict (normalized_url) do update set
      url = excluded.url, final_url = excluded.final_url, method = excluded.method, status = excluded.status,
      reason = excluded.reason, http_status = excluded.http_status, content_type = excluded.content_type,
      title = excluded.title, text = excluded.text, other_text = excluded.other_text,
      last_modified = excluded.last_modified, json_ld = excluded.json_ld, truncated = excluded.truncated,
      bytes = excluded.bytes, elapsed_ms = excluded.elapsed_ms, cost_micros = excluded.cost_micros,
      fetched_at = excluded.fetched_at, expires_at = excluded.expires_at
    returning id`;
  if (!row) throw new Error('the page was not stored');
  return row.id;
}

export interface FetchLogEntry {
  readonly pageId: string | null;
  readonly url: string;
  readonly method: FetchMethod;
  readonly status: PageStatus;
  readonly reason: string | null;
  readonly httpStatus: number | null;
  readonly elapsedMs: number;
  readonly costMicros: number;
  readonly fetchedAt: Date;
}

/** Every fetch attempt, for spend and failure figures: method, status, time and cost (section 4.10). */
export async function logFetch(db: Db, entry: FetchLogEntry): Promise<void> {
  await db`
    insert into public.page_fetches (page_id, url, method, status, reason, http_status, elapsed_ms, cost_micros,
                                     currency, fetched_at)
    values (${entry.pageId}, ${entry.url}, ${entry.method}, ${entry.status}, ${entry.reason}, ${entry.httpStatus},
            ${entry.elapsedMs}, ${entry.costMicros}, 'USD', ${iso(entry.fetchedAt)})`;
}

/**
 * A robots.txt as the fetcher found it: `http_status` 2xx with the file's `body`; 4xx (no file),
 * which allows every path; 429, 5xx or null (not reachable), which allows none (RFC 9309).
 */
export interface RobotsRecord {
  readonly body: string | null;
  readonly http_status: number | null;
}

export async function cachedRobots(db: Db, origin: string, now: Date): Promise<RobotsRecord | null> {
  const [row] = await db<RobotsRecord[]>`
    select body, http_status from public.robots_cache where origin = ${origin} and expires_at > ${iso(now)}`;
  return row ?? null;
}

/** Keeps a robots.txt 24 hours; the fetcher keeps one it could not reach for less (`keepMs`). */
export async function saveRobots(
  db: Db,
  origin: string,
  robots: RobotsRecord,
  now: Date,
  keepMs: number = ROBOTS_CACHE_HOURS * HOUR_MS,
): Promise<void> {
  const expires = new Date(now.getTime() + keepMs);
  await db`
    insert into public.robots_cache (origin, body, http_status, fetched_at, expires_at)
    values (${origin}, ${storable(robots.body)}, ${robots.http_status}, ${iso(now)}, ${iso(expires)})
    on conflict (origin) do update set body = excluded.body, http_status = excluded.http_status,
      fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`;
}

/**
 * A page fetched for a project (an audit, source gaps or onboarding): one usage event, carrying
 * what the fetch cost. `source` keeps it to one event per request.
 */
export async function recordPageUsage(
  db: Db,
  usage: {
    readonly workspaceId: string;
    readonly projectId: string | null;
    readonly costMicros: number;
    readonly source: string;
  },
  now: Date,
): Promise<void> {
  await db`
    insert into public.usage_events (workspace_id, project_id, kind, quantity, cost_micros, currency, source, occurred_at)
    values (${usage.workspaceId}, ${usage.projectId}, 'page_fetch', 1, ${usage.costMicros}, 'USD', ${usage.source},
            ${iso(now)})
    on conflict (source) do nothing`;
}
