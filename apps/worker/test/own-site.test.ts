import { botUserAgent } from '@cq/core';
import { describe, expect, it } from 'vitest';
import type { FetcherDeps } from '../src/fetcher/fetcher';
import { sitemapUrls } from '../src/fetcher/site-files';
import { fetcherPageReader } from '../src/setup/site-check';
import { readOwnSite, type OwnSiteRequest } from '../src/sources/own-site';
import { readsRobotsAnew } from '../src/sources/page';
import { turns } from '../src/sources/sources';
import { MemoryPageStore } from './memory-page-store';
import { html, redirect, site, text, type Handler, type TestSite } from './test-site';

// The client's own site as the monthly check reads it (step 12 section 4.4; F5-07, F5-08), with the
// real page fetcher and its robots.txt rules on local sites.

const NOW = new Date('2026-12-01T06:00:00Z');
const WORKSPACE = '11111111-1111-4111-8111-111111111111';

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

const page = (title: string, body: string, headers: Record<string, string> = {}): Handler =>
  html(
    `<html><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`,
    200,
    headers,
  );
const xml =
  (body: string): Handler =>
  (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/xml' });
    response.end(body);
  };
const urlset = (...urls: string[]) =>
  `<?xml version="1.0"?><urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;

const HOME = page('Corvana', '<p>The CRM for small teams that sell on WhatsApp.</p>');
const PRICING = page('Pricing', '<p>Starter costs ₹799 a month.</p>', {
  'last-modified': 'Tue, 10 Nov 2026 08:00:00 GMT',
});

async function check(corvana: TestSite, extra: Partial<OwnSiteRequest> = {}, deps = fetcherDeps()) {
  const read = fetcherPageReader(deps, 86_400_000);
  const names: string[] = [];
  const reading = await readOwnSite(
    deps,
    (url, name) => {
      names.push(name);
      return read(url, WORKSPACE, `source:check:${name}`);
    },
    {
      homeUrl: `${corvana.origin}/`,
      cited: [],
      rivals: ['PipeLoop'],
      ...extra,
    },
  );
  if (reading.down !== null) throw new Error(`the site was down: ${reading.down}`);
  const path = (url: string) => url.replace(corvana.origin, '');
  return {
    ...reading,
    names,
    deps,
    states: reading.pages.map((each) => `${each.role} ${path(each.url)} ${each.state}`),
  };
}

describe('the client’s own pages (F5-07)', () => {
  it('reads the key pages, and says which the site does not have', async () => {
    const corvana = await site({
      '/': HOME,
      '/about': page('About', '<p>Founded in 2019.</p>'),
      '/pricing': PRICING,
    });
    const { states, pages, crawlers, llmsTxt } = await check(corvana);
    expect(states).toEqual([
      'home / read',
      'about /about read',
      'pricing /pricing read',
      'services /services missing',
      'contact /contact missing',
      'comparison /compare missing',
      'faq /faq missing',
    ]);
    // The dates a site check needs: the page's own, and when it was read (F5-08).
    const pricing = pages.find((each) => each.role === 'pricing');
    expect(pricing).toMatchObject({ lastModified: new Date('2026-11-10T08:00:00Z'), fetchedAt: NOW });
    expect(pages[0]).toMatchObject({ lastModified: null, jsonLd: [], title: 'Corvana' });
    expect(crawlers).toHaveLength(9);
    expect(llmsTxt).toBe('absent');
  });

  it('finds a comparison page and an FAQ through the sitemap, a rival’s first', async () => {
    const corvana = await site({
      '/': HOME,
      '/sitemap.xml': (request, response) =>
        xml(
          urlset(
            `http://${request.headers.host}/compare/crm-types`,
            `http://${request.headers.host}/corvana-vs-pipeloop`,
            `http://${request.headers.host}/help/faqs`,
          ),
        )(request, response),
      '/corvana-vs-pipeloop': page('Corvana vs PipeLoop', '<p>Which one fits you?</p>'),
      '/help/faqs': page('Frequently asked questions', '<p>Is there a trial? Yes.</p>'),
    });
    const { states } = await check(corvana);
    expect(states).toContain('comparison /corvana-vs-pipeloop read');
    expect(states).toContain('faq /help/faqs read');
    expect(corvana.hits).not.toContain('/compare/crm-types');
  });

  it('is not taken in by a site that answers every address', async () => {
    const lost = page('Page not found', '<p>We looked everywhere.</p>');
    const corvana = await site({ '/': HOME, '/compare': lost, '/comparison': redirect('/'), '/faq': lost });
    const { states } = await check(corvana);
    expect(states).toContain('comparison /compare missing');
    expect(states).toContain('faq /faq missing');
  });

  it('does not look for an FAQ when a key page has one', async () => {
    const corvana = await site({
      '/': HOME,
      '/pricing': html(
        `<html><head><title>Pricing</title><script type="application/ld+json">{"@type":"FAQPage"}</script></head>
         <body><main><h1>Pricing</h1><p>Starter costs ₹799 a month.</p></main></body></html>`,
      ),
    });
    const { states } = await check(corvana);
    expect(states.filter((state) => state.startsWith('faq'))).toEqual([]);
    expect(corvana.hits).not.toContain('/faq');
  });

  it('adds the pages the answers cite most, ten in all, each once', async () => {
    const blog = (n: number) => `/blog/${n}`;
    const corvana = await site({
      '/': HOME,
      '/pricing': PRICING,
      ...Object.fromEntries(
        Array.from({ length: 12 }, (_, n) => [blog(n), page(`Post ${n}`, '<p>About selling.</p>')]),
      ),
      '/old': redirect('/pricing'),
    });
    const at = (path: string) => `${corvana.origin}${path}`;
    const { pages, states } = await check(corvana, {
      cited: [at('/pricing'), at('/old'), at('/gone'), ...Array.from({ length: 12 }, (_, n) => at(blog(n)))],
    });
    expect(pages.filter((each) => each.state === 'read')).toHaveLength(8);
    expect(states.filter((state) => state.startsWith('pricing'))).toHaveLength(1);
    expect(states).toContain('cited /gone missing');
    // An address that leads to a page read already is not a page of its own.
    expect(states.some((state) => state.includes('/old'))).toBe(false);
  });

  it('says “not checked” for a page robots.txt keeps us out of, and does not ask for it', async () => {
    const corvana = await site({
      '/': HOME,
      '/robots.txt': text('User-agent: *\nDisallow: /pricing\n'),
      '/pricing': PRICING,
    });
    const { pages, crawlers } = await check(corvana);
    expect(pages.find((each) => each.role === 'pricing')).toMatchObject({
      url: `${corvana.origin}/pricing`,
      state: 'not_checked',
      reason: 'robots',
    });
    expect(corvana.hits).not.toContain('/pricing');
    // The same rule keeps the AI crawlers out of that page.
    expect(crawlers.every((crawler) => crawler.status === 'partly')).toBe(true);
  });

  it('checks nothing while the site is down, and a site that shuts us out as it is', async () => {
    const down = await site({ '/': html('try later', 503) });
    const deps = fetcherDeps();
    const read = fetcherPageReader(deps, 86_400_000);
    const ask = (origin: string) =>
      readOwnSite(deps, (url, name) => read(url, WORKSPACE, name), {
        homeUrl: `${origin}/`,
        cited: [],
        rivals: [],
      });
    expect(await ask(down.origin)).toEqual({ down: 'server_error' });

    const shut = await site({ '/': HOME, '/robots.txt': text('User-agent: *\nDisallow: /\n') });
    const reading = await ask(shut.origin);
    expect(reading).toMatchObject({
      down: null,
      pages: [{ role: 'home', state: 'not_checked', reason: 'robots' }],
    });
    expect(shut.hits).not.toContain('/');
  });
});

