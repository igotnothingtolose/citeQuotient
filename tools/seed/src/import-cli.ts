import path from 'node:path';
import { parseArgs } from 'node:util';
import { FolderRawStore } from '@cq/adapters';
import { ENGINES } from '@cq/core';
import { REPO_ROOT } from '@cq/fixture-tools';
import postgres from 'postgres';
import { loadLocalEnvFile, localSupabase } from './env';
import { demoPrompts, importAnswers, readRunFolder } from './import';
import { REAL_DATA_DIR } from './real-data';

/*
 * `pnpm import:fixtures [--run <folder>]...` (step 04 section 4.11): the stored answers, or the
 * given run folders such as a week of the 4-week repeat, into the local Supabase, linked to the
 * real-data demo projects of `pnpm seed`. Raw files go where the local worker keeps them
 * (.data/raw). Nothing is sent to DataForSEO. Run it again at any time: it stores nothing twice.
 */

/**
 * The local worker's raw store without R2 (apps/worker/src/main.ts): the folder stands in for the
 * bucket, so answers land in .data/raw/dataforseo/..., under the same keys as in R2.
 */
const LOCAL_RAW_ROOT = path.join(REPO_ROOT, '.data');

const { values } = parseArgs({ options: { run: { type: 'string', multiple: true } } });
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
  console.log(
    `Raw files are in ${path.relative(REPO_ROOT, path.join(LOCAL_RAW_ROOT, 'raw'))}. Nothing was sent to DataForSEO.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end();
}
