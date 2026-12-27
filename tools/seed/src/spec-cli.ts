import { monthlyCost, formatCount, formatDollars } from '@cq/core';
import postgres from 'postgres';
import { loadLocalEnvFile, localSupabase } from './env';
import { METER } from './spec-billing-seed';
import { growthSizingWorkspace, writeSpecSeed } from './spec-seed';

/*
 * `pnpm seed:spec` (steps 08, 11, 12, 13 and 15, section 8): their section 5's acceptance fixtures in the
 * local Supabase, after `pnpm seed`. Two weeks of answers for Northlight Digital's four clients, computed
 * into the numbers the screens show; a Growth-sized project for the cost check; twelve weeks of a client
 * with source gaps and a fix list; a client's November report, with the eleven weeks it is made from; and an
 * agency on day 18 of a plan it pays for, for the usage meter. Run it again at any time: it replaces what it
 * wrote. Nothing is fetched or sent, to DataForSEO, to an LLM, to the payment provider or by email.
 */

loadLocalEnvFile();
const local = localSupabase();
const sql = postgres(local.databaseUrl, { max: 1, onnotice: () => undefined });

try {
  const summary = await writeSpecSeed(sql, new Date());
  for (const client of summary.clients)
    console.log(
      `${client.project}: ${client.checks} checks, ${client.answers} answers, ${client.metricRows} metric rows ` +
        '(weeks of 23 and 30 November 2026).',
    );
  const project = growthSizingWorkspace().projects[0]!;
  const daily = project.prompts.filter((prompt) => prompt.schedule === 'daily').length;
  const weekly = project.prompts.length - daily;
  const planned = monthlyCost({ weeklyPrompts: weekly, dailyPrompts: daily });
  console.log(
    `${growthSizingWorkspace().name} (Agency Growth): ${project.brandName} with ${weekly} weekly and ${daily} daily ` +
      `prompts, planned at ${formatCount(planned.answers)} answers, ${formatDollars(planned.micros)} a month. ` +
      'Compare with the internal console at http://localhost:3000/admin#volume.',
  );
  const { sources, report, meter } = summary;
  console.log(
    `${sources.workspace}: ${sources.project} with ${sources.checks} checks, ${formatCount(sources.answers)} answers, ` +
      `${sources.pages} cited pages read and ${sources.fixes} fixes, as of 5 December 2026. ` +
      `Open http://localhost:3000/w/${sources.workspaceId}/projects/${sources.projectId}/sources.`,
  );
  console.log(
    `${report.workspace}: ${report.project} with ${report.checks} checks, ${formatCount(report.answers)} answers, ` +
      `${report.fixes} fixes and its November 2026 report, which waits for approval. ` +
      `Open http://localhost:3000/w/${report.workspaceId}/projects/${report.projectId}/reports.`,
  );
  console.log(
    `${meter.workspace} (Agency Starter): on day ${METER.day} of ${meter.days}, with ${METER.prompts} prompts, ` +
      `${METER.audits} audits and ${formatCount(METER.answers)} answers. ` +
      `Open http://localhost:3000/w/${meter.workspaceId}/billing.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end();
}
