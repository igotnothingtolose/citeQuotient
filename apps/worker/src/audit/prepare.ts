import {
  draftQuestions,
  draftRequest,
  readDraft,
  siteFacts,
  type DraftInput,
  type SiteFact,
  type SiteRead,
} from '@cq/audit';
import { AUDIT_MIN_QUESTIONS, cutText } from '@cq/core';
import {
  auditDetails,
  failAudit,
  meterAuditCalls,
  saveAuditDraft,
  type AuditDetails,
  type AuditDraft,
  type DueAudit,
} from '@cq/db/pipeline';
import type { LlmCall } from '@cq/extraction';
import { factsRequest, readFacts, type AliasSuggestion } from '@cq/onboarding';
import { askModel } from '../extract/ask';
import { metered } from '../extract/project';
import type { PipelineContext } from '../pipeline/context';
import type { AuditDeps } from './deps';
import { timeLimit, type TimeLimit } from './limits';
import { brandNames } from './names';
import { readSite, type SiteReading } from './site';

/**
 * Stages 2 and 4 of an audit (step 10 section 4.1): read the prospect's site, draft the questions
 * buyers ask, and note what the site says about the things answers get wrong. The facts are in place
 * before the first answer is read, because claims are judged against them (F1-09).
 *
 * Everything here degrades instead of failing (section 4.9): without pages the questions come from
 * the category, without a model from the templates, and what was not read says "not checked".
 */

/** The site gets this long; the stage must end before another worker takes it (2.5 minutes). */
export const SITE_LIMIT_MS = 45_000;
/** And the three model calls after it, all at once, this long. */
export const MODEL_LIMIT_MS = 60_000;
/** Text kept of each key page, to look for a wrong value that is still on the site (F1-09). */
export const KEY_PAGE_CHARS = 30_000;
/** The pages the questions are drafted from (F1-02). */
const DRAFT_FROM: ReadonlySet<string> = new Set(['home', 'about', 'pricing']);

/** Whole seconds since an audit was run; 0 for one whose questions are edited first. */
export const secondsSince = (startedAt: Date | null, now: Date): number =>
  startedAt === null ? 0 : Math.max(0, Math.round((now.getTime() - startedAt.getTime()) / 1000));

export async function prepareAudit(
  ctx: PipelineContext,
  deps: AuditDeps,
  due: Pick<DueAudit, 'id'>,
  attempt: number,
): Promise<void> {
  const audit = await auditDetails(ctx.db, due.id);
  if (audit?.state !== 'drafting') return;
  const site = await readSite(deps, audit, attempt, timeLimit(SITE_LIMIT_MS));
  const seconds = () => secondsSince(audit.startedAt, ctx.now());
  const limit = timeLimit(MODEL_LIMIT_MS);

  const [names, facts, drafted] = await Promise.all([
    namesOf(ctx, deps, audit, site, limit),
    factsOf(ctx, deps, audit, site, limit).then((read) => ({ ...read, at: seconds() })),
    draftOf(ctx, deps, audit, site, limit).then((asked) => ({ ...asked, at: seconds() })),
  ]);
  const [own = []] = names.names;
  const { questions, fromTemplates } = questionsOf(audit, own, drafted.questions);

  // Every call made is metered once, whether or not the stage ends well (F8-21, F1-18).
  await meterAuditCalls(
    ctx.db,
    audit,
    metered([...names.calls, ...facts.calls, ...drafted.calls], `audit:${audit.id}:prepare:${attempt}`),
    ctx.now(),
  );
  if (questions.length < AUDIT_MIN_QUESTIONS) {
    await failAudit(ctx.db, audit.id, 'site', ctx.now());
    return;
  }

  const read: SiteRead = {
    crawlers: site.crawlers,
    llmsTxt: site.llmsTxt,
    pages: site.pages.flatMap(({ read: page }) =>
      page ? [{ page: page.page, url: page.url, text: cutText(page.text, KEY_PAGE_CHARS) }] : [],
    ),
    facts: facts.facts,
    factsCheckedAt: facts.checkedAt,
    pricing: site.pricing,
  };
  const brands = [audit.brandName, ...audit.rivals];
  await saveAuditDraft(ctx.db, audit.id, {
    questions,
    site: read,
    facts: facts.facts.map(({ field, value, sourceUrl }) => ({
      field,
      value,
      // `facts.source_url` takes 2,000 characters.
      url: sourceUrl.length <= 2000 ? sourceUrl : null,
    })),
    names: brands.map((brand, index) => ({
      brand,
      aliases: (names.names[index] ?? []).map((name) => ({
        alias: name.alias,
        match_case: name.matchCase,
        context_words: name.contextWords,
      })),
    })),
    times: { drafted: drafted.at, site: facts.at, templates: fromTemplates },
  });
}

