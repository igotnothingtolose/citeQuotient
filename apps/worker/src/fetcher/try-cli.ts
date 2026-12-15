import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DataForSeoClient } from '@cq/adapters';
import { botUserAgent } from '@cq/core';
import { submissionsPaused } from '@cq/db/pipeline';
import postgres from 'postgres';
import { fetchPage, type FetcherDeps } from './fetcher';
import { databasePageStore } from './store';
import { describeTry, storedPage } from './try';

/*
 * `pnpm fetcher:try <url>...` (step 04 testing instruction 5): the page fetcher, run on this
 * machine exactly as the worker runs it, on the pages given. Pages, robots.txt files and the fetch
 * log go to the database in DATABASE_URL (the local one from .env.local unless the shell sets
 * another), so a second try inside 30 days comes from the cache. Content Parsing, which DataForSEO
 * charges for ($0.00015, or $0.0015 with JavaScript), runs only when DATAFORSEO_LOGIN and
 * DATAFORSEO_PASSWORD are set in the shell, which only the founders do; without them a page that
 * turns the fetcher away stays "not checked". Messages never show a variable's value.
 */

const urls = process.argv.slice(2).filter((arg) => arg !== '--');
if (urls.length === 0) {
  console.error('Give the pages to read: pnpm fetcher:try <url> [<url> ...]');
  process.exit(1);
}

const envFile = fileURLToPath(new URL('../../../../.env.local', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile); // Variables set in the shell win.

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error(
    'Set DATABASE_URL: the local database (`pnpm db:start`) or staging, entered with `read -rs`.',
  );
  process.exit(1);
}
const login = process.env.DATAFORSEO_LOGIN?.trim();
const password = process.env.DATAFORSEO_PASSWORD?.trim();
const dataforseo = login && password ? new DataForSeoClient({ login, password, fetch }) : null;

const db = postgres(databaseUrl, { max: 2, prepare: false, onnotice: () => undefined });
const deps: FetcherDeps = {
  store: databasePageStore(db),
  userAgent: botUserAgent(process.env.APP_URL?.trim() || 'http://localhost:3000'),
  contentParsing: dataforseo ? (request) => dataforseo.contentParsing(request) : null,
  contentParsingPaused: () => submissionsPaused(db),
  now: () => new Date(),
  log: console,
};

console.log(
  `As ${deps.userAgent}; Content Parsing ${dataforseo ? 'on: a refused page costs up to $0.0015' : 'off (no DataForSEO login in this shell)'}.`,
);
try {
  for (const url of urls) {
    const result = await fetchPage(deps, { url });
    const page = result.pageId ? await storedPage(db, result.pageId) : null;
    for (const line of describeTry(url, result, page)) console.log(line);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.end();
}
