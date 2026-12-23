import path from 'node:path';
import { parseArgs } from 'node:util';
import { FolderRawStore } from '@cq/adapters';
import { ENGINES } from '@cq/core';
import { REPO_ROOT } from '@cq/fixture-tools';
import postgres from 'postgres';
import { loadLocalEnvFile, localSupabase } from './env';
import { demoPrompts, extractImported, importAnswers, readRunFolder } from './import';
import { findProject, readStoredSummary } from './metrics';
import { keepNamesToReview } from './names-to-review';
import { REAL_DATA_DIR } from './real-data';

/*
 * `pnpm import:fixtures [--run <folder>]... [--names-to-review]` (step 04 section 4.11): the stored
 * answers, or the given run folders such as a week of the 4-week repeat, into the local Supabase,
 * linked to the real-data demo projects of `pnpm seed`. Raw files go where the local worker keeps
 * them (.data/raw), and the answers are extracted without the LLM (step 05); `--names-to-review`
 * fills the CRM demo project's new-brand queue from summary.csv (step 11). Nothing is sent to
 * DataForSEO or to an LLM. Run it again at any time: it stores and extracts nothing twice.
 */

/**
 * The local worker's raw store without R2 (apps/worker/src/main.ts): the folder stands in for the
 * bucket, so answers land in .data/raw/dataforseo/..., under the same keys as in R2.
 */
const LOCAL_RAW_ROOT = path.join(REPO_ROOT, '.data');

const { values } = parseArgs({
  options: { run: { type: 'string', multiple: true }, 'names-to-review': { type: 'boolean' } },
});
const folders = (values.run ?? [REAL_DATA_DIR]).map((folder) => path.resolve(folder));

loadLocalEnvFile();
let databaseUrl: string;
try {
  databaseUrl = localSupabase().databaseUrl;
} catch {
  console.error(
    'pnpm import:fixtures writes demo data, so it only writes to the local Supabase (`pnpm db:start`): ' +
      'DATABASE_URL and SUPABASE_URL must point at this machine, and APP_ENV must not be staging or production.',
  );
  process.exit(1);
}

const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });
try {
  const prompts = await demoPrompts(sql);
  if (prompts.size === 0) throw new Error('The real-data demo projects are missing: run `pnpm seed` first.');
  const raw = new FolderRawStore(LOCAL_RAW_ROOT);
  for (const folder of folders) {
    const run = readRunFolder(folder);
    const summary = await importAnswers(sql, run.answers, prompts, raw);
    const engines = ENGINES.map((engine) => `${engine} ${summary.perEngine[engine]}`).join(', ');
    console.log(
      `${path.relative(REPO_ROOT, folder) || folder}: ${run.answers.length} raw files; ${summary.stored} answers ` +
        `stored, ${summary.alreadyStored} already there; ${summary.checks} checks. In the database: ${engines}.`,
    );
    if (summary.skippedPrompts.length > 0) {
      console.log(`  Not in a demo project, so not imported: ${summary.skippedPrompts.join(', ')}.`);
    }
    if (run.unanswered.length > 0) {
      const shown = run.unanswered.slice(0, 5).join(', ');
      console.log(
        `  Runs without a raw file, not imported: ${run.unanswered.length} (${shown}${run.unanswered.length > 5 ? ', …' : ''}). ` +
          'Their checks stay open until the worker closes them as partial.',
      );
    }
  }
  const projectIds = [...new Set([...prompts.values()].flat().map((prompt) => prompt.projectId))];
  const extraction = await extractImported(sql, projectIds);
  const statuses = Object.entries(extraction.byStatus)
    .map(([status, count]) => `${status} ${count}`)
    .join(', ');
  console.log(
    `Extracted ${extraction.extracted} answers without the LLM${statuses ? ` (${statuses})` : ''}; ` +
      'answers extracted before were left as they are.',
  );
  if (values['names-to-review']) {
    const crm = await findProject(sql, 'demo-crm-india');
    if (!crm) throw new Error('The CRM demo project is missing: run `pnpm seed` first.');
    const answers = await keepNamesToReview(sql, crm.id, readStoredSummary());
    console.log(
      `${crm.brandName}: ${answers} answers now hold the names run_test.py left for review (summary.csv). ` +
        'Run `pnpm metrics:recompute --project demo-crm-india` to put them in its new-brand queue.',
    );
  }
  console.log(
    `Raw files are in ${path.relative(REPO_ROOT, path.join(LOCAL_RAW_ROOT, 'raw'))}. ` +
      'Nothing was sent to DataForSEO or to an LLM.',
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end();
}
