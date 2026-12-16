import { botUserAgent } from '@cq/core';
import type { ClaimedSetupRequest } from '@cq/db/pipeline';
import type { LanguageModel } from '@cq/extraction';
import {
  FACTS_INSTRUCTIONS,
  NAME_CHECK_INSTRUCTIONS,
  readFactsResult,
  readNameChecksResult,
  type HomePageRead,
} from '@cq/onboarding';
import { SITE_FIXTURES } from '@cq/onboarding/testing';
import { describe, expect, it } from 'vitest';
import type { FetcherDeps } from '../src/fetcher/fetcher';
import { fetcherPageReader, type SetupPageReader } from '../src/setup/site-check';
import {
  BadSetupRequest,
  checkNames,
  FACTS_PAGE_MAX_AGE_MS,
  suggestFacts,
  type SuggestDeps,
} from '../src/setup/suggest';
import { MemoryPageStore } from './memory-page-store';
import { ScriptedModel } from './scripted-model';
import { html, redirect, site } from './test-site';

// Guided setup's suggestions that need the LLM (step 07 section 4.2; F8-04, F8-05): the names
// check and the facts sheet, with a scripted model and pages read from a table or a local site.

const NOW = new Date('2026-12-16T10:00:00Z');
const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const ID = '33333333-3333-4333-8333-333333333333';

const claimed = (kind: 'aliases' | 'facts', params: unknown): ClaimedSetupRequest => ({
  id: ID,
  workspaceId: WORKSPACE,
  kind,
  input: 'Corvana',
  params,
  attempts: 1,
});

const page = (url: string, title: string, text: string): HomePageRead => ({
  status: 'ok',
  reason: null,
  method: 'own',
  httpStatus: 200,
  finalUrl: url,
  title,
  text,
});
const missing = (url: string, reason = 'not_found'): HomePageRead => ({
  status: 'not_checked',
  reason,
  method: 'own',
  httpStatus: reason === 'not_found' ? 404 : null,
  finalUrl: url,
  title: null,
  text: null,
});

/** Pages from a table: an address not in it is not found. The reads are listed with their sources. */
function tableReader(pages: Readonly<Record<string, HomePageRead>>) {
  const reads: { url: string; workspaceId: string; source: string }[] = [];
  const read: SetupPageReader = (url, workspaceId, source) => {
    reads.push({ url, workspaceId, source });
    return Promise.resolve(pages[url] ?? missing(url));
  };
  return { read, reads };
}

function depsWith(
  model: LanguageModel | null,
  readPage: SetupPageReader = tableReader({}).read,
  resolve: SuggestDeps['resolve'] = () => Promise.resolve('resolves'),
) {
  const warnings: string[] = [];
  const deps: SuggestDeps = {
    model,
    readPage,
    resolve,
    now: () => NOW,
    log: { warn: (line: string) => warnings.push(line) },
  };
  return { deps, warnings };
}

describe('the names check (F8-04)', () => {
  const params = { names: ['Plum', 'Plum Goodness'], category: 'skincare' };
  const answer = {
    names: [
      { name: 'Plum', devanagari: ['प्लम'], generic: true },
      { name: 'Plum Goodness', devanagari: ['प्लम गुडनेस'], generic: false },
    ],
  };

  it('asks the model once, with the names as data, and stores its answer and label', async () => {
    const model = new ScriptedModel([{ json: answer }]);
    const { result, calls } = await checkNames(depsWith(model).deps, claimed('aliases', params));
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]).toMatchObject({ instructions: NAME_CHECK_INSTRUCTIONS });
    expect(JSON.parse(model.requests[0]!.input)).toEqual(params);
    expect(result).toEqual({
      version: 1,
      kind: 'aliases',
      names: answer.names,
      llm: 'ok',
      model: 'claude-haiku-5-5',
      checkedAt: NOW.toISOString(),
    });
    expect(readNameChecksResult(result)).toEqual(result);
    expect(calls.map((call) => call.costMicros)).toEqual([1_900]);
  });

  it('asks once more after output off the schema, then says it is invalid', async () => {
    const again = new ScriptedModel(['invalid', { json: answer }]);
    const first = await checkNames(depsWith(again).deps, claimed('aliases', params));
    expect([first.result.llm, first.calls.length]).toEqual(['ok', 2]);

    const twice = new ScriptedModel([{ json: { brands: [] } }, 'invalid']);
    const second = await checkNames(depsWith(twice).deps, claimed('aliases', params));
    expect(second.result).toMatchObject({ llm: 'invalid', names: [], model: 'claude-haiku-5-5' });
    expect(second.calls).toHaveLength(2);
  });

  it('says the check is unavailable without a model, or when the model fails (SP-35)', async () => {
    const none = await checkNames(depsWith(null).deps, claimed('aliases', params));
    expect(none).toMatchObject({ result: { llm: 'unavailable', names: [], model: null }, calls: [] });

    const { deps, warnings } = depsWith(new ScriptedModel([new Error('503 overloaded')]));
    const failed = await checkNames(deps, claimed('aliases', params));
    expect(failed.result).toMatchObject({ llm: 'unavailable', names: [] });
    expect(warnings).toEqual(['setup: the model failed on brand names (503 overloaded)']);
  });

  it('refuses a request without names, without asking the model', async () => {
    const model = new ScriptedModel([]);
    for (const bad of [
      null,
      {},
      { names: [] },
      { names: 'Plum' },
      { names: [3] },
      { names: ['Plum'], category: 7 },
    ]) {
      await expect(checkNames(depsWith(model).deps, claimed('aliases', bad))).rejects.toBeInstanceOf(
        BadSetupRequest,
      );
    }
    expect(model.requests).toEqual([]);
  });
});

