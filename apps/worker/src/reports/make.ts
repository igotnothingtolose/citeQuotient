import { agencyPath, TRACKING_DEVICE, utcDay } from '@cq/core';
import {
  claimReport,
  currentNoiseParams,
  dueSchedules,
  endLostReports,
  failReport,
  fileScheduledReport,
  meterAuditCalls,
  publishReport,
  REPORT_ATTEMPTS,
  reportBrandingRow,
  reportSource,
  type ReportToMake,
} from '@cq/db/pipeline';
import {
  buildMonthlyReport,
  buildWeeklyReport,
  clientReportBranding,
  narrativeRequest,
  readNarrative,
  TREND_WEEKS,
  withNarrative,
  type ClientReport,
  type ReportFailure,
  type ReportInput,
} from '@cq/reports';
import { readFixEvidence } from '@cq/source-gaps/stored';
import { pageKey } from '../audit/pages';
import { askModel } from '../extract/ask';
import { metered } from '../extract/project';
import { sourceProject } from '../sources/project';
import type { ReportDeps } from './deps';

/*
 * How a client report comes to be (step 13 sections 4.1 to 4.4; F6-06, F6-07, SP-27): its schedule files
 * it, or a person asks for it; its numbers are read from what the screens show and frozen with its words
 * and its branding; and it is let out, or held until somebody at the agency approves it.
 */

/** What the model may take to write three or four sentences, a second try included. */
const NARRATIVE_WITHIN_MS = 120_000;

/** Reports made in one look; the next look, seconds later, goes on with the rest. */
const REPORTS_PER_LOOK = 5;

/** Files the reports whose day has come. One schedule's trouble does not hold up the others. */
export async function fileReports(deps: ReportDeps, errors: unknown[]): Promise<number> {
  const { db, log } = deps;
  let filed = 0;
  for (const schedule of await dueSchedules(db, deps.now())) {
    try {
      if (await fileScheduledReport(db, schedule, deps.now())) filed += 1;
    } catch (error) {
      log.warn(`reports: the ${schedule.kind} report of project ${schedule.projectId} was not filed`);
      errors.push(error);
    }
  }
  return filed;
}

/** Makes the reports that are asked for and ready to be made, one after another. */
export async function makeReports(deps: ReportDeps, errors: unknown[]): Promise<number> {
  const { db, log } = deps;
  const lost: Record<'tried' | 'untracked', ReportFailure> = {
    tried: 'went_wrong',
    untracked: 'not_tracked',
  };
  await endLostReports(db, deps.now(), lost);
  let made = 0;
  for (let count = 0; count < REPORTS_PER_LOOK; count += 1) {
    const job = await claimReport(db, deps.now());
    if (job === null) break;
    try {
      if (await makeReport(deps, job)) made += 1;
    } catch (error) {
      log.warn(`reports: report ${job.id} was not made, attempt ${job.attempt}`);
      errors.push(error);
      // Before that it is tried again, once its claim has gone stale.
      if (job.attempt >= REPORT_ATTEMPTS) await failReport(db, job, lost.tried);
    }
  }
  return made;
}

/** Making one needs no PDF service, no files and no mail. */
export type MakingDeps = Pick<ReportDeps, 'db' | 'models' | 'appUrl' | 'product' | 'now' | 'log'>;

/** False when it could not be made, which the report itself then says. */
export async function makeReport(deps: MakingDeps, job: ReportToMake): Promise<boolean> {
  const { db } = deps;
  const madeAt = deps.now();
  const built = await buildReport(deps, job, madeAt);
  if ('failure' in built) {
    await failReport(db, job, built.failure);
    return false;
  }
  const report = await withSummary(deps, job, built.report);
  const row = await reportBrandingRow(db, job.workspaceId);
  const branding = clientReportBranding({ ...row, product: { name: deps.product.name, url: deps.appUrl } });
  const state = await publishReport(
    db,
    job,
    {
      report,
      branding,
      baseline: report.baseline,
      // On a plan with our branding the path says whose workspace it is, not our name.
      agencyPath: agencyPath(branding.owner === 'agency' ? branding.name : row.workspaceName),
    },
    madeAt,
  );
  return state !== null;
}

/** The report's numbers, as they are at this moment (SP-34). */
async function buildReport(
  deps: MakingDeps,
  job: ReportToMake,
  madeAt: Date,
): Promise<{ readonly report: ClientReport } | { readonly failure: ReportFailure }> {
  const { db } = deps;
  const { period, projectId } = job;
  const project = await sourceProject(db, projectId);
  if (!project) return { failure: 'no_client' };
  const [source, noise] = await Promise.all([
    reportSource(db, { projectId, clientId: project.client.id, period, weeks: TREND_WEEKS }),
    currentNoiseParams(db),
  ]);
  if (!source) return { failure: 'no_client' };
  const input: ReportInput = {
    period,
    // A Friday's summary of its own week is whole once every question has had its turn.
    soFar: utcDay(madeAt) < period.to && !source.allIn,
    madeAt,
    project: { name: source.name, market: source.market, device: TRACKING_DEVICE },
    client: project.client,
    questions: source.questions,
    rows: source.rows,
    checkedOn: source.checkedOn,
    fixes: source.fixes.map((fix) => ({ ...fix, evidence: readFixEvidence(fix.evidence) })),
  };
  return period.kind === 'weekly'
    ? buildWeeklyReport({ ...input, liveView: source.liveView })
    : buildMonthlyReport({
        ...input,
        rivals: source.rivals,
        checks: source.checks,
        before: source.before,
        facts: project.facts.length > 0,
        rho: noise.rho,
        pageKey,
      });
}

/**
 * The report with the model's sentences, when every number and quoted phrase in them is in the report
 * (F6-08, F6-09), and with our own otherwise. The model is asked once, and again only when its answer was
 * no list of sentences at all.
 */
async function withSummary(deps: MakingDeps, job: ReportToMake, report: ClientReport): Promise<ClientReport> {
  const model = deps.models.byProvider.anthropic;
  const asked = await askModel({
    call: model ? (ask) => model.reason(ask) : null,
    request: narrativeRequest(report),
    read: readNarrative,
    onFailure: (reason) => deps.log.warn(`reports: the model wrote no summary (${reason})`),
    withinMs: NARRATIVE_WITHIN_MS,
  });
  // A report made again is another call, so the key holds when this one was taken up.
  const key = `report:${job.id}:${job.claimedAt.getTime()}`;
  await meterAuditCalls(deps.db, job, metered(asked.calls, key), deps.now());
  if (asked.value === null)
    return asked.llm === 'invalid' ? { ...report, summary: { ...report.summary, instead: 'form' } } : report;
  const written = withNarrative(report, asked.value);
  if (written.summary.instead !== null)
    deps.log.info(
      `reports: report ${job.id} keeps our own summary, the model's failed (${written.summary.instead})`,
    );
  return written;
}
