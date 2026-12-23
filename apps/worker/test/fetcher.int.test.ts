import type { DfsTask } from '@cq/adapters';
import { botUserAgent } from '@cq/core';
import { spendSince } from '@cq/db/pipeline';
import {
  DATABASE_URL,
  createUser,
  createWorkspace,
  fillWorkspace,
  inRolledBackTransaction,
  type Tx,
} from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { fetchPage, type FetcherDeps } from '../src/fetcher/fetcher';
import { databasePageStore } from '../src/fetcher/store';
import { html, site, text } from './test-site';

// The page fetcher against the database: the 30-day page cache, robots.txt kept 24 hours, the
// fetch log, usage events and the daily spend. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const NOW = new Date('2026-12-15T09:10:00Z');
const HOUR_MS = 3_600_000;
const ARTICLE =
  '<html><head><title>Pricing</title></head><body><main><p>Starter costs $12 a month.</p></main></body></html>';

function deps(tx: Tx, clock: { now: Date }, overrides: Partial<FetcherDeps> = {}): FetcherDeps {
  return {
    store: databasePageStore(tx),
    userAgent: botUserAgent('https://app.example.com'),
    contentParsing: null,
    contentParsingPaused: () => Promise.resolve(false),
    now: () => clock.now,
    log: { warn: () => undefined },
    allowAddress: () => true,
    timeoutMs: 2000,
    ...overrides,
  };
}

async function project(tx: Tx) {
  const user = await createUser(tx, 'fetcher');
  const ws = await createWorkspace(tx, user, 'agency', 'Fetcher agency');
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  return { workspaceId: ws.id, projectId: rows.projectId };
}

