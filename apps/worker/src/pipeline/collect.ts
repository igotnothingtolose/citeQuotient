import {
  DataForSeoError,
  PRICE_MICROS,
  STATUS,
  adapterFor,
  parseTag,
  rawObjectKey,
  statusAction,
  type DfsTask,
} from '@cq/adapters';
import type { AnswerStatus } from '@cq/core';
import {
  findTask,
  pauseSubmissions,
  raiseAlert,
  recordFetch,
  recordPingback,
  retryAfterSearchError,
  storeAnswer,
} from '@cq/db/pipeline';
import { extractionJobs, redact, type CollectJobData, type PipelineContext } from './context';

/** A Live call takes up to two minutes; a task asked again that way is left to it this long. */
export const LIVE_ANSWER_MS = 150_000;

export type CollectOutcome =
  /** No task of ours has this id or tag, such as step 02's leftovers: DataForSEO is not called. */
  | { readonly outcome: 'not_ours' }
  /** A second DataForSEO task for one of ours (a post repeated after a lost answer): not collected. */
  | { readonly outcome: 'duplicate'; readonly taskId: string }
  | { readonly outcome: 'already_collected'; readonly taskId: string }
  /** DataForSEO still has it queued (40601, 40602): fetched again later. */
  | { readonly outcome: 'waiting'; readonly taskId: string }
  /** A search engine error (40101) on the first attempt: one retry was queued. */
  | { readonly outcome: 'retried'; readonly taskId: string; readonly retryId: string }
  /** The same, while an audit's Live re-request for the task is on its way: that is the retry (F1-08). */
  | { readonly outcome: 'left_to_live'; readonly taskId: string }
  | {
      readonly outcome: 'stored';
      readonly taskId: string;
      readonly answerId: string;
      readonly status: AnswerStatus;
      /** Extraction jobs queued, one per linked project. */
      readonly extractions: number;
    };

/**
 * The `collect` job (section 4.4): fetches one finished task with task_get, writes the raw JSON to
 * R2 first, then stores the common answer record, links it to every waiting run, records its cost
 * and queues extraction per linked project. Running it twice for one task stores nothing twice.
 */
export async function collectTask(ctx: PipelineContext, job: CollectJobData): Promise<CollectOutcome> {
  const ours = parseTag(job.tag ?? null);
  const found = await findTask(ctx.db, {
    provider: 'dataforseo',
    providerTaskId: job.taskId,
    ourTaskId: ours?.taskId ?? null,
  });
  if (found.found === 'unknown') return { outcome: 'not_ours' };
  if (found.found === 'duplicate') {
    ctx.log.warn(`collect: DataForSEO task ${job.taskId} repeats our task ${found.task.id}; not collected`);
    return { outcome: 'duplicate', taskId: found.task.id };
  }
  const task = found.task;
  if (job.receivedAt) await recordPingback(ctx.db, task.id, new Date(job.receivedAt));
  if (task.state === 'collected') return { outcome: 'already_collected', taskId: task.id };

  const client = ctx.dataforseo;
  if (!client) throw new Error('DataForSEO is not configured: the task cannot be fetched');
  let raw: DfsTask;
  try {
    raw = await client.getTask(task.engine, job.taskId);
  } catch (error) {
    if (error instanceof DataForSeoError && error.statusCode === STATUS.IP_NOT_WHITELISTED) {
      await ipRefused(ctx, error.message);
    }
    throw error;
  }
  const now = ctx.now();
  await recordFetch(ctx.db, task.id, now);

  const code = typeof raw.status_code === 'number' ? raw.status_code : null;
  const action = statusAction(code);
  if (action === 'wait') return { outcome: 'waiting', taskId: task.id };
  if (raw.id !== job.taskId) {
    // The call was refused as a whole (no task in the answer): nothing to store; fetch it again later.
    if (action === 'ip_blocked') await ipRefused(ctx, `task_get refused (${code})`);
    throw new Error(`task_get for a ${task.engine} task was refused (${code ?? 'no status'})`);
  }

  // Raw JSON first (SP-12), before any answer row exists, without the pingback secret.
  const body = redact(JSON.stringify(raw), ctx.secrets);
  const key = rawObjectKey(task.engine, job.taskId, task.posted_at ? new Date(task.posted_at) : now);
  await ctx.raw.put(key, body);

  if (action === 'retry_once' && task.attempt < 2) {
    // A new attempt would take the waiting runs with it, away from the Live answer about to come.
    const asked = task.live_at === null ? null : now.getTime() - new Date(task.live_at).getTime();
    if (asked !== null && asked < LIVE_ANSWER_MS) return { outcome: 'left_to_live', taskId: task.id };
    const retryId = await retryAfterSearchError(
      ctx.db,
      task,
      { code: code ?? STATUS.SEARCH_ENGINE_ERROR, message: textOf(raw.status_message) },
      now,
    );
    return { outcome: 'retried', taskId: task.id, retryId };
  }

  // 40102 is stored as "no answer" and never retried; any other failure as an error (section 4.5).
  const parsed = adapterFor(task.provider, task.engine).parse(raw);
  const stored = await storeAnswer(ctx.db, {
    task,
    parsed,
    rawObjectKey: key,
    rawBytes: Buffer.byteLength(body, 'utf8'),
    // What the post cost (S04-02); the list price for a task adopted by its tag, whose cost is unknown.
    costMicros: task.cost_micros > 0 ? task.cost_micros : PRICE_MICROS[task.queue][task.engine],
    now,
  });

  const jobs = extractionJobs(stored.answerId, stored.answered);
  await ctx.enqueue.extract(jobs);
  return {
    outcome: 'stored',
    taskId: task.id,
    answerId: stored.answerId,
    status: parsed.status,
    extractions: jobs.length,
  };
}

const textOf = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** DataForSEO refused this server's address (40207): pause submissions and alert the founders. */
async function ipRefused(ctx: PipelineContext, detail: string): Promise<void> {
  const now = ctx.now();
  await pauseSubmissions(ctx.db, { code: STATUS.IP_NOT_WHITELISTED, message: detail }, now);
  const message = `DataForSEO refused this server's IP address (${STATUS.IP_NOT_WHITELISTED}): fix the allow-list, then resume in /admin.`;
  const alert = await raiseAlert(
    ctx.db,
    { kind: 'ip_not_allowed', message, details: { code: STATUS.IP_NOT_WHITELISTED } },
    now,
  );
  if (alert.isNew) ctx.notify({ id: alert.id, kind: 'ip_not_allowed', subject: '', message });
}
