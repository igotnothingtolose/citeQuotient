import { foundersCommand } from './command';
import {
  SMOKE_COST_MICROS,
  SMOKE_PROMPTS,
  SMOKE_TASKS,
  SMOKE_WORKSPACES,
  prepareSmoke,
  smokeDone,
  smokeReport,
  startSmoke,
  watchSmoke,
} from './smoke';

/* `pnpm pipeline:smoke --owner <founder's email> [--wait <minutes>] [--yes]` (step 04): see `./smoke`. */

await foundersCommand(
  { waitMinutes: 30, everyMs: 15_000 },
  async ({ sql, ownerId, database, confirm, watch }) => {
    console.log(
      `Database: ${database}.\n` +
        `${SMOKE_WORKSPACES.join(' and ')} will ask ${SMOKE_PROMPTS.length} prompts in the same hour on every engine, ` +
        `3 runs each, on the standard queue: ${SMOKE_TASKS} DataForSEO tasks, about $${(SMOKE_COST_MICROS / 1_000_000).toFixed(2)}, ` +
        'shared by both workspaces. The worker posts them within 30 seconds if it holds the DataForSEO login.',
    );
    await confirm('ask for them', 'Nothing was asked for.');

    const projects = await prepareSmoke(sql, ownerId);
    const run = await startSmoke(sql, projects, new Date());
    console.log(
      run.newTasks > 0
        ? `Asked for ${run.links} runs: ${run.newTasks} new tasks for the worker to post.`
        : `All ${run.links} runs were already asked for this hour: nothing new to post; watching those tasks.`,
    );
    const status = await watchSmoke(sql, run, watch);
    for (const line of smokeReport(status, run, new Date())) console.log(line);
    if (!smokeDone(status) || status.checks.partial > 0) process.exitCode = 1;
  },
);
