import { botUserAgent } from '@cq/core';
import { describe, expect, it } from 'vitest';
import type { AuditDeps } from '../src/audit/deps';
import { timeLimit } from '../src/audit/limits';
import { hasFaqMarkup, readSite } from '../src/audit/site';
import { NO_MODELS } from '../src/extract/project';
import type { FetcherDeps } from '../src/fetcher/fetcher';
import { llmsTxt, siteCrawlers } from '../src/fetcher/site-files';
import type { PageRead } from '../src/setup/site-check';
import { MemoryPageStore } from './memory-page-store';
import { html, redirect, site, text, type Handler } from './test-site';

// What an instant audit reads on the prospect's own site (step 10 section 4.1, stage 4; F1-05, F1-06),
// with the real page fetcher and its robots.txt rules on local sites.

const NOW = new Date('2026-12-18T10:00:00Z');
const AUDIT = {
  id: '55555555-5555-4555-8555-555555555555',
  workspaceId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  domain: 'corvana.com',
};

function fetcherDeps(store = new MemoryPageStore()): FetcherDeps & { store: MemoryPageStore } {
  return {
    store,
    userAgent: botUserAgent('https://app.citequotient.com'),
    contentParsing: null,
    contentParsingPaused: () => Promise.resolve(false),
    now: () => NOW,
    log: { warn: () => undefined },
    timeoutMs: 400,
    allowAddress: () => true,
  };
}

const statuses = (crawlers: Awaited<ReturnType<typeof siteCrawlers>>) =>
  Object.fromEntries(crawlers.map((crawler) => [crawler.token, crawler.status]));

describe('what robots.txt allows the AI crawlers (F1-05)', () => {
  it('reads the file once a day, crawler by crawler', async () => {
    const corvana = await site({
      '/robots.txt': text('User-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: *\nDisallow: /app\n'),
    });
    const deps = fetcherDeps();
    const crawlers = await siteCrawlers(deps, new URL(corvana.origin), ['/', '/pricing']);
    expect(crawlers).toHaveLength(9);
    expect(statuses(crawlers)).toMatchObject({ 'OAI-SearchBot': 'blocked', Googlebot: 'allowed' });
    await siteCrawlers(deps, new URL(corvana.origin), ['/']);
    expect(corvana.hits).toEqual(['/robots.txt']);
  });

  it('a site without the file allows everything; one that fails or never answers could not be checked', async () => {
    const none = await site({});
    const broken = await site({ '/robots.txt': text('oops', 503) });
    const silent = await site({ '/robots.txt': () => undefined });
    const all = async (origin: string) =>
      new Set(Object.values(statuses(await siteCrawlers(fetcherDeps(), new URL(origin), ['/']))));
    expect(await all(none.origin)).toEqual(new Set(['allowed']));
    expect(await all(broken.origin)).toEqual(new Set(['could_not_check']));
    expect(await all(silent.origin)).toEqual(new Set(['could_not_check']));
  });
});

describe('llms.txt, noted for information (F1-05)', () => {
  const read = async (routes: Record<string, Handler>) =>
    llmsTxt(fetcherDeps(), new URL((await site(routes)).origin));

  it('is there when the site answers with a text of its own, followed through redirects', async () => {
    expect(await read({ '/llms.txt': text('# Corvana\n> CRM for small teams\n') })).toBe('present');
    expect(
      await read({ '/llms.txt': redirect('/files/llms.txt'), '/files/llms.txt': text('# Corvana') }),
    ).toBe('present');
  });

  it('is absent when there is none, it is empty, or the site answers every address with a page', async () => {
    expect(await read({})).toBe('absent');
    expect(await read({ '/llms.txt': text(' \n') })).toBe('absent');
    expect(await read({ '/llms.txt': html('<h1>Corvana</h1>') })).toBe('absent');
    expect(await read({ '/llms.txt': text('<!doctype html><title>Corvana</title>') })).toBe('absent');
  });

  it('is not checked when the site refuses, fails, is silent or asks crawlers to stay out (SP-35)', async () => {
    expect(await read({ '/llms.txt': text('no', 403) })).toBe('not_checked');
    expect(await read({ '/llms.txt': text('no', 500) })).toBe('not_checked');
    expect(await read({ '/llms.txt': () => undefined })).toBe('not_checked');
    expect(
      await read({ '/robots.txt': text('User-agent: *\nDisallow: /'), '/llms.txt': text('# Corvana') }),
    ).toBe('not_checked');
  });
});

/** The prospect's site as a local one, its pages as `pages` gives them by path. */
function auditDeps(
  origin: string,
  pages: Readonly<Record<string, Partial<PageRead> | Promise<PageRead>>>,
): AuditDeps & { readonly asked: { url: string; source: string; projectId: string | undefined }[] } {
  const asked: { url: string; source: string; projectId: string | undefined }[] = [];
  return {
    asked,
    fetcher: fetcherDeps(),
    readPage: (url, _workspaceId, source, projectId) => {
      asked.push({ url, source, projectId });
      const path = url === 'https://corvana.com/' ? '/' : new URL(url).pathname;
      const page = pages[path];
      if (page instanceof Promise) return page;
      return Promise.resolve({
        status: page ? 'ok' : 'not_checked',
        reason: page ? null : 'not_found',
        method: 'own',
        httpStatus: page ? 200 : 404,
        finalUrl: `${origin}${path}`,
        title: page ? `Corvana ${path}` : null,
        text: page ? `Corvana ${path} text` : null,
        ...page,
      });
    },
    resolve: () => Promise.resolve('resolves'),
    models: NO_MODELS,
    files: { putFile: () => Promise.resolve(), deleteFile: () => Promise.resolve() },
    print: null,
    product: { name: 'CiteQuotient', url: 'https://app.citequotient.com/sign-up' },
  };
}