describe('the page fetcher with the database (section 4.10)', () => {
  it('keeps a page 30 days and robots.txt 24 hours, and logs every fetch and its usage', async () => {
    const shop = await site({ '/pricing': html(ARTICLE) });
    await inRolledBackTransaction(sql, async (tx) => {
      const { workspaceId, projectId } = await project(tx);
      const clock = { now: NOW };
      const url = `${shop.origin}/pricing?utm_source=answer`;
      const first = await fetchPage(deps(tx, clock), {
        url,
        workspaceId,
        projectId,
        usageSource: 'test:page:1',
      });
      expect(first).toMatchObject({ status: 'ok', fromCache: false });

      const [page] = await tx<
        { id: string; status: string; text: string; expires_at: Date; normalized_url: string }[]
      >`
        select id, status, text, expires_at, normalized_url from public.pages
        where normalized_url like ${`${shop.origin}/%`}`;
      expect(page).toMatchObject({ id: first.pageId, status: 'ok', text: 'Starter costs $12 a month.' });
      expect(page?.normalized_url).toBe(`${shop.origin}/pricing`);
      expect(page?.expires_at.getTime()).toBe(NOW.getTime() + 30 * 24 * HOUR_MS);

      const [robots] = await tx<{ origin: string; http_status: number; expires_at: Date }[]>`
        select origin, http_status, expires_at from public.robots_cache where origin = ${shop.origin}`;
      expect(robots).toMatchObject({ origin: shop.origin, http_status: 404 });
      expect(robots?.expires_at.getTime()).toBe(NOW.getTime() + 24 * HOUR_MS);

      // The same page through another link, a day later: from the cache.
      clock.now = new Date(NOW.getTime() + 24 * HOUR_MS);
      const again = await fetchPage(deps(tx, clock), {
        url: `${shop.origin}/pricing#plans`,
        workspaceId,
        projectId,
        usageSource: 'test:page:2',
      });
      expect(again).toMatchObject({ fromCache: true, pageId: first.pageId });
      // A retried job records its usage once.
      await fetchPage(deps(tx, clock), { url, workspaceId, projectId, usageSource: 'test:page:2' });

      const fetches = await tx<{ method: string; status: string; http_status: number; page_id: string }[]>`
        select method, status, http_status, page_id from public.page_fetches where url like ${`${shop.origin}/%`}`;
      expect(fetches).toEqual([{ method: 'own', status: 'ok', http_status: 200, page_id: first.pageId }]);
      const usage = await tx<{ kind: string; source: string; project_id: string; cost: number }[]>`
        select kind, source, project_id, cost_micros::float8 as cost from public.usage_events
        where workspace_id = ${workspaceId} and kind = 'page_fetch' order by source`;
      expect(usage).toEqual([
        { kind: 'page_fetch', source: 'test:page:1', project_id: projectId, cost: 0 },
        { kind: 'page_fetch', source: 'test:page:2', project_id: projectId, cost: 0 },
      ]);
      expect(shop.hits).toEqual(['/robots.txt', '/pricing?utm_source=answer']);
    });
  });

  it('stores a page and a robots.txt with characters Postgres refuses, without them (step 12)', async () => {
    const shop = await site({
      '/robots.txt': text('User-agent: *\nAllow: /\n# \u0000\n'),
      '/odd': html(
        '<html><head><title>Odd\u0000 page</title><script type="application/ld+json">' +
          '{"@type":"Product","na\\u0000me":"Corvana \\ud83d"}</script></head>' +
          '<body><nav>Menu\u0000</nav><main><p>PipeLoop\u0000 leads.</p></main></body></html>',
      ),
    });
    await inRolledBackTransaction(sql, async (tx) => {
      const url = `${shop.origin}/odd`;
      expect(await fetchPage(deps(tx, { now: NOW }), { url })).toMatchObject({ status: 'ok' });
      const [page] = await tx`
        select title, text, other_text, json_ld from public.pages where normalized_url = ${url}`;
      expect(page).toEqual({
        title: 'Odd page',
        text: 'PipeLoop leads.',
        other_text: 'Menu',
        json_ld: [{ '@type': 'Product', name: 'Corvana ' }],
      });
      const [robots] = await tx`select body from public.robots_cache where origin = ${shop.origin}`;
      expect(robots?.body).toBe('User-agent: *\nAllow: /\n# \n');
    });
  });

  it('keeps a "not checked" result briefly, and counts Content Parsing in the daily spend', async () => {
    const shop = await site({ '/blocked': html('<h1>Forbidden</h1>', 403) });
    await inRolledBackTransaction(sql, async (tx) => {
      const clock = { now: NOW };
      const url = `${shop.origin}/blocked`;
      const spentBefore = await spendSince(tx, NOW);
      // Without Content Parsing: "not checked", tried again after an hour.
      expect(await fetchPage(deps(tx, clock), { url })).toMatchObject({
        status: 'not_checked',
        reason: 'blocked',
      });
      const [kept] = await tx<{ reason: string; text: string | null; expires_at: Date }[]>`
        select reason, text, expires_at from public.pages where normalized_url = ${url}`;
      expect(kept).toEqual({ reason: 'blocked', text: null, expires_at: new Date(NOW.getTime() + HOUR_MS) });
      expect(await fetchPage(deps(tx, clock), { url })).toMatchObject({ fromCache: true, reason: 'blocked' });

      // Two hours later, with Content Parsing: read, and the page row is updated in place.
      clock.now = new Date(NOW.getTime() + 2 * HOUR_MS);
      const parsed: DfsTask = {
        status_code: 20000,
        cost: 0.00015,
        result: [
          {
            items: [
              { status_code: 200, page_content: { main_topic: [{ primary_content: [{ text: 'Plans' }] }] } },
            ],
          },
        ],
      };
      const read = await fetchPage(deps(tx, clock, { contentParsing: () => Promise.resolve(parsed) }), {
        url,
      });
      expect(read).toMatchObject({ status: 'ok', method: 'content_parsing', costMicros: 150 });
      const pages = await tx<{ status: string; method: string; cost: number }[]>`
        select status, method, cost_micros::float8 as cost from public.pages where normalized_url = ${url}`;
      expect(pages).toEqual([{ status: 'ok', method: 'content_parsing', cost: 150 }]);
      expect((await spendSince(tx, NOW)) - spentBefore).toBe(150);
    });
  });
});
