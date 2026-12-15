import { brotliCompressSync, gzipSync } from 'node:zlib';
import type { ContentParsingRequest, DfsTask } from '@cq/adapters';
import { botUserAgent } from '@cq/core';
import type { FetchLogEntry, PageRecord, RobotsRecord, StoredPage } from '@cq/db/pipeline';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MAX_PAGE_BYTES,
  NOT_CHECKED_KEEP_MS,
  PAGE_KEEP_MS,
  RETRY_KEEP_MS,
  fetchPage,
  readContentParsing,
  type FetcherDeps,
  type PageStore,
} from '../src/fetcher/fetcher';
import { parseFetchJob } from '../src/fetcher/job';
import { html, redirect, site, text, type Handler } from './test-site';

const DAY_MS = 86_400_000;
const USER_AGENT = botUserAgent('https://app.example.com');

const ARTICLE = `<html><head><title>Pricing</title>
<script type="application/ld+json">{"@type":"Product","name":"CRM"}</script></head>
<body><nav><a href="/">Home</a></nav><main><h1>Pricing</h1><p>Starter costs $12 a month.</p></main></body></html>`;

class MemoryPageStore implements PageStore {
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

/** A Content Parsing task as DataForSEO's published models describe it (ContentParsingElement). */
function parsed(content: string, options: { cost?: number; status?: number; title?: string } = {}): DfsTask {
  return {
    id: '12151025-1535-0216-0000-a1b2c3d4e5f6',
    status_code: 20000,
    status_message: 'Ok.',
    cost: options.cost ?? 0.00015,
    result: [
      {
        crawl_progress: 'finished',
        crawl_status: null,
        items_count: 1,
        items: [
          {
            type: 'content_parsing_element',
            fetch_time: '2026-12-15 09:10:00 +00:00',
            status_code: options.status ?? 200,
            page_content: {
              header: { primary_content: [{ text: 'Site menu', url: null, urls: null }] },
              footer: { primary_content: [{ text: 'Footer links', url: null, urls: null }] },
              // An empty page comes back with no topics at all.
              main_topic: content
                ? [
                    {
                      h_title: options.title ?? 'Parsed title',
                      main_title: 'Pricing',
                      level: 1,
                      primary_content: [{ text: content, url: null, urls: null }],
                      secondary_content: null,
                    },
                  ]
                : [],
              secondary_topic: null,
            },
            page_as_markdown: content ? `# Pricing\n\n${content}` : null,
          },
        ],
      },
    ],
  };
}

function contentParsing(answers: (DfsTask | Error)[]): {
  readonly calls: ContentParsingRequest[];
  readonly call: (request: ContentParsingRequest) => Promise<DfsTask>;
} {
  const calls: ContentParsingRequest[] = [];
  return {
    calls,
    call: (request) => {
      calls.push(request);
      const next = answers.shift() ?? parsed('');
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  };
}

let clock = new Date('2026-12-15T09:10:00Z');
afterEach(() => {
  clock = new Date('2026-12-15T09:10:00Z');
});

function deps(store: PageStore, overrides: Partial<FetcherDeps> = {}): FetcherDeps {
  return {
    store,
    userAgent: USER_AGENT,
    contentParsing: null,
    contentParsingPaused: () => Promise.resolve(false),
    now: () => clock,
    log: { warn: () => undefined },
    // The test sites listen on the loopback address, which the worker itself never reaches.
    allowAddress: () => true,
    timeoutMs: 2000,
    ...overrides,
  };
}

const WORKSPACE = '11111111-1111-4111-8111-111111111111';

describe('the page fetcher (step 04 section 4.10)', () => {
  it('reads a page with an honest user agent, keeps it 30 days, and serves the next request from the cache', async () => {
    const shop = await site({ '/pricing': html(ARTICLE) });
    const store = new MemoryPageStore();
    const fetcher = deps(store);
    const url = `${shop.origin}/pricing`;

    const first = await fetchPage(fetcher, { url, workspaceId: WORKSPACE, usageSource: 'test:1' });
    expect(first).toMatchObject({
      status: 'ok',
      reason: null,
      method: 'own',
      fromCache: false,
      costMicros: 0,
    });
    expect(store.page(url)).toMatchObject({
      title: 'Pricing',
      text: 'Pricing\nStarter costs $12 a month.',
      json_ld: [{ '@type': 'Product', name: 'CRM' }],
      http_status: 200,
      truncated: false,
    });
    expect(Date.parse(store.page(url).expires_at) - clock.getTime()).toBe(PAGE_KEEP_MS);
    expect(shop.hits).toEqual(['/robots.txt', '/pricing']);
    expect(shop.agents).toEqual([USER_AGENT, USER_AGENT]);
    expect(USER_AGENT).toBe('CiteQuotientBot/1.0 (+https://app.example.com/bot)');

    // Within 30 days, from the cache: nothing is requested and nothing is spent.
    clock = new Date(clock.getTime() + 29 * DAY_MS);
    const second = await fetchPage(fetcher, {
      url: `${url}#section`,
      workspaceId: WORKSPACE,
      usageSource: 'test:2',
    });
    expect(second).toMatchObject({ status: 'ok', fromCache: true, pageId: first.pageId, costMicros: 0 });
    expect(shop.hits).toHaveLength(2);
    expect(store.log).toHaveLength(1);
    expect(store.usage.map((usage) => usage.source)).toEqual(['test:1', 'test:2']);

    // After 30 days the page is read again (and robots.txt with it).
    clock = new Date(clock.getTime() + 2 * DAY_MS);
    expect(await fetchPage(fetcher, { url })).toMatchObject({ fromCache: false, status: 'ok' });
    expect(shop.hits).toEqual(['/robots.txt', '/pricing', '/robots.txt', '/pricing']);
  });

  it('gives "not checked" for a page robots.txt disallows, without ever requesting it', async () => {
    const shop = await site({
      '/robots.txt': text('User-agent: *\nAllow: /\n\nUser-agent: CiteQuotientBot\nDisallow: /private/'),
      '/private/plans': html(ARTICLE),
      '/public': html(ARTICLE),
    });
    const store = new MemoryPageStore();
    const disallowed = await fetchPage(deps(store), { url: `${shop.origin}/private/plans` });
    expect(disallowed).toMatchObject({ status: 'not_checked', reason: 'robots', costMicros: 0 });
    expect(store.page(`${shop.origin}/private/plans`)).toMatchObject({ text: null, reason: 'robots' });
    expect(await fetchPage(deps(store), { url: `${shop.origin}/public` })).toMatchObject({ status: 'ok' });
    // robots.txt was read once for the origin and kept for 24 hours.
    expect(shop.hits).toEqual(['/robots.txt', '/public']);
    expect(store.log.map((entry) => entry.reason)).toEqual(['robots', null]);
  });

  it('cuts a 3 MB page at 2 MB and still reads its text', async () => {
    const paragraph = `<p>${'Lorem ipsum dolor sit amet. '.repeat(40)}</p>\n`;
    const shop = await site({
      '/huge': (_request, response) => {
        response.writeHead(200, { 'content-type': 'text/html' });
        let written = 0;
        const write = (): void => {
          while (written < 3 * 1024 * 1024) {
            written += paragraph.length;
            if (!response.write(paragraph)) {
              response.once('drain', write);
              return;
            }
          }
          response.end();
        };
        response.write('<html><body><main>');
        write();
      },
    });
    const store = new MemoryPageStore();
    const result = await fetchPage(deps(store), { url: `${shop.origin}/huge` });
    expect(result).toMatchObject({ status: 'ok' });
    const page = store.page(`${shop.origin}/huge`);
    expect(page.truncated).toBe(true);
    expect(page.bytes).toBe(MAX_PAGE_BYTES);
    expect(MAX_PAGE_BYTES).toBe(2 * 1024 * 1024);
    expect(page.text?.length).toBeGreaterThan(1_500_000);
  });

  it('reads gzip and brotli bodies', async () => {
    const shop = await site({
      '/gzip': (_request, response) => {
        response.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
        response.end(gzipSync(ARTICLE));
      },
      '/brotli': (_request, response) => {
        response.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'br' });
        response.end(brotliCompressSync(ARTICLE));
      },
    });
    const store = new MemoryPageStore();
    await fetchPage(deps(store), { url: `${shop.origin}/gzip` });
    await fetchPage(deps(store), { url: `${shop.origin}/brotli` });
    expect(store.page(`${shop.origin}/gzip`).text).toContain('Starter costs $12');
    expect(store.page(`${shop.origin}/brotli`).text).toContain('Starter costs $12');
  });

  it('falls back to Content Parsing on a 403, and records each attempt with its cost', async () => {
    const shop = await site({ '/blocked': html('<h1>Forbidden</h1>', 403) });
    const store = new MemoryPageStore();
    const parsing = contentParsing([parsed('Starter costs $12 a month.')]);
    const result = await fetchPage(deps(store, { contentParsing: parsing.call }), {
      url: `${shop.origin}/blocked`,
      workspaceId: WORKSPACE,
      projectId: null,
      usageSource: 'test:blocked',
    });
    expect(result).toMatchObject({ status: 'ok', method: 'content_parsing', costMicros: 150 });
    expect(parsing.calls).toEqual([{ url: `${shop.origin}/blocked`, enableJavascript: false }]);
    expect(store.page(`${shop.origin}/blocked`)).toMatchObject({
      text: 'Pricing\nStarter costs $12 a month.',
      title: 'Parsed title',
      cost_micros: 150,
      json_ld: [],
    });
    expect(
      store.log.map((entry) => [entry.method, entry.status, entry.httpStatus, entry.costMicros]),
    ).toEqual([
      ['own', 'not_checked', 403, 0],
      ['content_parsing', 'ok', 200, 150],
    ]);
    expect(store.usage).toEqual([
      { workspaceId: WORKSPACE, projectId: null, costMicros: 150, source: 'test:blocked' },
    ]);
  });

  it('tries JavaScript next, and a page still blocked is "not checked" for a day', async () => {
    const shop = await site({ '/fortress': html('<h1>Forbidden</h1>', 403) });
    const store = new MemoryPageStore();
    const parsing = contentParsing([parsed('', { status: 403 }), parsed('', { cost: 0.0015 })]);
    const result = await fetchPage(deps(store, { contentParsing: parsing.call }), {
      url: `${shop.origin}/fortress`,
    });
    expect(result).toMatchObject({
      status: 'not_checked',
      reason: 'blocked',
      method: 'content_parsing_js',
      costMicros: 1650,
    });
    expect(parsing.calls.map((call) => call.enableJavascript)).toEqual([false, true]);
    const page = store.page(`${shop.origin}/fortress`);
    expect(page).toMatchObject({ text: null, http_status: 403 });
    expect(Date.parse(page.expires_at) - clock.getTime()).toBe(NOT_CHECKED_KEEP_MS);
  });

  it('sends a bot challenge straight to Content Parsing with JavaScript', async () => {
    const shop = await site({
      '/challenge': html('<html><head><title>Just a moment...</title></head></html>', 503, {
        'cf-mitigated': 'challenge',
      }),
    });
    const store = new MemoryPageStore();
    const parsing = contentParsing([parsed('Starter costs $12 a month.', { cost: 0.0015 })]);
    const result = await fetchPage(deps(store, { contentParsing: parsing.call }), {
      url: `${shop.origin}/challenge`,
    });
    expect(result).toMatchObject({ status: 'ok', method: 'content_parsing_js', costMicros: 1500 });
    expect(parsing.calls).toEqual([{ url: `${shop.origin}/challenge`, enableJavascript: true }]);
  });

  it('renders a script-only page with JavaScript, keeping the JSON-LD from its own HTML', async () => {
    const shop = await site({
      '/app': html(
        '<html><head><title>App</title><script type="application/ld+json">{"@type":"SoftwareApplication"}</script>' +
          '<script src="/bundle.js"></script></head><body><div id="root"></div>' +
          '<noscript>You need to enable JavaScript to run this app.</noscript></body></html>',
      ),
    });
    const store = new MemoryPageStore();
    const parsing = contentParsing([parsed('A CRM for agencies.', { cost: 0.0015 })]);
    const result = await fetchPage(deps(store, { contentParsing: parsing.call }), {
      url: `${shop.origin}/app`,
    });
    expect(result).toMatchObject({ status: 'ok', method: 'content_parsing_js' });
    expect(parsing.calls.map((call) => call.enableJavascript)).toEqual([true]);
    expect(store.page(`${shop.origin}/app`)).toMatchObject({
      json_ld: [{ '@type': 'SoftwareApplication' }],
      text: 'Pricing\nA CRM for agencies.',
    });
  });

  it('labels PDFs and videos without downloading them', async () => {
    const binary =
      (type: string): Handler =>
      (_request, response) => {
        response.writeHead(200, { 'content-type': type });
        response.end(Buffer.alloc(512 * 1024, 1));
      };
    const shop = await site({
      '/report.pdf': binary('application/pdf'),
      '/download.pdf': binary('application/octet-stream'),
      '/clip': binary('video/mp4'),
      '/watch': html(
        '<html><head><title>Demo video</title><meta property="og:type" content="video.other">' +
          '<meta name="description" content="A two-minute demo."></head><body><script></script></body></html>',
      ),
      '/image': binary('image/png'),
    });
    const store = new MemoryPageStore();
    const fetcher = deps(store);
    expect(await fetchPage(fetcher, { url: `${shop.origin}/report.pdf` })).toMatchObject({
      status: 'pdf',
      reason: null,
    });
    expect(await fetchPage(fetcher, { url: `${shop.origin}/download.pdf` })).toMatchObject({ status: 'pdf' });
    expect(await fetchPage(fetcher, { url: `${shop.origin}/clip` })).toMatchObject({ status: 'video' });
    expect(await fetchPage(fetcher, { url: `${shop.origin}/watch` })).toMatchObject({ status: 'video' });
    expect(await fetchPage(fetcher, { url: `${shop.origin}/image` })).toMatchObject({
      status: 'not_checked',
      reason: 'unsupported_type',
    });
    expect(store.page(`${shop.origin}/report.pdf`)).toMatchObject({
      text: null,
      bytes: 0,
      content_type: 'application/pdf',
    });
    expect(store.page(`${shop.origin}/watch`)).toMatchObject({
      title: 'Demo video',
      text: 'A two-minute demo.',
    });
  });

  it('never fetches behind a login', async () => {
    const shop = await site({ '/account': html('<h1>Sign in</h1>', 401, { 'www-authenticate': 'Basic' }) });
    const store = new MemoryPageStore();
    const parsing = contentParsing([]);
    const fetcher = deps(store, { contentParsing: parsing.call });
    expect(await fetchPage(fetcher, { url: `${shop.origin}/account` })).toMatchObject({
      status: 'not_checked',
      reason: 'login',
    });
    const withCredentials = `${shop.origin.replace('http://', 'http://user:pass@')}/account`;
    expect(await fetchPage(fetcher, { url: withCredentials })).toMatchObject({
      reason: 'login',
      pageId: null,
    });
    expect(shop.hits).toEqual(['/robots.txt', '/account']);
    expect(parsing.calls).toEqual([]);
  });

  it('follows up to five redirects, asking robots.txt of every site on the way', async () => {
    const other = await site({
      '/robots.txt': text('User-agent: *\nDisallow: /landing'),
      '/landing': html(ARTICLE),
    });
    const routes: Record<string, Handler> = {
      '/away': redirect(`${other.origin}/landing`),
      '/final': html(ARTICLE),
      '/loop0': redirect('/loop1'),
    };
    for (let step = 1; step <= 5; step += 1)
      routes[`/hop${step}`] = redirect(step === 5 ? '/final' : `/hop${step + 1}`);
    for (let step = 1; step <= 6; step += 1) routes[`/loop${step}`] = redirect(`/loop${step + 1}`);
    const shop = await site(routes);
    const store = new MemoryPageStore();
    const fetcher = deps(store);

    expect(await fetchPage(fetcher, { url: `${shop.origin}/hop1` })).toMatchObject({ status: 'ok' });
    expect(store.page(`${shop.origin}/hop1`).final_url).toBe(`${shop.origin}/final`);
    expect(await fetchPage(fetcher, { url: `${shop.origin}/loop0` })).toMatchObject({
      status: 'not_checked',
      reason: 'too_many_redirects',
    });
    expect(await fetchPage(fetcher, { url: `${shop.origin}/away` })).toMatchObject({
      status: 'not_checked',
      reason: 'robots',
    });
    expect(other.hits).toEqual(['/robots.txt']);
  });

  it('reads nothing from a site whose robots.txt cannot be reached, and tries again within the hour', async () => {
    const shop = await site({ '/robots.txt': text('down', 503), '/page': html(ARTICLE) });
    const store = new MemoryPageStore();
    expect(await fetchPage(deps(store), { url: `${shop.origin}/page` })).toMatchObject({
      status: 'not_checked',
      reason: 'robots_unreachable',
    });
    expect(shop.hits).toEqual(['/robots.txt']);
    expect(Date.parse(store.page(`${shop.origin}/page`).expires_at) - clock.getTime()).toBe(RETRY_KEEP_MS);
  });

  it('gives up after its time limit, and a page that times out is tried again within the hour', async () => {
    const shop = await site({
      '/robots.txt': text(''),
      '/slow': () => undefined,
    });
    const store = new MemoryPageStore();
    const result = await fetchPage(deps(store, { timeoutMs: 300 }), { url: `${shop.origin}/slow` });
    expect(result).toMatchObject({ status: 'not_checked', reason: 'timeout' });
    expect(Date.parse(store.page(`${shop.origin}/slow`).expires_at) - clock.getTime()).toBe(RETRY_KEEP_MS);
  });

  it('without Content Parsing, or while DataForSEO is paused, leaves a blocked page "not checked"', async () => {
    const shop = await site({ '/blocked': html('<h1>Forbidden</h1>', 403) });
    const store = new MemoryPageStore();
    expect(await fetchPage(deps(store), { url: `${shop.origin}/blocked` })).toMatchObject({
      status: 'not_checked',
      reason: 'blocked',
      costMicros: 0,
    });
    const parsing = contentParsing([]);
    const paused = deps(new MemoryPageStore(), {
      contentParsing: parsing.call,
      contentParsingPaused: () => Promise.resolve(true),
    });
    expect(await fetchPage(paused, { url: `${shop.origin}/blocked` })).toMatchObject({ reason: 'blocked' });
    expect(parsing.calls).toEqual([]);
  });

  it('keeps going when Content Parsing itself fails, spending nothing', async () => {
    const shop = await site({ '/blocked': html('<h1>Forbidden</h1>', 403) });
    const store = new MemoryPageStore();
    const parsing = contentParsing([new Error('DataForSEO answered 500')]);
    const result = await fetchPage(deps(store, { contentParsing: parsing.call }), {
      url: `${shop.origin}/blocked`,
    });
    expect(result).toMatchObject({ status: 'not_checked', reason: 'blocked', costMicros: 0 });
    expect(parsing.calls).toHaveLength(1);
    expect(Date.parse(store.page(`${shop.origin}/blocked`).expires_at) - clock.getTime()).toBe(RETRY_KEEP_MS);
  });

  it('refuses addresses it must never try, without storing anything', async () => {
    const store = new MemoryPageStore();
    const fetcher = deps(store, { allowAddress: undefined });
    for (const [url, reason] of [
      ['not a url', 'invalid_url'],
      ['ftp://example.com/file', 'unsupported_url'],
      ['http://169.254.169.254/latest/meta-data/', 'private_address'],
    ] as const) {
      expect(await fetchPage(fetcher, { url })).toMatchObject({
        status: 'not_checked',
        reason,
        pageId: null,
      });
    }
    expect(store.pages.size).toBe(0);
  });
});