describe('the facts sheet (F8-05)', () => {
  const HOME = 'https://corvana.com/';
  const facts = {
    facts: [
      { field: 'price', value: '₹999 a month', page: 'pricing', sure: true },
      { field: 'founding_year', value: '2019', page: 'about', sure: true },
      { field: 'location', value: 'Bengaluru', page: 'about', sure: false },
    ],
  };

  it('reads the home, about and pricing pages, and keeps each fact’s source', async () => {
    const { read, reads } = tableReader({
      [HOME]: page(HOME, 'Corvana CRM', 'Sales software for growing teams.'),
      'https://corvana.com/about-us': page(
        'https://corvana.com/about-us',
        'About',
        'Founded in 2019 in Bengaluru.',
      ),
      'https://corvana.com/pricing': page('https://corvana.com/pricing', 'Pricing', 'Starter ₹999 a month.'),
    });
    const model = new ScriptedModel([{ json: facts }]);
    const { result, calls } = await suggestFacts(
      depsWith(model, read).deps,
      claimed('facts', { site: 'corvana.com' }),
    );

    expect(reads.map((r) => [r.url, r.source])).toEqual([
      [HOME, `setup:${ID}:home`],
      ['https://corvana.com/about', `setup:${ID}:about:/about`],
      ['https://corvana.com/pricing', `setup:${ID}:pricing:/pricing`],
      ['https://corvana.com/about-us', `setup:${ID}:about:/about-us`],
    ]);
    expect(reads.every((r) => r.workspaceId === WORKSPACE)).toBe(true);
    expect(model.requests[0]).toMatchObject({ instructions: FACTS_INSTRUCTIONS });
    expect(model.requests[0]!.input).toContain('<page name="about" url="https://corvana.com/about-us">');
    expect(result).toEqual({
      version: 1,
      kind: 'facts',
      site: 'corvana.com',
      pages: [
        { page: 'home', url: HOME, status: 'ok', reason: null },
        { page: 'about', url: 'https://corvana.com/about-us', status: 'ok', reason: null },
        { page: 'pricing', url: 'https://corvana.com/pricing', status: 'ok', reason: null },
      ],
      facts: [
        { field: 'price', value: '₹999 a month', sourceUrl: 'https://corvana.com/pricing', sure: true },
        { field: 'founding_year', value: '2019', sourceUrl: 'https://corvana.com/about-us', sure: true },
        { field: 'location', value: 'Bengaluru', sourceUrl: 'https://corvana.com/about-us', sure: false },
      ],
      llm: 'ok',
      model: 'claude-haiku-5-5',
      checkedAt: NOW.toISOString(),
    });
    expect(readFactsResult(result)).toEqual(result);
    expect(calls).toHaveLength(1);
  });

  it('lists the pages it could not find, and a site that answers every address with its home page', async () => {
    const home = page(HOME, 'Corvana CRM', 'Sales software.');
    const { read } = tableReader({
      [HOME]: home,
      // Every address ends on the home page.
      'https://corvana.com/pricing': { ...home },
      'https://corvana.com/plans': missing('https://corvana.com/plans', 'robots'),
    });
    const model = new ScriptedModel([{ json: { facts: [] } }]);
    const { result } = await suggestFacts(
      depsWith(model, read).deps,
      claimed('facts', { site: 'corvana.com' }),
    );
    expect(result).toMatchObject({
      pages: [
        { page: 'home', status: 'ok' },
        { page: 'about', url: 'https://corvana.com/about', status: 'not_checked', reason: 'not_found' },
        { page: 'pricing', url: 'https://corvana.com/pricing', status: 'not_checked', reason: 'not_found' },
      ],
      facts: [],
      llm: 'ok',
    });
  });

  it('reads the other pages on the site the home page ended on', async () => {
    const { read, reads } = tableReader({
      [HOME]: page('https://www.corvana.com/in/', 'Corvana CRM India', 'Sales software.'),
    });
    await suggestFacts(
      depsWith(new ScriptedModel([{ json: { facts: [] } }]), read).deps,
      claimed('facts', { site: 'corvana.com' }),
    );
    expect(reads.slice(1).every((r) => r.url.startsWith('https://www.corvana.com/'))).toBe(true);
  });

  it('reads the www name when only it has an address, as the domain check does', async () => {
    const WWW = 'https://www.oldbrand.in/';
    const { read, reads } = tableReader({ [WWW]: page(WWW, 'Old Brand', 'Furniture made in Jaipur.') });
    const resolve = (host: string) =>
      Promise.resolve(host === 'www.oldbrand.in' ? ('resolves' as const) : ('unresolvable' as const));
    const { result } = await suggestFacts(
      depsWith(new ScriptedModel([{ json: { facts: [] } }]), read, resolve).deps,
      claimed('facts', { site: 'oldbrand.in' }),
    );
    expect(reads[0]?.url).toBe(WWW);
    expect(readFactsResult(result)?.pages[0]).toMatchObject({ page: 'home', status: 'ok', url: WWW });
  });

  it('asks nothing when the home page cannot be read, and says why (SP-35)', async () => {
    const { read, reads } = tableReader({ [HOME]: missing(HOME, 'robots') });
    const model = new ScriptedModel([]);
    const { result, calls } = await suggestFacts(
      depsWith(model, read).deps,
      claimed('facts', { site: 'corvana.com' }),
    );
    expect(reads).toHaveLength(1);
    expect(model.requests).toEqual([]);
    expect(calls).toEqual([]);
    expect(result).toMatchObject({
      pages: [{ page: 'home', status: 'not_checked', reason: 'robots' }],
      facts: [],
      llm: 'no_pages',
      model: null,
    });
  });

  it('lists the pages read without a model, and suggests no facts', async () => {
    const { read } = tableReader({ [HOME]: page(HOME, 'Corvana CRM', 'Sales software.') });
    const { result } = await suggestFacts(
      depsWith(null, read).deps,
      claimed('facts', { site: 'corvana.com' }),
    );
    expect(result).toMatchObject({
      pages: [{ page: 'home', status: 'ok' }, {}, {}],
      facts: [],
      llm: 'unavailable',
    });
  });

  it('refuses a request without a site it can read', async () => {
    for (const bad of [null, {}, { site: 'instagram.com/corvana' }, { site: 'not a site' }, { site: 42 }]) {
      await expect(suggestFacts(depsWith(null).deps, claimed('facts', bad))).rejects.toBeInstanceOf(
        BadSetupRequest,
      );
    }
  });
});

