import type { ClaimedSetupRequest } from '@cq/db/pipeline';
import { callOf, type LanguageModel, type LlmCall } from '@cq/extraction';
import {
  FACT_PAGE_PATHS,
  factsRequest,
  nameCheckRequest,
  readFacts,
  readFactsParams,
  readNameCheckParams,
  readNameChecks,
  type DnsOutcome,
  type FactPageRead,
  type FactsResult,
  type HomePageRead,
  type ModelRequest,
  type NameChecksResult,
  type ReadPage,
} from '@cq/onboarding';
import { reachableHost, type SetupPageReader } from './site-check';

/**
 * Guided setup's suggestions that need the LLM (step 07 section 4.2), which the web app cannot
 * reach: the Devanagari spellings of a project's brand names and which names are everyday words
 * (F8-04), and the facts sheet read from the client's site (F8-05). Each is one structured-output
 * call to the extraction model (D7) with fixed instructions, a schema and no tools; names and page
 * text are passed as data (F1-17, F5-14). Output off the schema is asked for once more (SP-19).
 * Without a model, or when it fails, the answer says so ("unavailable") and suggests nothing
 * (SP-35); the person fills the list in by hand.
 */

/** A request whose params cannot be used: it fails at once, without the job's retries. */
export class BadSetupRequest extends Error {}

export interface Suggested {
  readonly result: NameChecksResult | FactsResult;
  /** The LLM calls made, to meter (F8-21). */
  readonly calls: readonly LlmCall[];
}

export interface SuggestDeps {
  /** The extraction model (D7); null without its key. */
  readonly model: LanguageModel | null;
  readonly readPage: SetupPageReader;
  /** DNS, as the domain check looks sites up. */
  readonly resolve: (host: string) => Promise<DnsOutcome>;
  readonly now: () => Date;
  readonly log: Pick<Console, 'warn'>;
}

/** Facts pages may come from the page cache this long, so a facts sheet re-reads little. */
export const FACTS_PAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface Asked<T> {
  readonly value: T | null;
  readonly llm: 'ok' | 'invalid' | 'unavailable';
  readonly model: string | null;
  readonly calls: readonly LlmCall[];
}

async function ask<T>(
  deps: SuggestDeps,
  request: ModelRequest,
  read: (json: unknown) => T | null,
  what: string,
): Promise<Asked<T>> {
  if (!deps.model) return { value: null, llm: 'unavailable', model: null, calls: [] };
  const calls: LlmCall[] = [];
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const outcome = await deps.model.extract(request);
      calls.push(callOf(outcome));
      const value = outcome.status === 'ok' ? read(outcome.json) : null;
      if (value !== null) return { value, llm: 'ok', model: outcome.model, calls };
    }
    return { value: null, llm: 'invalid', model: calls.at(-1)?.model ?? null, calls };
  } catch (error) {
    deps.log.warn(`setup: the model failed on ${what} (${error instanceof Error ? error.message : 'error'})`);
    return { value: null, llm: 'unavailable', model: null, calls };
  }
}

/** The LLM's check of a project's brand names (F8-04). */
export async function checkNames(deps: SuggestDeps, request: ClaimedSetupRequest): Promise<Suggested> {
  const params = readNameCheckParams(request.params);
  if (!params) throw new BadSetupRequest('an aliases request needs names');
  const asked = await ask(
    deps,
    nameCheckRequest(params.names, params.category),
    (json) => readNameChecks(json, params.names),
    'brand names',
  );
  const result: NameChecksResult = {
    version: 1,
    kind: 'aliases',
    names: asked.value ?? [],
    llm: asked.llm,
    model: asked.model,
    checkedAt: deps.now().toISOString(),
  };
  return { result, calls: asked.calls };
}

const readable = (page: HomePageRead): boolean =>
  page.status === 'ok' && page.text !== null && page.text.trim() !== '';

const sameUrl = (a: string | null, b: string | null): boolean => {
  if (a === null || b === null) return false;
  const strip = (url: string) => url.replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
  return strip(a) === strip(b);
};

/**
 * The facts sheet from the client's site (F8-05): its home page (on its `www.` name when only that
 * has an address, as the domain check reads it), then its about and pricing pages at their usual
 * addresses on the site the home page ended on, each read by the page fetcher
 * (robots.txt, private-network guard, cache, usage events), then one LLM call over what was read.
 * Pages that could not be read are listed "not checked" with the fetcher's reason (SP-35).
 */
export async function suggestFacts(deps: SuggestDeps, request: ClaimedSetupRequest): Promise<Suggested> {
  const params = readFactsParams(request.params);
  if (!params) throw new BadSetupRequest('a facts request needs a site');
  const source = (name: string) => `setup:${request.id}:${name}`;

  const { host } = await reachableHost(deps.resolve, params.site);
  const homeUrl = `https://${host}/`;
  const home = await deps.readPage(homeUrl, request.workspaceId, source('home'));
  const pages: FactPageRead[] = [
    {
      page: 'home',
      url: home.finalUrl ?? homeUrl,
      status: readable(home) ? 'ok' : 'not_checked',
      reason: readable(home) ? null : (home.reason ?? home.status),
    },
  ];
  const read: ReadPage[] = [];
  if (readable(home)) {
    read.push({ page: 'home', url: home.finalUrl ?? homeUrl, title: home.title, text: home.text! });
    // The site as the home page's redirects left it: https://www.corvana.com, say.
    const origin = new URL(home.finalUrl ?? homeUrl).origin;
    const found = await Promise.all(
      (['about', 'pricing'] as const).map(
        async (page): Promise<FactPageRead & { readonly read?: ReadPage }> => {
          let reason = 'not_found';
          for (const path of FACT_PAGE_PATHS[page]) {
            const url = `${origin}${path}`;
            const got = await deps.readPage(url, request.workspaceId, source(`${page}:${path}`));
            // A site that answers every address with its home page has no such page.
            if (readable(got) && !sameUrl(got.finalUrl, home.finalUrl ?? homeUrl)) {
              const at = got.finalUrl ?? url;
              return {
                page,
                url: at,
                status: 'ok',
                reason: null,
                read: { page, url: at, title: got.title, text: got.text! },
              };
            }
            reason = readable(got) ? 'not_found' : (got.reason ?? got.status);
          }
          return { page, url: `${origin}${FACT_PAGE_PATHS[page][0]}`, status: 'not_checked', reason };
        },
      ),
    );
    for (const { read: page, ...tried } of found) {
      pages.push(tried);
      if (page) read.push(page);
    }
  }

  const base = { version: 1, kind: 'facts', site: params.site, pages } as const;
  if (read.length === 0) {
    const result: FactsResult = {
      ...base,
      facts: [],
      llm: 'no_pages',
      model: null,
      checkedAt: deps.now().toISOString(),
    };
    return { result, calls: [] };
  }
  const now = deps.now();
  const asked = await ask(
    deps,
    factsRequest(params.site, read),
    (json) => readFacts(json, read, now),
    `facts for ${params.site}`,
  );
  const result: FactsResult = {
    ...base,
    facts: asked.value ?? [],
    llm: asked.llm,
    model: asked.model,
    checkedAt: deps.now().toISOString(),
  };
  return { result, calls: asked.calls };
}