describe('Content Parsing answers', () => {
  it('reads the main topics, falls back to the markdown, and treats errors and challenges as blocked', () => {
    expect(readContentParsing(parsed('Hello.'))).toEqual({
      ok: true,
      httpStatus: 200,
      title: 'Parsed title',
      text: 'Pricing\nHello.',
    });
    expect(readContentParsing({ status_code: 40501, result: null })).toMatchObject({ ok: false });
    expect(readContentParsing(parsed('', { status: 404 }))).toMatchObject({ ok: false, httpStatus: 404 });
    expect(readContentParsing(parsed('Just a moment... Verifying you are human.'))).toMatchObject({
      ok: false,
    });
    const markdownOnly = parsed('x');
    const item = (markdownOnly.result as { items: Record<string, unknown>[] }[])[0]?.items[0];
    if (item) item.page_content = null;
    expect(readContentParsing(markdownOnly)).toMatchObject({ ok: true, text: '# Pricing\n\nx' });
  });
});

describe('fetch-page jobs', () => {
  it('need a URL, and a usage source when they are read for a workspace', () => {
    expect(parseFetchJob({ url: 'https://example.com/' })).toEqual({ url: 'https://example.com/' });
    expect(
      parseFetchJob({ url: 'https://example.com/', workspaceId: WORKSPACE, usageSource: 'audit:1:page:2' }),
    ).toEqual({
      url: 'https://example.com/',
      workspaceId: WORKSPACE,
      projectId: null,
      usageSource: 'audit:1:page:2',
    });
    expect(() => parseFetchJob({})).toThrow('needs the page URL');
    expect(() => parseFetchJob({ url: 'https://example.com/', workspaceId: WORKSPACE })).toThrow(
      'usage source',
    );
    expect(() => parseFetchJob({ url: 'https://example.com/', workspaceId: 'w1', usageSource: 'x' })).toThrow(
      'by id',
    );
  });
});
