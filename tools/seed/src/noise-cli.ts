import { parseArgs } from 'node:util';
import { NOISE_METRICS, NOISE_MIN_WEEKS, RUNS_PER_CHECK, designEffect } from '@cq/core';
import { addWeeks, estimateNoiseFromChecks, storeNoiseEstimates } from '@cq/db/pipeline';
import postgres from 'postgres';
import { loadLocalEnvFile, localSupabase } from './env';
import { NOISE_ENGINE_ORDER, describeSigma } from './metrics';

/*
 * `pnpm noise:estimate [--store]` (step 06 sections 4.4 and 8): ρ per engine and σ per engine and
 * metric from the tracked weekly checks in the local Supabase, such as the stored answers and the
 * weeks of the 4-week repeat imported with `pnpm import:fixtures --run <folder>`. Prints them for
 * review; --store keeps them in noise_params once the data spans 4 weeks. Local Supabase only.
 */

const { values } = parseArgs({ options: { store: { type: 'boolean', default: false } } });

loadLocalEnvFile();
let databaseUrl: string;
try {
  databaseUrl = localSupabase().databaseUrl;
} catch {
  console.error(
    'pnpm noise:estimate reads and writes the local Supabase only (`pnpm db:start`): DATABASE_URL and ' +
      'SUPABASE_URL must point at this machine, and APP_ENV must not be staging or production.',
  );
  process.exit(1);
}

const METRIC_NAMES: Readonly<Record<(typeof NOISE_METRICS)[number], string>> = {
  mention_rate: 'mention rate',
  share_of_voice: 'share of voice',
  average_position: 'average position',
  citation_rate: 'citation rate',
  citation_share: 'citation share',
};

const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });
try {
  const [latest] = await sql<{ week: string | null }[]>`
    select to_char(max(date_trunc('week', c.scheduled_for at time zone 'UTC')), 'YYYY-MM-DD') as week
    from public.checks c join public.prompts p on p.id = c.prompt_version_id
    where c.status <> 'open' and p.schedule = 'weekly'`;
  if (!latest?.week) {
    throw new Error(
      'No closed weekly check in the local database: run `pnpm seed` and `pnpm import:fixtures`.',
    );
  }
  // Up to and including the latest week with a closed check.
  const result = await estimateNoiseFromChecks(sql, { until: addWeeks(latest.week, 1) });
  console.log(
    `Tracked weekly checks of ${result.projects} project(s) in ${result.weeks.length} week(s): ` +
      `${result.weeks.join(', ')}.`,
  );
  for (const engine of NOISE_ENGINE_ORDER) {
    const rows = result.estimates.filter((estimate) => estimate.engine === engine);
    const rho = rows[0]?.rho ?? null;
    const clusters = rows[0]?.rho_clusters ?? 0;
    console.log(
      `\n${engine === 'all' ? 'Every engine' : engine}: ρ ${
        rho === null
          ? 'not enough clusters'
          : `${rho.toFixed(3)} (design effect ${designEffect(rho, RUNS_PER_CHECK).toFixed(2)})`
      } from ${clusters} clusters`,
    );
    for (const metric of NOISE_METRICS) {
      const estimate = rows.find((row) => row.metric === metric);
      if (!estimate) continue;
      console.log(
        `  ${METRIC_NAMES[metric].padEnd(18)} σ ${describeSigma(estimate)} from ${estimate.sigma_changes} week-to-week changes`,
      );
    }
  }
  if (result.weeks.length < NOISE_MIN_WEEKS) {
    console.log(
      `\nFewer than ${NOISE_MIN_WEEKS} weeks: verdicts and alerts keep the design effect of 2.2 and the ` +
        'learning state (section 4.4). Nothing was stored.',
    );
    if (values.store) process.exitCode = 1;
  } else if (values.store) {
    const stored = await storeNoiseEstimates(sql, result.estimates, 'repeat', new Date());
    console.log(
      `\nStored ${stored} estimates in noise_params (source "repeat") in the local database. ` +
        'Weeks computed from now on use them.',
    );
  } else {
    console.log('\nReview ρ and σ per engine; run again with --store to keep them in the local database.');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end();
}