type Pages = Pick<SiteReading, 'pages'>;
const readPages = (site: Pages) => site.pages.flatMap((page) => page.read ?? []);

const failed = (ctx: PipelineContext, audit: AuditDetails, what: string) => (reason: string) =>
  ctx.log.warn(`audit ${audit.id}: the model failed on ${what} (${reason})`);

/** The names the prospect and the rivals typed at intake go by. */
function namesOf(ctx: PipelineContext, deps: AuditDeps, audit: AuditDetails, site: Pages, limit: TimeLimit) {
  const model = deps.models.current;
  const home = readPages(site).find((page) => page.page === 'home');
  return brandNames(
    [
      { name: audit.brandName, site: audit.domain, title: home?.title ?? null },
      ...audit.rivals.map((name) => ({ name })),
    ],
    audit.category,
    {
      call: model ? (request) => model.extract(request) : null,
      onFailure: failed(ctx, audit, 'brand names'),
      withinMs: limit.left(),
    },
  );
}

/** What the prospect's own pages state, for the wrong-fact check; `checkedAt` is null when nobody could read it. */
async function factsOf(
  ctx: PipelineContext,
  deps: AuditDeps,
  audit: AuditDetails,
  site: Pages,
  limit: TimeLimit,
): Promise<{ facts: SiteFact[]; checkedAt: string | null; calls: readonly LlmCall[] }> {
  const pages = readPages(site);
  if (pages.length === 0) return { facts: [], checkedAt: null, calls: [] };
  const model = deps.models.current;
  const now = ctx.now();
  const asked = await askModel({
    call: model ? (request) => model.extract(request) : null,
    request: factsRequest(audit.domain, pages),
    read: (json) => readFacts(json, pages, now),
    onFailure: failed(ctx, audit, 'the site’s facts'),
    withinMs: limit.left(),
  });
  return {
    facts: siteFacts(asked.value ?? [], pages),
    checkedAt: asked.value === null ? null : now.toISOString(),
    calls: asked.calls,
  };
}

const draftInput = (audit: AuditDetails): DraftInput => ({
  brand: audit.brandName,
  names: [],
  category: audit.category,
  market: audit.market,
  language: audit.language,
  rivals: audit.rivals,
  count: audit.questionCount,
});

/** The model's questions, unless the audit already has its own from the same audit earlier in the day. */
async function draftOf(
  ctx: PipelineContext,
  deps: AuditDeps,
  audit: AuditDetails,
  site: Pages,
  limit: TimeLimit,
): Promise<{ questions: NonNullable<ReturnType<typeof readDraft>>; calls: readonly LlmCall[] }> {
  if (audit.questions.length > 0) return { questions: [], calls: [] };
  const writer = deps.models.byProvider.anthropic;
  const asked = await askModel({
    call: writer ? (request) => writer.reason(request) : null,
    request: draftRequest(
      draftInput(audit),
      readPages(site)
        .filter((page) => DRAFT_FROM.has(page.page))
        .map((page) => ({ name: page.page, title: page.title, text: page.text })),
    ),
    read: readDraft,
    onFailure: failed(ctx, audit, 'the questions'),
    withinMs: limit.left(),
  });
  return { questions: asked.value ?? [], calls: asked.calls };
}

/**
 * The questions to ask. Whether one names the prospect is decided with every name the prospect goes
 * by, whatever its capitals: "corvana pricing" is branded too. An everyday word keeps its capitals,
 * or every question about closing a deal would name "Close".
 */
function questionsOf(
  audit: AuditDetails,
  own: readonly AliasSuggestion[],
  drafted: Parameters<typeof draftQuestions>[1],
): { questions: AuditDraft['questions']; fromTemplates: number } {
  if (audit.questions.length > 0)
    return {
      questions: audit.questions.map(({ text, intent, branded }) => ({ text, intent, branded })),
      fromTemplates: 0,
    };
  const names = own.map(({ alias, generic }) => ({ alias, matchCase: generic }));
  return draftQuestions({ ...draftInput(audit), names }, drafted);
}
