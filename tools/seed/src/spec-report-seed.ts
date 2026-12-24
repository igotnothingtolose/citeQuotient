import { agencyPath } from '@cq/core';
import {
  fileScheduledReport,
  projectForExtraction,
  saveLearnedSites,
  type DueSchedule,
} from '@cq/db/pipeline';
import type { LanguageModel, LlmOutcome } from '@cq/extraction';
import { SAMPLE_BRANDING, SAMPLE_MONTHLY, SAMPLE_SENDER } from '@cq/reports/sample';
import { PRODUCT } from '@cq/ui/brand';
import { makeReport, type MakingDeps } from '@cq/worker/reports';
import type { PersonKey } from './data';
import { CORVANA_OTHERS, SPEC_LEARNED_SITES, specExtractor } from './spec';
import {
  askedOn,
  REPORT_FIXES,
  REPORT_MADE_AT,
  REPORT_WEEKS,
  REPORT_WORKSPACE,
  reportChecks,
} from './spec-report';
import {
  computeSpecWeeks,
  freshFixture,
  measureFixes,
  SPEC_EXTRACTOR,
  storeFix,
  storeSpecChecks,
  type FixtureProject,
  type Tx,
} from './spec-store';

/*
 * Step 13's part of `pnpm seed:spec` (section 8, instruction 1): F6's own example in a workspace of its
 * own, replaced on every run. Its answers are counted, its fixes measured and its November report filed
 * and made by the workers' own functions, as of the morning it was due. It then waits for approval, as
 * the schedule asks. No model is asked, and nothing is printed or sent. Local only.
 */

const HOUR_MS = 3_600_000;
const askedAt = (week: string): Date => new Date(Date.parse(`${askedOn(week)}T00:00:00Z`) + 6 * HOUR_MS);

/** Who the report goes to. Their addresses can receive nothing. */
const READERS = [
  { email: 'meera@corvana.example', name: 'Meera', note: 'Marketing lead' },
  { email: 'aditya@corvana.example', name: 'Aditya', note: 'Founder' },
] as const;

export interface ReportDemoSummary {
  readonly workspace: string;
  readonly workspaceId: string;
  readonly project: string;
  readonly projectId: string;
  readonly checks: number;
  readonly answers: number;
  readonly fixes: number;
  readonly reportId: string;
}

export async function writeReportDemo(
  tx: Tx,
  people: Readonly<Record<PersonKey, string>>,
): Promise<ReportDemoSummary> {
  const project = await freshFixture(tx, people, REPORT_WORKSPACE, REPORT_WEEKS);
  await tx`
    insert into public.workspace_branding ${tx({ workspace_id: project.workspaceId, ...SAMPLE_SENDER })}`;
  await tx`
    insert into public.ignored_names (workspace_id, project_id, name, reason)
    select ${project.workspaceId}, ${project.id}, name, 'not_tracked'
    from unnest(${tx.array([...CORVANA_OTHERS])}::text[]) as name`;
  await saveLearnedSites(tx, SPEC_LEARNED_SITES, SPEC_EXTRACTOR, REPORT_MADE_AT);
  const known = await projectForExtraction(tx, project.id);
  if (!known) throw new Error(`${project.name}: the project cannot be read`);
  const stored = await storeSpecChecks(
    tx,
    project,
    reportChecks(project.brands, specExtractor(known)),
    askedAt,
  );
  await computeSpecWeeks(tx, project.id, REPORT_WEEKS, REPORT_MADE_AT);
  for (const fix of REPORT_FIXES)
    await storeFix(tx, project, { ...fix, finding: null, citedPage: null }, people[REPORT_WORKSPACE.owner]);
  await measureFixes(tx, project.id, REPORT_MADE_AT);

  // What Northlight set on the Reports page, by the functions the page calls.
  await tx`select public.set_report_schedule(${project.id}, 'monthly', true, 'first_of_month', true)`;
  for (const { email, name, note } of READERS)
    await tx`select public.add_report_recipient(${project.id}, ${email}, ${name}, ${note}, 'Asia/Kolkata')`;
  await tx`select public.issue_view_link(${project.id}, ${agencyPath(SAMPLE_BRANDING.name)})`;
  return {
    workspace: REPORT_WORKSPACE.name,
    workspaceId: project.workspaceId,
    project: project.name,
    projectId: project.id,
    ...stored,
    fixes: REPORT_FIXES.length,
    reportId: await novemberReport(tx, project),
  };
}

/** The report the schedule files for 1 December, made by the worker; returns its id. */
async function novemberReport(tx: Tx, project: FixtureProject): Promise<string> {
  const due: DueSchedule = {
    projectId: project.id,
    workspaceId: project.workspaceId,
    kind: 'monthly',
    sendOn: 'first_of_month',
    day: '2026-12-01',
    hold: true,
    zones: ['Asia/Kolkata'],
  };
  if ((await fileScheduledReport(tx, due, REPORT_MADE_AT)) !== 'filed')
    throw new Error('The November report was not filed');
  // Taken up by hand: the worker would take whatever report waits, of any project.
  const [report] = await tx<{ id: string; from: string; to: string }[]>`
    update public.client_reports set claimed_at = ${REPORT_MADE_AT}, attempts = 1
    where project_id = ${project.id} and state = 'preparing'
    returning id, to_char(period_from, 'YYYY-MM-DD') as from, to_char(period_to, 'YYYY-MM-DD') as to`;
  const made = await makeReport(demoDeps(tx), {
    id: report!.id,
    workspaceId: project.workspaceId,
    projectId: project.id,
    period: { kind: 'monthly', from: report!.from, to: report!.to },
    trigger: 'schedule',
    attempt: 1,
    claimedAt: REPORT_MADE_AT,
  });
  if (!made) throw new Error('The November report was not made');
  // The call below was none.
  await tx`delete from public.usage_events where project_id = ${project.id}`;
  return report!.id;
}

/** The worker's own reach, with somebody who writes the sample's summary in the model's place. */
function demoDeps(tx: Tx): MakingDeps {
  return {
    db: tx,
    models: { current: null, byProvider: { anthropic: SUMMARY_WRITER } },
    appUrl: 'http://localhost:3000',
    product: { name: PRODUCT.name },
    now: () => REPORT_MADE_AT,
    log: {
      info: fail,
      warn: fail,
    },
  };
}

function fail(message: string): never {
  throw new Error(`the November report: ${message}`);
}

/**
 * The sentences a model would have written, as the report's checks get them: each number and quoted
 * phrase in them is looked up in the report like a model's (F6-08, F6-09), and the seed stops when one
 * is not there.
 */
const SUMMARY_WRITER: LanguageModel = {
  provider: 'anthropic',
  model: 'demo data',
  reason: () =>
    Promise.resolve<LlmOutcome>({
      status: 'ok',
      json: { sentences: SAMPLE_MONTHLY.summary.sentences },
      provider: 'anthropic',
      model: 'demo data',
      timing: 'realtime',
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        thinkingTokens: 0,
      },
      costMicros: 0,
      latencyMs: 0,
    }),
  extract: () => fail('nothing is extracted here'),
  submitBatch: () => fail('nothing is extracted here'),
  pollBatch: () => fail('nothing is extracted here'),
};
