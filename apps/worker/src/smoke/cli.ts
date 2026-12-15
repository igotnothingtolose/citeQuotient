import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import postgres from 'postgres';
import {
  SMOKE_COST_MICROS,
  SMOKE_PROMPTS,
  SMOKE_TASKS,
  SMOKE_WORKSPACES,
  founderId,
  prepareSmoke,
  smokeDone,
  smokeReport,
  startSmoke,
  watchSmoke,
} from './smoke';

/*
 * `pnpm pipeline:smoke --owner <founder's email> [--wait <minutes>] [--yes]`: run by the founders
 * against staging, with the staging worker running (docs/runbooks/deployment.md). It needs only
 * DATABASE_URL, the staging database's service connection, entered into the shell. Messages
 * never show its value.
 */

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    owner: { type: 'string' },
    wait: { type: 'string', default: '30' },
    yes: { type: 'boolean', default: false },
  },
});

const envFile = fileURLToPath(new URL('../../../../.env.local', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile); // Variables set in the shell win.

if (process.env.APP_ENV === 'production') {
  fail('APP_ENV is production: the smoke runs against staging or a local database, never production.');
}
const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl)
  fail('Set DATABASE_URL to the staging database (`read -rs DATABASE_URL && export DATABASE_URL`).');
const owner = values.owner?.trim();
if (!owner) fail('Give --owner, the email address of a founder listed in platform_admins.');
const waitMinutes = Number(values.wait);
if (!Number.isFinite(waitMinutes) || waitMinutes <= 0 || waitMinutes > 24 * 60) {
  fail('--wait is a number of minutes, up to 1440.');
}

let local = false;
try {
  local = LOCAL_HOSTS.has(new URL(databaseUrl).hostname);
} catch {
  fail('DATABASE_URL is not a connection string.');
}

const sql = postgres(databaseUrl, { max: 1, prepare: false, onnotice: () => undefined });
try {
  const ownerId = await founderId(sql, owner);
  if (!ownerId) {
    fail(
      'No founder has that address: the smoke workspaces belong to a founder in platform_admins ' +
        '(docs/runbooks/deployment.md, "Founders’ access to /admin").',
    );
  }
  console.log(
    `Database: ${local ? 'this machine’s (DATABASE_URL points here)' : 'the remote one in DATABASE_URL'}.\n` +
      `${SMOKE_WORKSPACES.join(' and ')} will ask ${SMOKE_PROMPTS.length} prompts in the same hour on every engine, ` +
      `3 runs each, on the standard queue: ${SMOKE_TASKS} DataForSEO tasks, about $${(SMOKE_COST_MICROS / 1_000_000).toFixed(2)}, ` +
      'shared by both workspaces. The worker posts them within 30 seconds if it holds the DataForSEO login.',
  );
  if (!values.yes) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt.question('Type yes to ask for them: ');
    prompt.close();
    if (answer.trim().toLowerCase() !== 'yes') fail('Nothing was asked for.');
  }

  const projects = await prepareSmoke(sql, ownerId);
  const run = await startSmoke(sql, projects, new Date());
  console.log(
    run.newTasks > 0
      ? `Asked for ${run.links} runs: ${run.newTasks} new tasks for the worker to post.`
      : `All ${run.links} runs were already asked for this hour: nothing new to post; watching those tasks.`,
  );
  const status = await watchSmoke(sql, run, {
    timeoutMs: waitMinutes * 60_000,
    everyMs: 15_000,
    now: () => new Date(),
    sleep: (ms) => sleep(ms),
    log: (line) => console.log(line),
  });
  for (const line of smokeReport(status, run, new Date())) console.log(line);
  if (!smokeDone(status) || status.checks.partial > 0) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end();
}
