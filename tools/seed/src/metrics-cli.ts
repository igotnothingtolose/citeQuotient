import { parseArgs } from 'node:util';
import { ENGINES } from '@cq/core';
import { metricProject } from '@cq/db/pipeline';
import postgres from 'postgres';
import { loadLocalEnvFile, localSupabase } from './env';
import {
  DEMO_PROJECT_NAMES,
  cellCounts,
  compareWithSummary,
  describeRate,
  findProject,
  headlineRow,
  modelAnnotations,
  readStoredSummary,
  recomputeProject,
  storedAnswersWeek,
  storedWeek,
} from './metrics';

/*
 * `pnpm metrics:recompute --project <name or id>` (step 06 section 8): computes and stores every
 * week of a project as the metrics job does, then shows the week of the stored answers beside
 * run_test.py's counts in summary.csv, to be checked by hand. Local Supabase only; on staging and
 * production the worker computes the values itself.
 */

const NAMES = Object.keys(DEMO_PROJECT_NAMES).join(', ');
const { values } = parseArgs({ options: { project: { type: 'string' } } });
if (!values.project) {
  console.error(`Usage: pnpm metrics:recompute --project <${NAMES} or a project id>`);
  process.exit(1);
}
const name = values.project;

loadLocalEnvFile();
let databaseUrl: string;
try {
  databaseUrl = localSupabase().databaseUrl;
} catch {
  console.error(
    'pnpm metrics:recompute writes metric values, so it only runs against the local Supabase (`pnpm db:start`): ' +
      'DATABASE_URL and SUPABASE_URL must point at this machine, and APP_ENV must not be staging or production. ' +
      'On staging and production the worker computes them.',
  );
  process.exit(1);
}

const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });
try {
  const project = await findProject(sql, name);
  if (!project) throw new Error(`No project "${name}": give ${NAMES} (after \`pnpm seed\`) or a project id.`);
  const weeks = await recomputeProject(sql, project.id, new Date());
  if (weeks.length === 0) {
    throw new Error(`${project.brandName} has no closed check yet: run \`pnpm import:fixtures\` first.`);
  }
  console.log(
    `${project.brandName} (${name}): ${weeks.length} week(s) computed and stored in metric_values.`,
  );
  for (const week of weeks) {
    console.log(`  Week of ${week.week}: ${week.skipped ? 'skipped, no client brand' : `${week.rows} rows`}`);
  }

  const week = storedAnswersWeek();
  const rows = await storedWeek(sql, project.id, week);
  const client = (await metricProject(sql, project.id))?.clientBrandId ?? null;
  const comparisons = compareWithSummary(cellCounts(rows), readStoredSummary());
  if (rows.length === 0 || comparisons.length === 0) {
    console.log(
      `\nThe stored answers (week of ${week}) are not in this project, so there is nothing to compare.`,
    );
  } else {
    const headline = client ? headlineRow(rows, 'mention_rate', client) : null;
    if (headline) {
      console.log(
        `\nWeek of ${week}, non-branded prompts, every engine: ${project.brandName}'s mention rate ` +
          describeRate(headline.result),
      );
    }
    for (const annotation of modelAnnotations(rows)) console.log(annotation);
    console.log(
      `\nRuns naming ${project.brandName} of the valid runs, per prompt and engine (stored | summary.csv):`,
    );
    console.log(`  ${'prompt'.padEnd(8)}${ENGINES.map((engine) => engine.padEnd(16)).join('')}`);
    for (const promptId of [...new Set(comparisons.map((c) => c.promptId))]) {
      const cells = ENGINES.map((engine) => {
        const cell = comparisons.find((c) => c.promptId === promptId && c.engine === engine);
        if (!cell) return '—'.padEnd(16);
        const brand = cell.brands.find((b) => b.name === project.brandName);
        const ours = cell.runs.ours === null ? '—' : `${brand?.ours ?? 0}/${cell.runs.ours}`;
        return `${ours} | ${brand?.summary ?? 0}/${cell.runs.summary}`.padEnd(16);
      });
      console.log(`  ${promptId.padEnd(8)}${cells.join('')}`);
    }
    const differing = comparisons.filter((c) => !c.agrees);
    console.log(
      `\nEvery brand: ${comparisons.length - differing.length} of ${comparisons.length} prompt-engine cells ` +
        'agree with summary.csv.',
    );
    for (const cell of differing) {
      const parts = cell.brands
        .filter((brand) => brand.ours !== brand.summary)
        .map((brand) => `${brand.name} ${brand.ours} here, ${brand.summary} in summary.csv`);
      if (cell.runs.ours !== cell.runs.summary) {
        parts.unshift(`valid runs ${cell.runs.ours ?? 'none'} here, ${cell.runs.summary} in summary.csv`);
      }
      console.log(`  ${cell.promptId} ${cell.engine}: ${parts.join('; ')}`);
    }
    if (differing.length > 0) {
      console.log(
        '  Step 05 lists every answer where extraction and run_test.py name different brands, with the reason, ' +
          'in packages/extraction/test/matcher.test.ts.',
      );
    }
  }
  console.log(
    `\nTo browse the rows: Studio at http://127.0.0.1:54323, Table Editor, table metric_values, ` +
      `filtered on project_id ${project.id}.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end();
}
