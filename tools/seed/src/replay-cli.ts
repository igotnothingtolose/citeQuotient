import { parseArgs } from 'node:util';
import postgres from 'postgres';
import { loadLocalEnvFile, localSupabase } from './env';
import { DEMO_PROJECT_NAMES, findProject, storedAnswersWeek } from './metrics';
import { replayWeeks, undone } from './replay';
import { missingWeeks, replayLines } from './replay-words';

/*
 * `pnpm alerts:replay --weeks repeat` (step 14 section 8, instruction 3): puts the weeks of the 4-week
 * repeat in the local Supabase through the alert rules and prints how many alerts they would have sent.
 * The weeks come from `pnpm import:fixtures --run <folder>`; everything it computes is rolled back.
 */

const { values } = parseArgs({ options: { weeks: { type: 'string' } } });
if (values.weeks !== 'repeat') {
  console.error('Usage: pnpm alerts:replay --weeks repeat');
  process.exit(1);
}

loadLocalEnvFile();
let databaseUrl: string;
try {
  databaseUrl = localSupabase().databaseUrl;
} catch {
  console.error(
    'pnpm alerts:replay reads the local Supabase only (`pnpm db:start`): DATABASE_URL and SUPABASE_URL ' +
      'must point at this machine, and APP_ENV must not be staging or production.',
  );
  process.exit(1);
}

const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });
try {
  const projectIds: string[] = [];
  for (const name of Object.keys(DEMO_PROJECT_NAMES)) {
    const project = await findProject(sql, name);
    if (project) projectIds.push(project.id);
  }
  const replay = await undone(sql, (tx) =>
    replayWeeks(tx, { projectIds, after: storedAnswersWeek(), now: new Date() }),
  );
  const missing = missingWeeks(replay);
  if (missing) throw new Error(missing);
  for (const line of replayLines(replay)) console.log(line);
  console.log(
    '\nNothing was stored. Once both founders have read this, alerts are switched on for everybody in /admin, ' +
      'on the card “Client alerts”.',
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end();
}
