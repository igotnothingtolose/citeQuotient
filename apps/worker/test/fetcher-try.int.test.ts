import { botUserAgent } from '@cq/core';
import { DATABASE_URL, inRolledBackTransaction, type Tx } from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { fetchPage, type FetcherDeps } from '../src/fetcher/fetcher';
import { databasePageStore } from '../src/fetcher/store';
import { describeTry, storedPage } from '../src/fetcher/try';
import { html, site, text, type Handler } from './test-site';

// `pnpm fetcher:try` (step 04 testing instruction 5): what it shows for the four kinds of page the
// founders point it at, read here from a local site through the database.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const NOW = new Date('2026-12-15T09:10:00Z');

function deps(tx: Tx): FetcherDeps {
  return {
    store: databasePageStore(tx),
    userAgent: botUserAgent('https://app.example.com'),
    contentParsing: null,
    contentParsingPaused: () => Promise.resolve(false),
    now: () => NOW,
    log: { warn: () => undefined },
    allowAddress: () => true,
    timeoutMs: 2000,
  };
}

const binary =
  (body: Buffer, contentType: string): Handler =>
  (_request, response) => {
    response.writeHead(200, { 'content-type': contentType });
    response.end(body);
  };

async function tryPage(tx: Tx, url: string): Promise<string[]> {
  const result = await fetchPage(deps(tx), { url });
  return describeTry(url, result, result.pageId ? await storedPage(tx, result.pageId) : null);
}

describe('pnpm fetcher:try', () => {
  it('shows robots.txt refusals, the 2 MB cap, PDF labels and the cache in words', async () => {
    const big = `<html><head><title>Big</title></head><body><main><p>${'word '.repeat(700_000)}</p></main></body></html>`;
    const test = await site({
      '/robots.txt': text('User-agent: CiteQuotientBot\nDisallow: /private\n'),
      '/private/page': html('<html><body>secret</body></html>'),
      '/big': html(big),
      '/guide.pdf': binary(Buffer.from('%PDF-1.7\n'), 'application/pdf'),
      '/app': html(
        '<html><head><title>App</title></head><body><div id="root"></div><script src="/a.js"></script></body></html>',
      ),
    });
    await inRolledBackTransaction(sql, async (tx) => {
      const refused = await tryPage(tx, `${test.origin}/private/page`);
      expect(refused[1]).toBe('  not checked: robots, by our own request; cost $0.00000.');

      const cut = await tryPage(tx, `${test.origin}/big`);
      expect(cut[1]).toBe('  read, by our own request; cost $0.00000.');
      expect(cut[2]).toMatch(
        /^ {2}200 text\/html; charset=utf-8; 2\.00 MB, cut at the 2 MB cap; \d+ ms; kept until 2027-01-14 09:10 UTC\.$/,
      );
      expect(cut[3]).toMatch(/^ {2}Title: “Big”; \d+ characters of text; 0 JSON-LD items\.$/);

      const pdf = await tryPage(tx, `${test.origin}/guide.pdf`);
      expect(pdf[1]).toBe('  labelled PDF, not parsed, by our own request; cost $0.00000.');

      const app = await tryPage(tx, `${test.origin}/app`);
      expect(app[1]).toMatch(/^ {2}not checked: [a-z ]+, by our own request; cost \$0\.00000\.$/);

      const again = await tryPage(tx, `${test.origin}/big`);
      expect(again[1]).toBe('  read, by our own request, from the cache; cost $0.00000.');
    });
  });
});
