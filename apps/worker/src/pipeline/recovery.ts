import { ERROR_LOG_APIS, parseTag, type ErrorLogEntry } from '@cq/adapters';
import { JOB_NAMES } from '@cq/core';
import {
  ERROR_LOG_FLAG,
  closeStaleChecks,
  failStuckTasks,
  iso,
  readFlag,
  tasksByProviderIds,
  tasksToSweep,
  writeFlag,
} from '@cq/db/pipeline';
import type { CollectJobData, NewJob, PipelineContext } from './context';

export const SWEEP_EVERY_MS = 5 * 60_000;
export const RECOVER_EVERY_MS = 30 * 60_000;

/** DataForSEO keeps failed pingbacks in its error log for about a week. */
const ERROR_LOG_DAYS = 7;
/** Each read starts a little before the last one ended, so nothing falls between two reads. */
const ERROR_LOG_OVERLAP_MS = 10 * 60_000;
const ERROR_LOG_PAGE = 1000;
const ERROR_LOG_MAX_PAGES = 10;

export interface SweepSummary {
  readonly queued: number;
  readonly failed: number;
  readonly closedChecks: number;
}

/**
 * The sweeper, every 5 minutes (section 4.4): fetches by id the posted tasks whose pingback never
 * came or was never collected (not the Tasks Ready list, which allows 20 calls a minute), ends the
 * tasks nothing more can be learned about, and closes as partial the checks still open 24 hours
 * after posting (F2-08, F2-20).
 */
export async function sweep(ctx: PipelineContext): Promise<SweepSummary> {
  const now = ctx.now();
  const bucket = Math.floor(now.getTime() / SWEEP_EVERY_MS);
  const targets = await tasksToSweep(ctx.db, now);
  await ctx.enqueue.collect(
    targets.map((task) => ({
      name: JOB_NAMES.sweepTask,
      jobId: `sweep-${task.provider_task_id}-${bucket}`,
      data: { taskId: task.provider_task_id },
    })),
  );
  const failed = await failStuckTasks(ctx.db, now);
  const closed = await closeStaleChecks(ctx.db, now);
  if (closed.length > 0) ctx.log.info(`sweep: ${closed.length} checks closed as partial after 24 hours`);
  return { queued: targets.length, failed, closedChecks: closed.length };
}

export interface RecoverySummary {
  readonly read: number;
  readonly queued: number;
  readonly skipped?: string;
}

/**
 * Error-log recovery, every 30 minutes (SP-11): reads DataForSEO's log of failed pingbacks for
 * both API sections since the last read, and fetches every task of ours still waiting. A task
 * whose post got no answer is matched by the tag in the logged pingback URL.
 */
export async function recoverFailedPingbacks(ctx: PipelineContext): Promise<RecoverySummary> {
  const client = ctx.dataforseo;
  if (!client) return { read: 0, queued: 0, skipped: 'DataForSEO is not configured' };
  const now = ctx.now();
  const oldest = now.getTime() - ERROR_LOG_DAYS * 86_400_000;
  const last = await readFlag<{ until?: string }>(ctx.db, ERROR_LOG_FLAG);
  const lastRead = last?.until ? Date.parse(last.until) : Number.NaN;
  const from = new Date(Number.isNaN(lastRead) ? oldest : Math.max(oldest, lastRead - ERROR_LOG_OVERLAP_MS));
  const bucket = Math.floor(now.getTime() / RECOVER_EVERY_MS);

  let read = 0;
  let queued = 0;
  for (const api of ERROR_LOG_APIS) {
    for (let page = 0; page < ERROR_LOG_MAX_PAGES; page++) {
      const offset = page * ERROR_LOG_PAGE;
      const { entries, total } = await client.failedPingbacks(
        api,
        { from, to: now },
        {
          offset,
          limit: ERROR_LOG_PAGE,
        },
      );
      read += entries.length;
      const jobs = await recoveryJobs(ctx, entries, bucket);
      await ctx.enqueue.collect(jobs);
      queued += jobs.length;
      if (entries.length < ERROR_LOG_PAGE || offset + ERROR_LOG_PAGE >= total) break;
    }
  }
  await writeFlag(ctx.db, ERROR_LOG_FLAG, { until: iso(now) }, now);
  return { read, queued };
}

async function recoveryJobs(
  ctx: PipelineContext,
  entries: readonly ErrorLogEntry[],
  bucket: number,
): Promise<NewJob<CollectJobData>[]> {
  const ids = [...new Set(entries.map((entry) => entry.id))];
  const known = new Map(
    (await tasksByProviderIds(ctx.db, 'dataforseo', ids)).map((task) => [task.provider_task_id, task]),
  );
  const jobs: NewJob<CollectJobData>[] = [];
  const queued = new Set<string>();
  for (const entry of entries) {
    if (queued.has(entry.id)) continue;
    const task = known.get(entry.id);
    // Ours and waiting: fetch it. Unknown id, but our tag: a post whose answer was lost. Else skip.
    const tag = task ? null : tagFromPingbackUrl(entry.http_url);
    if (task ? task.state !== 'posted' : parseTag(tag) === null) continue;
    queued.add(entry.id);
    jobs.push({
      name: JOB_NAMES.recoverTask,
      jobId: `recover-${entry.id}-${bucket}`,
      data: { taskId: entry.id, tag },
    });
  }
  return jobs;
}

/** The tag in a logged pingback URL; the URL also holds the pingback secret and is never logged. */
function tagFromPingbackUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).searchParams.get('tag');
  } catch {
    return null;
  }
}
