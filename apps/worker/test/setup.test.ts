import { botUserAgent } from '@cq/core';
import {
  pageCheck,
  parseSiteInput,
  type DnsOutcome,
  type HomePageRead,
  type SiteCheck,
} from '@cq/onboarding';
import { DNS_FIXTURES, INPUT_FIXTURES, SITE_FIXTURES, type SiteFixtureHost } from '@cq/onboarding/testing';
import { describe, expect, it } from 'vitest';
import type { FetcherDeps } from '../src/fetcher/fetcher';
import {
  checkSite,
  dnsResolver,
  fetcherHomePage,
  SETUP_PAGE_MAX_AGE_MS,
  type SiteCheckDeps,
  type SiteRequest,
} from '../src/setup/site-check';
import { MemoryPageStore } from './memory-page-store';
import { html, redirect, site } from './test-site';

// Guided setup's domain and rival checks in the worker (step 07 section 4.2; F8-02, F8-03): the
// flow with DNS and the home page answered from the recorded fixtures, the resolver, and the
// fixtures' bodies served from a local site through the real page fetcher.

const NOW = new Date('2026-12-16T10:00:00Z');
const WORKSPACE = '11111111-1111-4111-8111-111111111111';

const request = (input: string, kind: SiteRequest['kind'] = 'domain'): SiteRequest => ({
  id: '22222222-2222-4222-8222-222222222222',
  workspaceId: WORKSPACE,
  kind,
  input,
});

/** DNS from the fixtures' table, through the same rule as the worker's resolver. */
const fixtureResolver = dnsResolver({
  lookup: (host) => {
    const addresses = DNS_FIXTURES[host];
    return addresses
      ? Promise.resolve(addresses.map((address) => ({ address })))
      : Promise.reject(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }));
  },
});

/** The flow, with each home page read from the fixtures; the URLs asked for are listed. */
function recorded(pages: Readonly<Record<string, HomePageRead>> = {}) {
  const asked: string[] = [];
  const resolved: string[] = [];
  const deps: SiteCheckDeps = {
    resolve: (host) => {
      resolved.push(host);
      return fixtureResolver(host);
    },
    readHomePage: (url) => {
      asked.push(url);
      const host = new URL(url).hostname;
      const read = pages[host] ?? SITE_FIXTURES[host as SiteFixtureHost]?.read;
      if (!read) throw new Error(`no recorded page for ${url}`);
      return Promise.resolve(read);
    },
    now: () => NOW,
  };
  return { deps, asked, resolved };
}

