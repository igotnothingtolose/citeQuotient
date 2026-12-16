import { monthlyCost, formatCount, formatDollars } from '@cq/core';
import postgres from 'postgres';
import { loadLocalEnvFile, localSupabase } from './env';
import { growthSizingWorkspace, writeSpecSeed } from './spec-seed';

/*
 * `pnpm seed:spec` (step 08 section 8, instruction 1): section 5's acceptance fixtures in the local
 * Supabase, after `pnpm seed`. Two weeks of answers for Northlight Digital's four clients, computed
 * into the numbers the screens show, and a Growth-sized project for the cost check. Run it again
 * at any time: it replaces what it wrote. Nothing is sent to DataForSEO or an LLM.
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
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end();
}