describe('a site’s map', () => {
  const urls = async (routes: (origin: () => string) => Record<string, Handler>, deps = fetcherDeps()) => {
    let origin = '';
    const corvana = await site(routes(() => origin));
    origin = corvana.origin;
    return {
      corvana,
      paths: (await sitemapUrls(deps, new URL(origin))).map((url) => url.replace(origin, '')),
    };
  };

  it('is where robots.txt says, or at /sitemap.xml', async () => {
    const named = await urls((origin) => ({
      '/robots.txt': (request, response) =>
        text(`User-agent: *\nAllow: /\n\nSitemap: ${origin()}/maps/pages.xml\n`)(request, response),
      '/maps/pages.xml': (request, response) =>
        xml(urlset(`${origin()}/a?x=1&amp;y=2`, 'https://elsewhere.example/b'))(request, response),
    }));
    // Addresses of other sites are left out.
    expect(named.paths).toEqual(['/a?x=1&y=2']);
    expect(named.corvana.hits).not.toContain('/sitemap.xml');
    expect(
      (await urls(() => ({ '/sitemap.xml': xml('<urlset><url><loc>/plain</loc></url></urlset>') }))).paths,
    ).toEqual(['/plain']);
  });

  it('follows an index one level down, the files that hold pages first', async () => {
    const map = await urls((origin) => ({
      '/sitemap.xml': (request, response) =>
        xml(
          `<sitemapindex>${['posts-1', 'posts-2', 'posts-3', 'page-1']
            .map((name) => `<sitemap><loc>${origin()}/${name}.xml</loc></sitemap>`)
            .join('')}</sitemapindex>`,
        )(request, response),
      '/page-1.xml': (request, response) => xml(urlset(`${origin()}/compare`))(request, response),
      '/posts-1.xml': (request, response) => xml(urlset(`${origin()}/blog/1`))(request, response),
      '/posts-2.xml': (request, response) => xml(urlset(`${origin()}/blog/2`))(request, response),
      '/posts-3.xml': (request, response) => xml(urlset(`${origin()}/blog/3`))(request, response),
    }));
    expect(map.paths).toEqual(['/compare', '/blog/1', '/blog/2']);
  });

  it('is read in time whatever the files hold, and no further than its first 20,000 addresses', async () => {
    // A slow machine needs a while for files of this size; time that grows with the square takes minutes.
    const patient = { ...fetcherDeps(), timeoutMs: 20_000 };
    const spaces = ' '.repeat(400_000);
    const odd = await urls(
      () => ({
        '/robots.txt': text(`User-agent: *\nAllow: /\n${'\r'.repeat(200_000)}${' '.repeat(200_000)}`),
        '/sitemap.xml': xml(
          `<urlset><url><loc>${spaces}</loc></url><url><loc>${spaces}<![CDATA[ /plain ]]></loc></url></urlset>`,
        ),
      }),
      patient,
    );
    expect(odd.paths).toEqual(['/plain']);
    const many = await urls(
      () => ({ '/sitemap.xml': xml(urlset(...Array.from({ length: 21_000 }, (_, page) => `/p/${page}`))) }),
      patient,
    );
    expect(many.paths).toHaveLength(20_000);
  }, 60_000);

  it('is empty when there is none, or when robots.txt keeps us out of it', async () => {
    expect((await urls(() => ({}))).paths).toEqual([]);
    const shut = await urls(() => ({
      '/robots.txt': text('User-agent: *\nDisallow: /sitemap.xml\n'),
      '/sitemap.xml': xml('<urlset><url><loc>/plain</loc></url></urlset>'),
    }));
    expect(shut.paths).toEqual([]);
    expect(shut.corvana.hits).toEqual(['/robots.txt']);
  });
});

