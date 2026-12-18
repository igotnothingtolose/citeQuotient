import {
  DataForSeoError,
  POST_BATCH,
  PRICE_MICROS,
  STATUS,
  adapterFor,
  microsFromDollars,
  statusAction,
  tagFor,
  type DfsTask,
} from '@cq/adapters';
import { ENGINES, type Engine, type ProviderQueue } from '@cq/core';
import {
  claimTasks,
  failTasks,
  markPosted,
  pauseSubmissions,
  raiseAlert,
  returnToPending,
  submissionsPaused,
  type PostableTask,
  type PostedTask,
} from '@cq/db/pipeline';
import type { PipelineContext } from './context';

/** Audits first (`priority: 2`), then tracking (`priority: 1`) (section 4.3). */
const QUEUE_ORDER = ['priority', 'standard'] as const;
type PostQueue = (typeof QUEUE_ORDER)[number];

/** Posts per engine and queue in one run; the next run, 30 seconds later, takes the rest. */
const MAX_BATCHES = 5;

export interface SubmitSummary {
  posted: number;
  backedOff: number;
  failed: number;
  /** Posts whose answer was lost: they stay `posting` until a pingback or the error log names them. */
  unknown: number;
  paused: boolean;
  skipped?: string;
}

/**
 * The `submit` job, every 30 seconds: posts every due task, up to 100 per call per engine (SP-10),
 * with its tag and the pingback URL. A task is claimed before it is posted and keeps its unique key,
 * so a job that runs twice never posts it twice (SP-08). Status codes per section 4.5.
 */
export async function submitDue(ctx: PipelineContext): Promise<SubmitSummary> {
  const summary: SubmitSummary = { posted: 0, backedOff: 0, failed: 0, unknown: 0, paused: false };
  if (!ctx.dataforseo || !ctx.pingbackUrl) {
    return { ...summary, skipped: 'DataForSEO or the pingback URL is not configured' };
  }
  if (await submissionsPaused(ctx.db)) return { ...summary, paused: true };

  for (const queue of QUEUE_ORDER) {
    for (const engine of ENGINES) {
      for (let batch = 0; batch < MAX_BATCHES; batch++) {
        const claimed = await claimTasks(ctx.db, { engine, queue, limit: POST_BATCH, now: ctx.now() });
        if (claimed.length === 0) break;
        const outcome = await postBatch(ctx, engine, queue, claimed);
        summary.posted += outcome.posted;
        summary.backedOff += outcome.backedOff;
        summary.failed += outcome.failed;
        summary.unknown += outcome.unknown;
        if (outcome.paused) return { ...summary, paused: true };
        if (claimed.length < POST_BATCH) break;
      }
    }
  }
  return summary;
}

interface BatchOutcome {
  readonly posted: number;
  readonly backedOff: number;
  readonly failed: number;
  readonly unknown: number;
  readonly paused: boolean;
}

const NOTHING: BatchOutcome = { posted: 0, backedOff: 0, failed: 0, unknown: 0, paused: false };

async function postBatch(
  ctx: PipelineContext,
  engine: Engine,
  queue: PostQueue,
  claimed: readonly PostableTask[],
): Promise<BatchOutcome> {
  const client = ctx.dataforseo;
  if (!client) throw new Error('DataForSEO is not configured');
  const adapter = adapterFor('dataforseo', engine);
  const byTag = new Map<string, PostableTask>();
  const bodies = claimed.map((task) => {
    const tag = tagFor(task.id, engine, task.run_index);
    byTag.set(tag, task);
    return adapter.taskBody(
      {
        engine,
        prompt_text: task.prompt_text,
        location_code: task.location_code,
        language_code: task.language_code,
        device: task.device,
      },
      { queue, tag, pingbackUrl: ctx.pingbackUrl ?? undefined },
    );
  });

  let results: readonly DfsTask[];
  try {
    results = await client.postTasks(engine, bodies);
  } catch (error) {
    return refusedCall(ctx, engine, claimed, error);
  }

  const now = ctx.now();
  const posted: PostedTask[] = [];
  const backOff: string[] = [];
  const failures = new Map<string, { code: number | null; message: string; ids: string[] }>();
  let pause: Pause | null = null;
  const held: string[] = [];

  for (const result of results) {
    const tag = typeof result.data?.tag === 'string' ? result.data.tag : '';
    const task = byTag.get(tag);
    if (!task) continue;
    byTag.delete(tag);
    const code = typeof result.status_code === 'number' ? result.status_code : null;
    const message = typeof result.status_message === 'string' ? result.status_message : null;
    switch (statusAction(code)) {
      case 'continue':
        if (typeof result.id === 'string' && result.id !== '') {
          posted.push({
            taskId: task.id,
            providerTaskId: result.id,
            statusCode: code ?? STATUS.TASK_CREATED,
            statusMessage: message,
            costMicros: costOf(result, queue, engine),
          });
        }
        // Created without an id: its pingback or the error log finds it by tag.
        break;
      case 'back_off':
        backOff.push(task.id);
        break;
      case 'pause':
        pause = { kind: 'payment_required', code: code ?? STATUS.PAYMENT_REQUIRED, message: message ?? '' };
        held.push(task.id);
        break;
      case 'ip_blocked':
        pause = { kind: 'ip_not_allowed', code: code ?? STATUS.IP_NOT_WHITELISTED, message: message ?? '' };
        held.push(task.id);
        break;
      default: {
        const key = `${code ?? ''}|${message ?? ''}`;
        const failure = failures.get(key) ?? {
          code,
          message: message ?? `DataForSEO refused the task (${code ?? 'no status'}).`,
          ids: [],
        };
        failure.ids.push(task.id);
        failures.set(key, failure);
      }
    }
  }

  await markPosted(ctx.db, posted, now);
  await returnToPending(ctx.db, backOff, {
    notBefore: nextHour(now),
    statusCode: STATUS.DUPLICATE_TASK_LIMIT,
    statusMessage: 'Hourly duplicate-task limit: posted again next hour.',
  });
  let failed = 0;
  for (const failure of failures.values()) {
    await failTasks(ctx.db, failure.ids, { code: failure.code, message: failure.message }, now);
    failed += failure.ids.length;
  }
  // Tasks the answer did not mention may or may not exist: left `posting` for their tag to match.
  const unknown = byTag.size;
  if (unknown > 0) ctx.log.warn(`submit: ${unknown} ${engine} tasks missing from DataForSEO's answer`);
  if (pause) {
    await returnToPending(ctx.db, held, { statusCode: pause.code, statusMessage: pause.message });
    await pauseFor(ctx, pause, now);
  }
  return { posted: posted.length, backedOff: backOff.length, failed, unknown, paused: pause !== null };
}

