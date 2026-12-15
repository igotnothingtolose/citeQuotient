import {
  cachedPage,
  cachedRobots,
  logFetch,
  recordPageUsage,
  savePage,
  saveRobots,
  type Db,
} from '@cq/db/pipeline';
import type { PageStore } from './fetcher';

/** The fetcher's pages, robots.txt files, log and usage, in Postgres (`@cq/db/pipeline`). */
export function databasePageStore(db: Db): PageStore {
  return {
    cachedPage: (normalizedUrl, now) => cachedPage(db, normalizedUrl, now),
    savePage: (page, keepMs) => savePage(db, page, keepMs),
    logFetch: (entry) => logFetch(db, entry),
    cachedRobots: (origin, now) => cachedRobots(db, origin, now),
    saveRobots: (origin, robots, now, keepMs) => saveRobots(db, origin, robots, now, keepMs),
    recordPageUsage: (usage, now) => recordPageUsage(db, usage, now),
  };
}
