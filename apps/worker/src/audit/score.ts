import {
  analyseAudit,
  auditReport,
  crawlerAccess,
  fixRequest,
  pagesToCheck,
  readFixWording,
  reportBranding,
  type AuditAnalysis,
  type AuditData,
  type FixQuestion,
  type FixWording,
  type SiteRead,
} from '@cq/audit';
import { AUDIT_PAGES_CHECKED } from '@cq/core';
import {
  auditBranding,
  auditDetails,
  auditRuns,
  claimAuditPages,
  meterAuditCalls,
  newLinkToken,
  noteAuditTimes,
  projectForExtraction,
  publishAudit,
  type AuditDetails,
  type DueAudit,
} from '@cq/db/pipeline';
import type { LlmCall } from '@cq/extraction';
import { shortName } from '@cq/onboarding';
import { askModel } from '../extract/ask';
import { metered } from '../extract/project';
import type { PipelineContext } from '../pipeline/context';
import type { AuditDeps } from './deps';
import { timeLimit } from './limits';
import { brandNames } from './names';
import { pageKey, readCitedPages } from './pages';
import { secondsSince } from './prepare';
import { readAuditAnswers, readRuns } from './reading';

/**
 * Stages 8 to 11 of an audit (step 10 section 4.1): check the pages the answers cite, compute the
 * findings with the metric layer, rank the fixes, have the model word them, and freeze the report
 * behind its link (SP-27, F1-10 to F1-15). Nothing here calls DataForSEO for answers.
 */

/** Together these stay below the 2.5 minutes after which another worker takes the stage. */
export const PAGES_LIMIT_MS = 60_000;
const NAMES_LIMIT_MS = 20_000;
const WORDING_LIMIT_MS = 40_000;

const questionsOf = (audit: AuditDetails): FixQuestion[] =>
  audit.questions.flatMap(({ prompt_id: id, text, intent, branded }) =>
    id === undefined ? [] : [{ id, text, intent: intent as FixQuestion['intent'], branded }],
  );

/**
 * Reads the pages the answers cite most while the last answers come in, so the score finds them in
 * the cache. Once per audit; what it misses is read at the score.
 */
export async function readPagesAhead(ctx: PipelineContext, deps: AuditDeps, due: DueAudit): Promise<void> {
  if (!(await claimAuditPages(ctx.db, due.id, ctx.now()))) return;
  const [audit, project, rows] = await Promise.all([
    auditDetails(ctx.db, due.id),
    projectForExtraction(ctx.db, due.projectId),
    auditRuns(ctx.db, due.id),
  ]);
  if (!audit || !project) return;
  const runs = await readRuns(ctx.db, project, rows);
  const pages = pagesToCheck(questionsOf(audit), runs, pageKey, AUDIT_PAGES_CHECKED);
  await readCitedPages(deps, due, pages, timeLimit(PAGES_LIMIT_MS));
}

export async function scoreAudit(
  ctx: PipelineContext,
  deps: AuditDeps,
  due: DueAudit,
  attempt: number,
): Promise<void> {
  const [audit, project, rows] = await Promise.all([
    auditDetails(ctx.db, due.id),
    projectForExtraction(ctx.db, due.projectId),
    auditRuns(ctx.db, due.id),
  ]);
  if (audit?.state !== 'scoring' || audit.startedAt === null || !project) return;
  const { startedAt } = audit;
  const seconds = () => secondsSince(startedAt, ctx.now());
  const questions = questionsOf(audit);
  const failed = (what: string) => (reason: string) =>
    ctx.log.warn(`audit ${audit.id}: the model failed on ${what} (${reason})`);
  const meter = (calls: readonly LlmCall[], what: string) =>
    meterAuditCalls(ctx.db, audit, metered(calls, `audit:${audit.id}:score:${attempt}:${what}`), ctx.now());

  const extracted = seconds();
  const model = deps.models.current;
  const reading = await readAuditAnswers(ctx.db, project, rows, {
    category: audit.category,
    questions,
    namesOf: (rivals) =>
      brandNames(rivals, audit.category, {
        call: model ? (request) => model.extract(request) : null,
        onFailure: failed('the rivals’ names'),
        withinMs: NAMES_LIMIT_MS,
      }),
  });
  await meter(reading.calls, 'names');
  await noteAuditTimes(ctx.db, audit.id, { extracted });

  const prospect = reading.project.brands.find((brand) => brand.role === 'client');
  if (!prospect) throw new Error('the audit’s project has no client brand');
  const pages = await readCitedPages(
    deps,
    audit,
    pagesToCheck(questions, reading.runs, pageKey, AUDIT_PAGES_CHECKED),
    timeLimit(PAGES_LIMIT_MS),
  );
  await noteAuditTimes(ctx.db, audit.id, { pages: seconds() });

  const data: AuditData = {
    brand: audit.brandName,
    short: shortName(audit.brandName, audit.category),
    domain: audit.domain,
    category: audit.category,
    market: audit.market,
    language: audit.language,
    startedAt: startedAt.toISOString(),
    prospect,
    rivals: reading.rivals.flatMap(({ id, found }) => {
      const brand = reading.project.brands.find((each) => each.id === id);
      return brand ? [{ ...brand, found }] : [];
    }),
    questions,
    runs: reading.runs,
    site: (audit.site as SiteRead | null) ?? NOTHING_READ,
    pages,
  };
  const analysis = analyseAudit(data);
  const wording = await wordFixes(deps, data, analysis, failed('the fixes'));
  await meter(wording.calls, 'fixes');

  const set = await auditBranding(ctx.db, audit.workspaceId);
  await publishAudit(
    ctx.db,
    audit.id,
    {
      report: auditReport(data, analysis, wording.value),
      branding: reportBranding({ ...set, product: deps.product }),
      token: newLinkToken(),
      pdf: deps.print !== null,
      times: { scored: seconds() },
    },
    ctx.now(),
  );
}

/** An audit whose site check left nothing: every block that rests on it says "not checked". */
const NOTHING_READ: SiteRead = {
  crawlers: crawlerAccess('not_checked', [], () => true),
  llmsTxt: 'not_checked',
  pages: [],
  facts: [],
  factsCheckedAt: null,
  pricing: { state: 'not_checked' },
};

/** The fixes in the model's words (F1-11); the rules' own words stand for any it did not get right. */
async function wordFixes(
  deps: AuditDeps,
  data: AuditData,
  { fixes }: AuditAnalysis,
  onFailure: (reason: string) => void,
): Promise<{ value: ReadonlyMap<string, FixWording> | null; calls: readonly LlmCall[] }> {
  const writer = deps.models.byProvider.anthropic;
  if (fixes.length === 0) return { value: null, calls: [] };
  return askModel({
    call: writer ? (request) => writer.reason(request) : null,
    request: fixRequest(data.short, fixes, data.questions),
    read: (json) => readFixWording(json, fixes, data.questions),
    onFailure,
    withinMs: WORDING_LIMIT_MS,
  });
}