describe('the facts pages through the real page fetcher', () => {
  const fetcherFor = (store: MemoryPageStore): FetcherDeps => ({
    store,
    userAgent: botUserAgent('https://app.example.com'),
    contentParsing: null,
    contentParsingPaused: () => Promise.resolve(false),
    now: () => NOW,
    log: { warn: () => undefined },
    // The test site listens on the loopback address, which the worker itself never reaches.
    allowAddress: () => true,
    timeoutMs: 2000,
  });

  it('obeys robots.txt, follows redirects and records a usage event per page read (F8-21)', async () => {
    const local = await site({
      '/robots.txt': (_request, response) => {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('User-agent: *\nDisallow: /pricing\n');
      },
      '/': html(SITE_FIXTURES['corvana.com'].body),
      '/about': redirect('/company/about'),
      '/company/about': html(
        '<html><head><title>About Corvana</title></head><body><p>Founded in 2019.</p></body></html>',
      ),
      '/plans': html(
        '<html><head><title>Plans</title></head><body><p>Starter ₹999 a month.</p></body></html>',
      ),
    });
    const store = new MemoryPageStore();
    const reader = fetcherPageReader(fetcherFor(store), FACTS_PAGE_MAX_AGE_MS);
    // The request names corvana.com; its pages are served by the local site.
    const readPage: SetupPageReader = (url, workspaceId, source) =>
      reader(url.replace('https://corvana.com', local.origin), workspaceId, source);
    const model = new ScriptedModel([
      { json: { facts: [{ field: 'plan', value: 'Starter', page: 'pricing', sure: true }] } },
    ]);
    const { result } = await suggestFacts(
      depsWith(model, readPage).deps,
      claimed('facts', { site: 'corvana.com' }),
    );

    expect(result.kind === 'facts' && result.pages).toEqual([
      { page: 'home', url: `${local.origin}/`, status: 'ok', reason: null },
      { page: 'about', url: `${local.origin}/company/about`, status: 'ok', reason: null },
      { page: 'pricing', url: `${local.origin}/plans`, status: 'ok', reason: null },
    ]);
    expect(local.hits).not.toContain('/pricing');
    expect(result.kind === 'facts' && result.facts).toEqual([
      { field: 'plan', value: 'Starter', sourceUrl: `${local.origin}/plans`, sure: true },
    ]);
    expect(store.usage.map((usage) => usage.source).sort()).toEqual(
      [
        `setup:${ID}:home`,
        `setup:${ID}:about:/about`,
        `setup:${ID}:pricing:/pricing`,
        `setup:${ID}:pricing:/plans`,
      ].sort(),
    );
    expect(store.usage.every((usage) => usage.workspaceId === WORKSPACE && usage.projectId === null)).toBe(
      true,
    );
  });
});
