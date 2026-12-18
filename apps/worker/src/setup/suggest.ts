import type { ClaimedSetupRequest } from '@cq/db/pipeline';
import type { LanguageModel, LlmCall } from '@cq/extraction';
import {
  factsRequest,
  nameCheckRequest,
  readFacts,
  readFactsParams,
  readNameCheckParams,
  readNameChecks,
  type DnsOutcome,
  type FactsResult,
  type ModelRequest,
  type NameChecksResult,
} from '@cq/onboarding';
import { askModel, type Asked } from '../extract/ask';
import { readKeyPages } from './key-pages';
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

const ask = <T>(
  deps: SuggestDeps,
  request: ModelRequest,
  read: (json: unknown) => T | null,
  what: string,
): Promise<Asked<T>> => {
  const { model, log } = deps;
  return askModel({
    call: model ? (asked) => model.extract(asked) : null,
    request,
    read,
    onFailure: (reason) => log.warn(`setup: the model failed on ${what} (${reason})`),
  });
};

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
  const { host } = await reachableHost(deps.resolve, params.site);
  const found = await readKeyPages(
    (url, name) => deps.readPage(url, request.workspaceId, `setup:${request.id}:${name}`),
    `https://${host}/`,
    ['about', 'pricing'],
  );
  const pages = found.map(({ page, url, status, reason }) => ({ page, url, status, reason }));
  const read = found.flatMap((page) => page.read ?? []);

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