const FAQ = {
  '@context': 'https://schema.org',
  '@graph': [{ '@type': 'WebPage' }, { '@type': ['FAQPage'], mainEntity: [] }],
};

describe('the prospect’s key pages (F1-06)', () => {
  it('are read on the site its redirects end on, and the crawlers checked on the pages found', async () => {
    const corvana = await site({
      '/robots.txt': text('User-agent: GPTBot\nDisallow: /pricing\n'),
      '/llms.txt': text('# Corvana'),
    });
    const deps = auditDeps(corvana.origin, { '/': {}, '/pricing': { jsonLd: [FAQ] }, '/about': {} });
    const reading = await readSite(deps, AUDIT, 1, timeLimit(5_000));
    expect(reading.pages.map((page) => [page.page, page.status, page.missing])).toEqual([
      ['home', 'ok', false],
      ['about', 'ok', false],
      ['pricing', 'ok', false],
      ['services', 'not_checked', true],
      ['contact', 'not_checked', true],
    ]);
    expect(reading.pricing).toEqual({ state: 'read', hasFaq: true });
    expect(reading.llmsTxt).toBe('present');
    const gptbot = reading.crawlers.find((crawler) => crawler.token === 'GPTBot');
    expect(gptbot).toMatchObject({ status: 'partly', blockedPaths: ['/pricing'] });
    // Each read is metered under its own name, for the audit's project.
    expect(deps.asked[0]).toEqual({
      url: 'https://corvana.com/',
      source: `audit:${AUDIT.id}:1:home`,
      projectId: AUDIT.projectId,
    });
    expect(new Set(deps.asked.map((page) => page.source)).size).toBe(deps.asked.length);
  });

  it('a site that refuses readers leaves its blocks “not checked”, and its crawler rules still show', async () => {
    const corvana = await site({ '/robots.txt': text('User-agent: PerplexityBot\nDisallow: /\n') });
    const refused = { status: 'not_checked', reason: 'blocked', title: null, text: null } as const;
    const reading = await readSite(auditDeps(corvana.origin, { '/': refused }), AUDIT, 1, timeLimit(5_000));
    expect(reading.pages).toHaveLength(1);
    expect(reading.pricing).toEqual({ state: 'not_checked' });
    expect(statuses([...reading.crawlers])).toMatchObject({ PerplexityBot: 'blocked', GPTBot: 'allowed' });
  });

  it('says the pricing page is missing only when every usual address has none', async () => {
    const corvana = await site({});
    const none = await readSite(auditDeps(corvana.origin, { '/': {} }), AUDIT, 1, timeLimit(5_000));
    expect(none.pricing).toEqual({ state: 'missing' });
    const read = async (pricing: Partial<PageRead>) =>
      (
        await readSite(
          auditDeps(corvana.origin, { '/': {}, '/pricing': pricing }),
          AUDIT,
          1,
          timeLimit(5_000),
        )
      ).pricing;
    expect(await read({})).toEqual({ state: 'read', hasFaq: false });
    expect(await read({ status: 'not_checked', reason: 'robots', text: null })).toEqual({
      state: 'not_checked',
    });
    // DataForSEO read it for us: its text, not its markup.
    expect(await read({ method: 'content_parsing' })).toEqual({ state: 'not_checked' });
  });

  it('does not wait for a slow site: what is not in by the limit is “not checked”', async () => {
    const corvana = await site({});
    const never = new Promise<PageRead>(() => undefined);
    const started = Date.now();
    const slow = await readSite(
      auditDeps(corvana.origin, { '/': {}, '/about': never, '/pricing': {} }),
      AUDIT,
      1,
      timeLimit(300),
    );
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(slow.pages.map((page) => [page.page, page.status, page.missing])).toEqual(
      expect.arrayContaining([
        ['pricing', 'ok', false],
        // Nobody can say it has none.
        ['about', 'not_checked', false],
      ]),
    );
    const dead = await readSite(auditDeps(corvana.origin, { '/': never }), AUDIT, 1, timeLimit(100));
    expect(dead.pages).toMatchObject([{ page: 'home', status: 'not_checked', reason: 'timeout' }]);
    expect(new Set(dead.crawlers.map((crawler) => crawler.status))).toEqual(new Set(['could_not_check']));
    expect(dead.llmsTxt).toBe('not_checked');
  });
});

describe('FAQ markup', () => {
  it('is FAQPage anywhere in a page’s structured data, however it is written', () => {
    expect(hasFaqMarkup([FAQ])).toBe(true);
    expect(hasFaqMarkup({ '@type': 'https://schema.org/FAQPage' })).toBe(true);
    expect(hasFaqMarkup([{ '@type': 'Product', offers: { '@type': 'Offer' } }])).toBe(false);
    expect(hasFaqMarkup([{ name: 'FAQPage' }, 'FAQPage', null])).toBe(false);
  });
});
