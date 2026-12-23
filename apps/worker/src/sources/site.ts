import { claimKey, lostPrompts, rivalSummary, type StoredCell } from '@cq/core';
import {
  failSourceRequest,
  latestPromptCells,
  projectSourceWindows,
  siteOfProject,
  storeSiteCheck,
  type ClaimedSourceRequest,
  type Db,
  type MeteredCall,
} from '@cq/db/pipeline';
import {
  factCheckRequest,
  fixesToAdd,
  openAfter,
  ownTitle,
  readFactConflicts,
  readSiteFindings,
  reasonWords,
  sellsSoftware,
  siteFindings,
  siteFixes,
  type FactConflict,
  type FactsPage,
  type OwnPage,
} from '@cq/source-gaps';
import { eachOf } from '../audit/limits';
import { pageKey } from '../audit/pages';
import { askModel } from '../extract/ask';
import { metered } from '../extract/project';
import { fetcherPageReader, reachableHost } from '../setup/site-check';
import type { SourceDeps } from './deps';
import { readOwnSite } from './own-site';
import { readsRobotsAnew, sinceAsked } from './page';
import type { SourceProject } from './project';

/**
 * The check of the client's own site (step 12 section 4.4; F5-07 to F5-09, F5-15), monthly or because
 * a person asked: its pages are read, compared with the facts sheet by a small model, and what is
 * missing, wrong, shut or old becomes a fix with the questions it should move.
 */

/** Pages the monthly check may take from our copies: read yesterday, they are as good as today's. */
const COPY_AGE_MS = 24 * 3_600_000;
const ANSWER_WITHIN_MS = 90_000;
const QUESTIONS_AT_ONCE = 4;

export async function checkOwnSite(
  deps: SourceDeps,
  request: ClaimedSourceRequest,
  project: SourceProject,
  calls: MeteredCall[],
): Promise<void> {
  const { db } = deps;
  const known = await siteOfProject(db, request.projectId, deps.now());
  if (!known) {
    await failSourceRequest(db, request.id, 'This project has no domain to check yet.', calls, deps.now());
    return;
  }
  const { client, brands, facts } = project;
  const fetcher = request.fresh ? readsRobotsAnew(deps.fetcher) : deps.fetcher;
  const readPage = fetcherPageReader(fetcher, request.fresh ? sinceAsked(request, deps.now()) : COPY_AGE_MS);
  const { host } = await reachableHost(deps.resolve, known.domain);
  const site = await readOwnSite(
    fetcher,
    (url, name) => readPage(url, request.workspaceId, `source:${request.id}:${name}`, request.projectId),
    {
      homeUrl: (deps.homeOf ?? ((name: string) => `https://${name}/`))(host),
      cited: known.cited.map((page) => page.url),
      rivals: brands.rivals.map((brand) => brand.name),
    },
  );
  if (site.down !== null) {
    await failSourceRequest(
      db,
      request.id,
      `${known.domain} could not be read. ${reasonWords(site.down, client.short)}`,
      calls,
      deps.now(),
    );
    return;
  }

  const read = site.pages.filter((page) => page.state === 'read');
  const compared = await compareFacts(deps, request, project, read, calls);
  const plain = known.questions.filter((question) => !question.branded);
  const findings = siteFindings({
    domain: known.domain,
    software: sellsSoftware(plain.map((question) => question.text)),
    pages: site.pages,
    facts: { known: facts.length > 0, ...compared },
    crawlers: site.crawlers,
    llmsTxt: site.llmsTxt,
    now: deps.now(),
  });

  const cells = await cellsNow(db, request.projectId, deps.now());
  const citedFor = new Map(known.cited.map((page) => [pageKey(page.url), page.prompts] as const));
  const titles = new Map(
    [...known.cited, ...read].flatMap(({ url, title }) =>
      title === null ? [] : [[pageKey(url), ownTitle(title, known.domain)] as const],
    ),
  );
  const proposed = siteFixes({
    brand: client.short,
    findings,
    topRival: rivalsByWins(cells, project)[0]?.name ?? null,
    questions: known.questions,
    lost: lostPrompts(cells, client.id),
    citedFor: (url) => citedFor.get(pageKey(url)) ?? [],
    repeated: ({ field, says }) =>
      known.claims
        .filter((claim) => claim.field === field && claimKey(field, claim.value) === claimKey(field, says))
        .flatMap((claim) => claim.prompts),
    titleOf: (url) => titles.get(pageKey(url)) ?? null,
  });
  const openBefore = readSiteFindings(known.lastFindings)?.open ?? null;
  await storeSiteCheck(
    db,
    request,
    {
      pages: read.length,
      findings: { ...findings, open: openAfter(proposed, findings, openBefore) },
      fixes: fixesToAdd(proposed, known.fixes, openBefore),
    },
    calls,
    deps.now(),
  );
}

/** Each page against the facts sheet, one question a page; a page no model could compare does not count. */
async function compareFacts(
  { models, log }: SourceDeps,
  request: ClaimedSourceRequest,
  { facts }: SourceProject,
  pages: readonly OwnPage[],
  calls: MeteredCall[],
): Promise<{ readonly compared: number; readonly conflicts: readonly FactConflict[] }> {
  const model = models.current;
  if (!model || facts.length === 0) return { compared: 0, conflicts: [] };
  const answers = await eachOf(
    [...pages.entries()],
    QUESTIONS_AT_ONCE,
    async ([index, { url, title, text }]) => {
      const page: FactsPage = { url, title, text: text ?? '' };
      const asked = await askModel({
        call: (ask) => model.extract(ask),
        request: factCheckRequest(facts, page),
        read: (json) => readFactConflicts(json, facts, page),
        onFailure: (reason) => log.warn(`sources: the model failed on a page's facts (${reason})`),
        withinMs: ANSWER_WITHIN_MS,
      });
      calls.push(...metered(asked.calls, `source:${request.id}:${request.attempts}:facts:${index}`));
      return asked.value;
    },
  );
  const settled = answers.filter((answer) => answer !== null);
  return { compared: settled.length, conflicts: settled.flat() };
}

/** Who wins which question now, by each question's latest check in the 30 days it is counted over (F5-06). */
export async function cellsNow(db: Db, projectId: string, now: Date): Promise<StoredCell[]> {
  const { current } = await projectSourceWindows(db, projectId, now);
  return latestPromptCells(db, projectId, new Date(`${current.from}T00:00:00Z`));
}

/** The project's rivals, the one that wins most of its questions first. */
export function rivalsByWins(
  cells: readonly StoredCell[],
  { client, brands }: SourceProject,
): { readonly id: string; readonly name: string }[] {
  const wins = new Map(brands.rivals.map(({ id }) => [id, rivalSummary(cells, id, client.id).wins] as const));
  return brands.rivals
    .map(({ id, name }) => ({ id, name }))
    .sort((a, b) => (wins.get(b.id) ?? 0) - (wins.get(a.id) ?? 0) || a.name.localeCompare(b.name));
}
