import {
  DataForSeoError,
  adapterFor,
  microsFromDollars,
  rawObjectKey,
  statusAction,
  tagFor,
  type DataForSeoClient,
  type DfsTask,
} from '@cq/adapters';
import { enoughAnswers } from '@cq/audit';
import { AUDIT_CLOSE_MINUTE, JOB_NAMES } from '@cq/core';
import {
  answeredRuns,
  claimLiveTasks,
  closeAudit,
  failAudit,
  giveBackLiveTasks,
  noteAuditTimes,
  recordLiveCost,
  requestAuditRuns,
  storeAnswer,
  submissionsPaused,
  type DueAudit,
  type LiveTask,
} from '@cq/db/pipeline';
import { extractionJobs, redact, type PipelineContext } from '../pipeline/context';
import { costOf, pauseFor, type Pause } from '../pipeline/submit';
import type { AuditDeps } from './deps';
import { sharedLimit } from './limits';
import { secondsSince } from './prepare';

/**
 * Stages 3, 5 and 7 of an audit (step 10 section 4.1): ask the engines, ask again in Live mode for
 * what has not come back by minute 6, and close by minute 9 with what is there (F1-04, F1-08). The
 * posting and collecting in between are step 04's, on the priority queue.
 */

/** Asks every question on every engine, and has them posted now rather than at the next round. */
export async function submitAudit(ctx: PipelineContext, due: DueAudit): Promise<void> {
  if ((await requestAuditRuns(ctx.db, due.id, ctx.now())) === null) return;
  await queueReading(ctx, due);
  await ctx.enqueue.submit([{ name: JOB_NAMES.submitDue, jobId: `submit-due-${due.id}`, data: {} }]);
}

/**
 * Queues the reading of answers nobody has read for this audit: those another run already had when it
 * asked, and any whose job was lost in a restart. A job that is queued already is not added twice.
 */
async function queueReading(ctx: PipelineContext, due: DueAudit): Promise<void> {
  const answers = await answeredRuns(ctx.db, due.id);
  await ctx.enqueue.extract(answers.flatMap((answerId) => extractionJobs(answerId, [due])));
}

/** Live calls open at once, over all this worker's audits; each stays open for up to two minutes. */
export const LIVE_AT_ONCE = 30;
const inTurn = sharedLimit(LIVE_AT_ONCE);

/**
 * The straggler rule (F1-08): each answer still missing is asked for again in Live mode, once. The
 * first request stays open, and whichever answers first is the answer; both are paid for. Nothing
 * new is asked once the audit must close, and a pause for the balance stops the rest.
 */
export async function askAgainLive(ctx: PipelineContext, deps: AuditDeps, due: DueAudit): Promise<void> {
  const client = ctx.dataforseo;
  // Looked at again at the next round, until the audit closes.
  if (!client || (await submissionsPaused(ctx.db))) return;
  const tasks = await claimLiveTasks(ctx.db, due.id, ctx.now());
  if (tasks === null) return;
  await queueReading(ctx, due);

  const started = due.startedAt ?? due.createdAt;
  const closesAt = started.getTime() + AUDIT_CLOSE_MINUTE * 60_000;
  const unanswered: LiveTask[] = [];
  const refused: { by: Pause | null } = { by: null };
  const failures = new Set<string>();
  const ask = async (task: LiveTask): Promise<void> => {
    if (refused.by === null && ctx.now().getTime() < closesAt) {
      try {
        const result = await askLive(ctx, deps, client, task);
        if (result === 'answered') return;
        if (result !== 'unanswered') refused.by = result;
      } catch (error) {
        // The first request may still answer: one that fails never stops the others.
        failures.add(error instanceof Error ? error.message : 'error');
      }
    }
    unanswered.push(task);
  };
  await Promise.all(tasks.map((task) => inTurn(() => ask(task))));
  if (refused.by !== null) await pauseFor(ctx, refused.by, ctx.now());
  await giveBackLiveTasks(
    ctx.db,
    unanswered.filter((task) => task.unposted).map((task) => task.id),
  );
  if (failures.size > 0)
    ctx.log.warn(`audit ${due.id}: ${unanswered.length} Live requests failed (${[...failures].join('; ')})`);
  await noteAuditTimes(ctx.db, due.id, {
    live_done: secondsSince(started, ctx.now()),
    live_answered: tasks.length - unanswered.length,
  });
}