describe('looking again because a person asked', () => {
  it('reads robots.txt anew, once', async () => {
    let shut = true;
    const corvana = await site({
      '/': HOME,
      '/robots.txt': (request, response) =>
        text(shut ? 'User-agent: *\nDisallow: /\n' : 'User-agent: *\nAllow: /\n')(request, response),
    });
    const deps = fetcherDeps();
    const home = async (fetcher: FetcherDeps) =>
      (await fetcherPageReader(fetcher, 0)(`${corvana.origin}/`, WORKSPACE, 'home')).status;
    expect(await home(deps)).toBe('not_checked');
    shut = false;
    // The day's copy still shuts us out; a fresh look reads the file again and keeps it for others.
    const later = { ...deps, now: () => new Date(NOW.getTime() + 60_000) };
    expect(await home(later)).toBe('not_checked');
    const fresh = readsRobotsAnew({ ...deps, now: () => new Date(NOW.getTime() + 120_000) });
    expect(await home(fresh)).toBe('ok');
    expect(await home(fresh)).toBe('ok');
    expect(corvana.hits.filter((path) => path === '/robots.txt')).toHaveLength(2);
    expect(await home({ ...deps, now: () => new Date(NOW.getTime() + 180_000) })).toBe('ok');
  });
});

describe('one page of a site at a time', () => {
  it('waits for the work before it on the same site, also when that failed', async () => {
    const inTurn = turns();
    const events: string[] = [];
    const work =
      (name: string, ms: number, fails = false) =>
      async () => {
        events.push(`${name} starts`);
        await new Promise((resolve) => setTimeout(resolve, ms));
        events.push(`${name} ends`);
        if (fails) throw new Error(name);
        return name;
      };
    const results = await Promise.allSettled([
      inTurn('reddit.com', work('a', 20, true)),
      inTurn('reddit.com', work('b', 1)),
      inTurn('quora.com', work('c', 1)),
    ]);
    expect(results.map((result) => result.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
    expect(events.indexOf('b starts')).toBeGreaterThan(events.indexOf('a ends'));
    expect(events.indexOf('c starts')).toBeLessThan(events.indexOf('a ends'));
  });
});
