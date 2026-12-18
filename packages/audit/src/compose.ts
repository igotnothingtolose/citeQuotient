import {
  brandMentions,
  citedPages,
  isValid,
  metricAnswerOf,
  repeatedWrongFacts,
  type CitedPage,
  type Language,
  type Market,
  type MetricAnswer,
} from '@cq/core';
import type { TrackedBrand } from '@cq/extraction';
import type { CrawlerAccess, LlmsTxtState } from './crawlers';
import { auditFindings, type AuditRun, type Findings } from './findings';
import {
  fixCandidates,
  rankFixes,
  wordedFixes,
  type FixCandidate,
  type FixQuestion,
  type FixWording,
  type SiteFindings,
} from './fixes';
import { pageChecker, rivalPagesOf, type CheckedPages, type PageText } from './pages';
import { buildReport, type AuditReport } from './report';
import { wrongFacts, type KeyPageText, type SiteFact, type WrongFact } from './site-facts';

/**
 * An audit put together (step 10 section 4.1, stages 8 to 11): the stored answers, the cited pages
 * and the site check go in, the findings and the ranked fixes come out; one model call then words
 * the fixes, and the report is frozen. The worker and the acceptance fixture take the same path.
 */

/** What the site check found out about the prospect's own site (stage 4). */
export interface SiteRead {
  readonly crawlers: readonly CrawlerAccess[];
  readonly llmsTxt: LlmsTxtState;
  readonly pages: readonly KeyPageText[];
  readonly facts: readonly SiteFact[];
  /** Null when the pages could not be read, or no model could read the facts. */
  readonly factsCheckedAt: string | null;
  readonly pricing: SiteFindings['pricing'];
}

export interface AuditRivalBrand extends TrackedBrand {
  /** Taken from the answers because none were given (F1-17). */
  readonly found: boolean;
}

export interface AuditData {
  readonly brand: string;
  readonly short: string;
  readonly domain: string;
  readonly category: string;
  readonly market: Market;
  readonly language: Language;
  readonly startedAt: string;
  readonly prospect: TrackedBrand;
  readonly rivals: readonly AuditRivalBrand[];
  readonly questions: readonly FixQuestion[];
  readonly runs: readonly AuditRun[];
  readonly site: SiteRead;
  /** The most-cited third-party pages, as read; `stored` is null for one never fetched. */
  readonly pages: readonly { readonly page: CitedPage; readonly stored: PageText | null }[];
}

export interface AuditAnalysis {
  readonly findings: Findings;
  readonly pages: CheckedPages;
  readonly wrongFacts: readonly WrongFact[];
  /** The fixes the report lists, ranked, in plain words. */
  readonly fixes: readonly FixCandidate[];
}

/** The answers behind the headline numbers: questions that do not name the prospect (F1-12). */
export function headlineRuns(questions: readonly FixQuestion[], runs: readonly AuditRun[]): AuditRun[] {
  const branded = new Set(questions.filter((question) => question.branded).map((question) => question.id));
  return runs.filter((run) => !branded.has(run.prompt_id));
}

/** Brands beyond the rivals that the page check lists when a page names them too. */
export const OTHER_BRANDS = 30;

/**
 * The untracked brands the answers name at least twice, to recognise on a page beside a rival. They
 * must keep their capitals there: a page can say "close" without meaning the product.
 */
export function otherBrands(answers: readonly MetricAnswer[]): TrackedBrand[] {
  return brandMentions(answers)
    .filter((brand) => brand.role === 'unknown' && brand.answers >= 2)
    .slice(0, OTHER_BRANDS)
    .map((brand) => ({
      id: brand.key,
      name: brand.name,
      role: 'rival',
      aliases: [{ alias: brand.name, matchCase: true }],
    }));
}

const COMPARISON_PAGE = /(?:^|[^\p{L}])(?:vs|versus|compar(?:e|ed|ison|isons)|alternatives?)(?:$|[^\p{L}])/iu;

/** Whether an engine already cites a page of the prospect's that compares it with others. */
const citesOwnComparison = (runs: readonly AuditRun[]): boolean =>
  runs.some((run) =>
    (run.extraction?.citations ?? []).some(
      (citation) =>
        citation.class === 'own' && COMPARISON_PAGE.test(`${citation.url ?? ''} ${citation.title ?? ''}`),
    ),
  );

export function analyseAudit(data: AuditData): AuditAnalysis {
  const findings = auditFindings(data.questions, data.runs, data.prospect.id);
  const check = pageChecker({
    prospect: data.prospect,
    rivals: data.rivals,
    others: otherBrands(findings.answers),
  });
  const unread: PageText = { status: 'not_checked', title: null, text: null, truncated: false };
  const pages = rivalPagesOf(
    data.pages.map(({ page, stored }) => ({
      page,
      title: stored?.title ?? null,
      check: check(stored ?? unread),
    })),
  );
  const claims = repeatedWrongFacts(
    data.runs
      .filter((run) => isValid(metricAnswerOf(run)))
      .map((run) => ({ prompt_id: run.prompt_id, engine: run.engine, run: run.run, claims: run.claims })),
  );
  const wrong = data.site.factsCheckedAt === null ? [] : wrongFacts(claims, data.site.facts, data.site.pages);
  const leader = findings.leader;
  const rival = data.rivals.find((each) => each.id === leader?.key) ?? data.rivals[0];
  return {
    findings,
    pages,
    wrongFacts: wrong,
    fixes: rankFixes(
      fixCandidates({
        brand: data.short,
        prospectKey: data.prospect.id,
        topRival: rival?.name ?? leader?.name ?? null,
        questions: data.questions,
        answers: findings.answers,
        cells: findings.cells,
        crawlers: data.site.crawlers,
        rivalPages: pages.rivalPages,
        wrongFacts: wrong,
        site: { pricing: data.site.pricing, hasComparisonPage: citesOwnComparison(data.runs) },
      }),
    ),
  };
}

/** The frozen report: the analysis in words, with the model's wording of the fixes where it holds. */
export function auditReport(
  data: AuditData,
  analysis: AuditAnalysis,
  wording: ReadonlyMap<string, FixWording> | null = null,
): AuditReport {
  return buildReport({
    brand: data.brand,
    short: data.short,
    domain: data.domain,
    category: data.category,
    market: data.market,
    language: data.language,
    prospectKey: data.prospect.id,
    rivals: data.rivals.map((rival) => ({ key: rival.id, name: rival.name, found: rival.found })),
    questions: data.questions,
    runs: data.runs,
    findings: analysis.findings,
    crawlers: data.site.crawlers,
    llmsTxt: data.site.llmsTxt,
    pages: analysis.pages,
    wrongFacts: analysis.wrongFacts,
    factsChecked: data.site.factsCheckedAt !== null,
    factsCheckedOn: data.site.factsCheckedAt,
    fixes: wordedFixes(analysis.fixes, wording),
    startedAt: data.startedAt,
  });
}

/** The most-cited third-party pages of the headline answers, to read and check (F1-10). */
export function pagesToCheck(
  questions: readonly FixQuestion[],
  runs: readonly AuditRun[],
  keyOf: (url: string) => string,
  limit: number,
): CitedPage[] {
  return citedPages(headlineRuns(questions, runs), keyOf)
    .filter((page) => page.class === 'third_party' || page.class === 'community')
    .slice(0, limit);
}