export interface Pause {
  readonly kind: 'payment_required' | 'ip_not_allowed';
  readonly code: number;
  readonly message: string;
}

/** A call refused as a whole: nothing was created, except when the outcome is unknown. */
async function refusedCall(
  ctx: PipelineContext,
  engine: Engine,
  claimed: readonly PostableTask[],
  error: unknown,
): Promise<BatchOutcome> {
  const ids = claimed.map((task) => task.id);
  const now = ctx.now();
  if (error instanceof DataForSeoError && error.outcomeUnknown) {
    // The call may have created (and charged for) the tasks: never post them again blindly. They
    // stay `posting`; a pingback or the error log adopts them by tag, or they fail after 2 hours.
    ctx.log.warn(
      `submit: no answer to the ${engine} post of ${ids.length} tasks; waiting for their pingbacks`,
    );
    return { ...NOTHING, unknown: ids.length };
  }
  const code = error instanceof DataForSeoError ? error.statusCode : undefined;
  switch (statusAction(code)) {
    case 'pause':
    case 'ip_blocked': {
      const kind = statusAction(code) === 'pause' ? 'payment_required' : 'ip_not_allowed';
      const message = error instanceof Error ? error.message : String(error);
      await returnToPending(ctx.db, ids, { statusCode: code ?? null, statusMessage: message });
      await pauseFor(ctx, { kind, code: code ?? 0, message }, now);
      return { ...NOTHING, paused: true };
    }
    case 'back_off':
      await returnToPending(ctx.db, ids, {
        notBefore: nextHour(now),
        statusCode: STATUS.DUPLICATE_TASK_LIMIT,
        statusMessage: 'Hourly duplicate-task limit: posted again next hour.',
      });
      return { ...NOTHING, backedOff: ids.length };
    default:
      // A refused login, a rate limit or a server error: post them in a later run. The job fails, so
      // Sentry hears of it.
      await returnToPending(ctx.db, ids, {});
      throw error;
  }
}

/**
 * Pauses every submission and alerts the founders (40200, 40210, 40207). New audits are blocked
 * while paused (`collection_paused`); a founder resumes from /admin once the balance or the
 * allow-list is fixed.
 */
export async function pauseFor(ctx: PipelineContext, pause: Pause, now: Date): Promise<void> {
  await pauseSubmissions(ctx.db, { code: pause.code, message: pause.message }, now);
  const message =
    pause.kind === 'payment_required'
      ? `DataForSEO refused tasks for lack of funds (${pause.code}): submissions are paused until resumed in /admin.`
      : `DataForSEO refused this server's IP address (${pause.code}): fix the allow-list, then resume in /admin.`;
  const alert = await raiseAlert(ctx.db, { kind: pause.kind, message, details: { code: pause.code } }, now);
  if (alert.isNew) ctx.notify({ id: alert.id, kind: pause.kind, subject: '', message });
}

/** What DataForSEO charged for the task; the list price when its answer did not say (S04-02). */
export function costOf(result: DfsTask, queue: ProviderQueue, engine: Engine): number {
  return typeof result.cost === 'number' && Number.isFinite(result.cost) && result.cost >= 0
    ? microsFromDollars(result.cost)
    : PRICE_MICROS[queue][engine];
}

/** The start of the next UTC hour, when DataForSEO's hourly duplicate-task count starts again. */
export function nextHour(now: Date): Date {
  const next = new Date(now);
  next.setUTCMinutes(0, 0, 0);
  next.setUTCHours(next.getUTCHours() + 1);
  return next;
}