/**
 * One Live call, and its answer stored like a collected one: the raw JSON first (SP-12), then the
 * record, which takes the Live call's own DataForSEO id. `unanswered` leaves the first request to
 * answer: a search error there has its own retry (section 4.5).
 */
async function askLive(
  ctx: PipelineContext,
  deps: AuditDeps,
  client: DataForSeoClient,
  task: LiveTask,
): Promise<'answered' | 'unanswered' | Pause> {
  const adapter = adapterFor(task.provider, task.engine);
  let raw: DfsTask;
  try {
    raw = await client.live(
      task.engine,
      adapter.taskBody(task, { queue: 'live', tag: tagFor(task.id, task.engine, task.run_index) }),
    );
  } catch (error) {
    const refused = error instanceof DataForSeoError ? pauseOf(error.statusCode, error.message) : null;
    if (refused) return refused;
    throw error;
  }
  const code = typeof raw.status_code === 'number' ? raw.status_code : null;
  const refused = pauseOf(code, typeof raw.status_message === 'string' ? raw.status_message : '');
  if (refused) return refused;

  const answers = statusAction(code) === 'continue' || statusAction(code) === 'no_answer';
  // A failed call is charged only when DataForSEO says so; an answer without a price, its list price.
  const cost = answers
    ? costOf(raw, 'live', task.engine)
    : microsFromDollars(typeof raw.cost === 'number' && raw.cost > 0 ? raw.cost : 0);
  const spent = await recordLiveCost(ctx.db, task.id, cost);
  // The first request's answer came back while this one was on its way.
  if (spent.answered) return 'answered';
  const parsed = adapter.parse(raw);
  if (!answers || parsed.status === 'error' || typeof raw.id !== 'string') return 'unanswered';

  const now = ctx.now();
  const body = redact(JSON.stringify(raw), ctx.secrets);
  const key = rawObjectKey(task.engine, raw.id, now);
  await ctx.raw.put(key, body);
  const stored = await storeAnswer(ctx.db, {
    task,
    parsed,
    rawObjectKey: key,
    rawBytes: Buffer.byteLength(body, 'utf8'),
    costMicros: spent.costMicros,
    liveTaskId: raw.id,
    now,
  });
  // Beaten at the last moment: no answer row points at this copy.
  if (!stored.created) await deps.files.deleteFile(key);
  await ctx.enqueue.extract(extractionJobs(stored.answerId, stored.answered));
  return 'answered';
}

/** A refusal that stops every submission until a founder resumes it (40200, 40210, 40207). */
function pauseOf(code: number | null | undefined, message: string): Pause | null {
  const action = statusAction(code);
  if (action !== 'pause' && action !== 'ip_blocked') return null;
  return { kind: action === 'pause' ? 'payment_required' : 'ip_not_allowed', code: code ?? 0, message };
}

/**
 * Ends the collection (F1-08). With fewer than half the answers the audit stops instead of showing a
 * prospect numbers that mean little, and does not count against the plan (section 4.9).
 */
export async function endCollection(ctx: PipelineContext, due: DueAudit): Promise<void> {
  // Before closing, so an answer whose reading was lost is still read in time for the score.
  await queueReading(ctx, due);
  const now = ctx.now();
  const closed = await closeAudit(ctx.db, due.id, now);
  if (closed === null || enoughAnswers(closed.requested, closed.returned)) return;
  await failAudit(ctx.db, due.id, (await submissionsPaused(ctx.db)) ? 'paused' : 'answers', now);
}
