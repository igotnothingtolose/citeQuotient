import postgres from 'postgres';
import { ensurePeople } from './auth';
import { BRINDLE_BRAND, NORTHLIGHT, PEOPLE } from './data';
import { loadLocalEnvFile, localSupabase, requireKey } from './env';
import { realDataWorkspace } from './real-data';
import { writeSeed } from './seed';

/*
 * `pnpm seed` (step 03 section 4.8): Northlight Digital with its team and four fictional clients,
 * the three real-data demo projects from the stored test data, and the Brindle Pet Foods brand
 * workspace, in the local Supabase only. Run it again at any time: it replaces what it wrote.
 */

loadLocalEnvFile();
const local = localSupabase();
const serviceRoleKey = requireKey(process.env, 'SUPABASE_SERVICE_ROLE_KEY');
const sql = postgres(local.databaseUrl, { max: 1, onnotice: () => undefined });

try {
  const people = await ensurePeople(sql, { supabaseUrl: local.supabaseUrl, serviceRoleKey }, local.password);
  const summary = await writeSeed(sql, people, [NORTHLIGHT, realDataWorkspace(), BRINDLE_BRAND]);
  console.log(
    `Seeded ${summary.workspaces} workspaces, ${summary.projects} projects, ${summary.brands} brands with ` +
      `${summary.aliases} aliases, ${summary.facts} facts, ${summary.prompts} prompts and ${summary.people} people.`,
  );
  console.log(
    `Sign in at http://localhost:3000 as ${PEOPLE.priya.email} (agency Owner) or ${PEOPLE.tom.email} ` +
      '(brand Owner); tools/seed/README.md gives the password.',
  );
  for (const path of summary.reports)
    console.log(`The Corvana audit’s report, as a prospect opens it: http://localhost:3000${path}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end();
}