describe('checkSite (F8-02, F8-03)', () => {
  it('looks the host up, reads its home page over HTTPS and records the final domain', async () => {
    const { deps, asked, resolved } = recorded();
    const check = await checkSite(deps, request('https://www.Corvana.in/'));
    expect(resolved).toEqual(['corvana.in']);
    expect(asked).toEqual(['https://corvana.in/']);
    expect(check).toMatchObject({
      kind: 'domain',
      input: 'https://www.Corvana.in/',
      host: 'corvana.in',
      checkedHost: 'corvana.in',
      status: 'live',
      verdict: 'ok',
      finalHost: 'corvana.com',
      checkedAt: NOW.toISOString(),
    });
  });

  it('gives every recorded page its verdict', async () => {
    const expected: Record<SiteFixtureHost, [SiteCheck['status'], SiteCheck['verdict']]> = {
      'corvana.com': ['live', 'ok'],
      'corvana.in': ['live', 'ok'],
      'halvora.com': ['parked', 'blocked'],
      'brindle.co.in': ['parked', 'blocked'],
      'quillmark.in': ['parked', 'blocked'],
      'halvora.in': ['placeholder', 'blocked'],
      'brindle.com': ['placeholder', 'blocked'],
      'brindle.in': ['placeholder', 'blocked'],
      'kesaroils.in': ['no_title', 'blocked'],
      'shieldcart.in': ['bot_protected', 'warn'],
      'halvoraskin.com': ['live', 'warn'],
    };
    const { deps } = recorded();
    for (const [host, [status, verdict]] of Object.entries(expected)) {
      expect(await checkSite(deps, request(host)), host).toMatchObject({ status, verdict });
    }
  });

  it('tries the www name when only it has an address', async () => {
    const { deps, asked, resolved } = recorded({ 'www.oldbrand.in': SITE_FIXTURES['corvana.com'].read });
    const check = await checkSite(deps, request('oldbrand.in'));
    expect(resolved).toEqual(['oldbrand.in', 'www.oldbrand.in']);
    expect(asked).toEqual(['https://www.oldbrand.in/']);
    expect(check).toMatchObject({ host: 'oldbrand.in', checkedHost: 'www.oldbrand.in', status: 'live' });
  });

  it('keeps a rival typed with a path as its host and product page, and checks the host', async () => {
    const { deps, asked } = recorded({
      'rivalco.com': { ...SITE_FIXTURES['corvana.com'].read, finalUrl: 'https://rivalco.com/' },
    });
    const check = await checkSite(deps, request(INPUT_FIXTURES.rivalWithPath, 'rival'));
    expect(asked).toEqual(['https://rivalco.com/']);
    expect(check).toMatchObject({
      kind: 'rival',
      host: 'rivalco.com',
      path: '/crm',
      status: 'live',
      verdict: 'ok',
    });
  });

  it('refuses social profiles and what is not a domain without a lookup', async () => {
    const { deps, asked, resolved } = recorded();
    for (const input of [INPUT_FIXTURES.instagram, INPUT_FIXTURES.youtube, 'asha@corvana.com', 'corvana']) {
      expect((await checkSite(deps, request(input, 'rival'))).verdict, input).toBe('blocked');
    }
    expect(await checkSite(deps, request(INPUT_FIXTURES.instagram, 'rival'))).toMatchObject({
      status: 'social',
      network: 'instagram',
    });
    expect(resolved).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('flags a domain that does not resolve as a likely typo, without fetching anything', async () => {
    const { deps, asked } = recorded();
    const check = await checkSite(deps, request(INPUT_FIXTURES.typo, 'rival'));
    expect(check).toMatchObject({ status: 'unresolvable', verdict: 'blocked', suggestion: 'rivalco.com' });
    expect(asked).toEqual([]);
  });

  it('never reads a host that points inside a private network', async () => {
    const { deps, asked } = recorded();
    expect(await checkSite(deps, request('intranet.corvana.com'))).toMatchObject({
      dns: 'private',
      status: 'invalid',
      verdict: 'blocked',
    });
    expect(asked).toEqual([]);
  });
});

describe('dnsResolver', () => {
  const lookup =
    (answer: readonly string[] | Error, delayMs = 0) =>
    (): Promise<readonly { address: string }[]> =>
      new Promise((resolve, reject) =>
        setTimeout(
          () => (answer instanceof Error ? reject(answer) : resolve(answer.map((address) => ({ address })))),
          delayMs,
        ),
      );
  const failure = (code: string): Error => Object.assign(new Error(code), { code });

  it('resolves only when every address is public', async () => {
    const outcome = (answer: readonly string[] | Error): Promise<DnsOutcome> =>
      dnsResolver({ lookup: lookup(answer) })('corvana.com');
    expect(await outcome(['93.184.215.14'])).toBe('resolves');
    expect(await outcome(['2606:4700::6810:84e5'])).toBe('resolves');
    expect(await outcome(['93.184.215.14', '10.0.0.5'])).toBe('private');
    expect(await outcome(['127.0.0.1'])).toBe('private');
    expect(await outcome([])).toBe('unresolvable');
  });

  it('tells a missing name from a lookup that failed', async () => {
    const outcome = (code: string): Promise<DnsOutcome> =>
      dnsResolver({ lookup: lookup(failure(code)) })('corvana.com');
    expect(await outcome('ENOTFOUND')).toBe('unresolvable');
    expect(await outcome('ENODATA')).toBe('unresolvable');
    expect(await outcome('ESERVFAIL')).toBe('error');
    expect(await outcome('ECONNREFUSED')).toBe('error');
  });

  it('gives up after its timeout', async () => {
    const slow = dnsResolver({ lookup: lookup(['93.184.215.14'], 200), timeoutMs: 20 });
    expect(await slow('corvana.com')).toBe('error');
  });
});

describe('the home page through the real page fetcher', () => {
  const fetcherFor = (store: MemoryPageStore, clock: () => Date = () => NOW): FetcherDeps => ({
    store,
    userAgent: botUserAgent('https://app.example.com'),
    contentParsing: null,
    contentParsingPaused: () => Promise.resolve(false),
    now: clock,
    log: { warn: () => undefined },
    // The test site listens on the loopback address, which the worker itself never reaches.
    allowAddress: () => true,
    timeoutMs: 2000,
  });

  it('reaches the same verdict as the recorded pages, page by page', async () => {
    // Redirects stay on the test site, so only the hosts that answer without one are served here.
    const hosts = (Object.keys(SITE_FIXTURES) as SiteFixtureHost[]).filter(
      (host) => SITE_FIXTURES[host].redirects.length === 0,
    );
    const routes = Object.fromEntries(
      hosts.map((host) => {
        const fixture = SITE_FIXTURES[host];
        return [`/${host}/`, html(fixture.body, fixture.status, fixture.headers)];
      }),
    );
    const local = await site(routes);
    const store = new MemoryPageStore();
    const read = fetcherHomePage(fetcherFor(store));
    for (const host of hosts) {
      const input = parseSiteInput(host);
      if (!input.ok) throw new Error(`${host} is not a domain`);
      const page = await read(`${local.origin}/${host}/`, request(host));
      const served = pageCheck({ kind: 'domain', input: host, now: NOW }, input, host, page);
      const fixture = pageCheck(
        { kind: 'domain', input: host, now: NOW },
        input,
        host,
        SITE_FIXTURES[host].read,
      );
      expect([served.status, served.verdict, served.title], host).toEqual([
        fixture.status,
        fixture.verdict,
        fixture.title,
      ]);
    }
    // Each read was recorded for the workspace once, under its request (F8-21).
    expect(store.usage).toEqual([
      {
        workspaceId: WORKSPACE,
        projectId: null,
        costMicros: 0,
        source: 'setup:22222222-2222-4222-8222-222222222222',
      },
    ]);
  });

  it('follows redirects and gives the final address', async () => {
    const local = await site({
      '/': redirect('/in/'),
      '/in/': html(SITE_FIXTURES['corvana.in'].body),
    });
    const page = await fetcherHomePage(fetcherFor(new MemoryPageStore()))(
      `${local.origin}/`,
      request('corvana.in'),
    );
    expect(page).toMatchObject({ status: 'ok', httpStatus: 200, finalUrl: `${local.origin}/in/` });
    expect(page.title).toBe('Corvana CRM India | Sales software for growing teams');
  });

  it('reads the page again after a minute, so a check sees the site as it is now', async () => {
    let now = NOW;
    let body = SITE_FIXTURES['halvora.com'].body;
    const local = await site({ '/': (req, res) => html(body)(req, res) });
    const read = fetcherHomePage(fetcherFor(new MemoryPageStore(), () => now));
    expect((await read(`${local.origin}/`, request('halvora.com'))).title).toBe('halvora.com');

    body = SITE_FIXTURES['corvana.com'].body;
    now = new Date(NOW.getTime() + SETUP_PAGE_MAX_AGE_MS / 2);
    expect((await read(`${local.origin}/`, request('halvora.com'))).title).toBe('halvora.com');
    now = new Date(NOW.getTime() + SETUP_PAGE_MAX_AGE_MS + 1);
    expect((await read(`${local.origin}/`, request('halvora.com'))).title).toBe(
      SITE_FIXTURES['corvana.com'].read.title,
    );
    expect(local.hits.filter((hit) => hit === '/')).toHaveLength(2);
  });

  it('says why a page could not be read', async () => {
    const local = await site({ '/': html('Not here', 404) });
    const page = await fetcherHomePage(fetcherFor(new MemoryPageStore()))(
      `${local.origin}/`,
      request('corvana.com'),
    );
    expect(page).toMatchObject({ status: 'not_checked', reason: 'not_found', httpStatus: 404, text: null });
  });

  it('refuses an address the fetcher may not reach, as not checked', async () => {
    const fetcher = { ...fetcherFor(new MemoryPageStore()), allowAddress: undefined };
    const page = await fetcherHomePage(fetcher)('https://127.0.0.1/', request('corvana.com'));
    expect(page).toMatchObject({ status: 'not_checked', httpStatus: null, title: null });
  });
});
