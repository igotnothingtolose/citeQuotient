import type { FetchLogEntry, PageRecord, RobotsRecord, StoredPage } from '@cq/db/pipeline';
import type { PageStore } from '../src/fetcher/fetcher';

/** The page fetcher's store in memory, for the tests that run the real fetcher on a local site. */
export class MemoryPageStore implements PageStore {
  readonly pages = new Map<string, StoredPage>();
  readonly robots = new Map<string, { record: RobotsRecord; expires: number }>();
  readonly log: FetchLogEntry[] = [];
  readonly usage: { workspaceId: string; projectId: string | null; costMicros: number; source: string }[] =
    [];

  cachedPage(normalizedUrl: string, now: Date): Promise<StoredPage | null> {
    const page = this.pages.get(normalizedUrl);
    return Promise.resolve(page && Date.parse(page.expires_at) > now.getTime() ? page : null);
  }

  savePage(page: Omit<PageRecord, 'expires_at'>, keepMs: number): Promise<string> {
    const id = this.pages.get(page.normalized_url)?.id ?? `page-${this.pages.size + 1}`;
    const expires = new Date(Date.parse(page.fetched_at) + keepMs).toISOString();
    this.pages.set(page.normalized_url, { ...page, id, expires_at: expires });
    return Promise.resolve(id);
  }

  logFetch(entry: FetchLogEntry): Promise<void> {
    this.log.push(entry);
    return Promise.resolve();
  }

  cachedRobots(origin: string, now: Date): Promise<RobotsRecord | null> {
    const kept = this.robots.get(origin);
    return Promise.resolve(kept && kept.expires > now.getTime() ? kept.record : null);
  }

  saveRobots(origin: string, record: RobotsRecord, now: Date, keepMs: number): Promise<void> {
    this.robots.set(origin, { record, expires: now.getTime() + keepMs });
    return Promise.resolve();
  }

  recordPageUsage(usage: MemoryPageStore['usage'][number]): Promise<void> {
    if (!this.usage.some((existing) => existing.source === usage.source)) this.usage.push(usage);
    return Promise.resolve();
  }

  page(url: string): StoredPage {
    const page = [...this.pages.values()].find((stored) => stored.url === url);
    if (!page) throw new Error(`no page stored for ${url}`);
    return page;
  }
}
