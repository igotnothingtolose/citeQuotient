import type { Engine, Provider, ProviderQueue } from '@cq/core';
import { refreshChecks } from './checks';
import { HOUR_MS, MINUTE_MS, atomic, iso, type Db } from './db';

/** A task as the submit worker posts it. */
export interface PostableTask {
  readonly id: string;
  readonly engine: Engine;
  readonly queue: ProviderQueue;
  readonly run_index: number;
  readonly attempt: number;
  readonly prompt_text: string;
  readonly location_code: number;
  readonly language_code: string;
  readonly device: 'desktop' | 'mobile';
}

const POSTABLE = 'id, engine, queue, run_index, attempt, prompt_text, location_code, language_code, device';

/**
 * Claims up to `limit` due tasks of one engine and queue for one task_post call (SP-10): they move
 * to `posting`, so no other worker claims them. Skips rows another worker holds.
 */
export async function claimTasks(
  db: Db,
  options: {
    readonly engine: Engine;
    readonly queue: ProviderQueue;
    readonly limit?: number;
    readonly now: Date;
  },
): Promise<PostableTask[]> {
  const { engine, queue, limit = 100, now } = options;
  const rows = await db<PostableTask[]>`
    with picked as (
      select id from public.tasks
      where state = 'pending' and engine = ${engine} and queue = ${queue}
        and (not_before is null or not_before <= ${iso(now)})
      order by created_at, id
      limit ${limit}
      for update skip locked
    )
    update public.tasks t
    set state = 'posting', claimed_at = ${iso(now)}, post_attempts = t.post_attempts + 1
    from picked
    where t.id = picked.id
    returning ${db.unsafe(
      POSTABLE.split(', ')
        .map((column) => `t.${column}`)
        .join(', '),
    )}`;
  return [...rows];
}

/** One task DataForSEO accepted (20100), with what the post charged for it. */
export interface PostedTask {
  readonly taskId: string;
  readonly providerTaskId: string;
  readonly statusCode: number;
  readonly statusMessage: string | null;
  readonly costMicros: number;
}

/** All the tasks of one post in one statement: an audit waits for four posts of 60 (step 10). */
export async function markPosted(db: Db, posted: readonly PostedTask[], now: Date): Promise<void> {
  if (posted.length === 0) return;
  const rows = posted.map((task) => ({
    id: task.taskId,
    provider_task_id: task.providerTaskId,
    status_code: task.statusCode,
    status_message: task.statusMessage,
    cost_micros: task.costMicros,
  }));
  await db`
    update public.tasks t
    set state = 'posted', provider_task_id = p.provider_task_id, posted_at = ${iso(now)},
        status_code = p.status_code, status_message = p.status_message, cost_micros = p.cost_micros
    from jsonb_to_recordset(${db.json(rows)}) as p(
      id uuid, provider_task_id text, status_code integer, status_message text, cost_micros bigint)
    where t.id = p.id and t.state = 'posting'`;
}

/**
 * Puts claimed tasks back to be posted later: at `notBefore` after a 40205 back-off, or as soon
 * as submissions resume after a pause (40200, 40210, 40207) or a refused call.
 */
export async function returnToPending(
  db: Db,
  taskIds: readonly string[],
  options: {
    readonly notBefore?: Date | null;
    readonly statusCode?: number | null;
    readonly statusMessage?: string | null;
  },
): Promise<void> {
  if (taskIds.length === 0) return;
  await db`
    update public.tasks
    set state = 'pending', claimed_at = null, not_before = ${options.notBefore ? iso(options.notBefore) : null},
        status_code = coalesce(${options.statusCode ?? null}::int, status_code),
        status_message = coalesce(${options.statusMessage ?? null}::text, status_message)
    where id = any(${db.array([...taskIds])}::uuid[]) and state in ('pending', 'posting')`;
}

/**
 * Ends tasks without an answer: refused when posted, or never reported back. Their runs count as
 * returned in a handled status, so a check can still complete (section 4.9).
 */
export async function failTasks(
  db: Db,
  taskIds: readonly string[],
  status: { readonly code: number | null; readonly message: string },
  now: Date,
): Promise<void> {
  if (taskIds.length === 0) return;
  await atomic(db, async (tx) => {
    await tx`
      update public.tasks
      set state = 'failed', status_code = coalesce(${status.code}::int, status_code), status_message = ${status.message}
      where id = any(${tx.array([...taskIds])}::uuid[]) and state not in ('collected', 'failed')`;
    const checks = await tx<{ check_id: string }[]>`
      select distinct check_id from public.answer_links
      where task_id = any(${tx.array([...taskIds])}::uuid[]) and check_id is not null`;
    await refreshChecks(
      tx,
      checks.map((row) => row.check_id),
      now,
    );
  });
}

/** How long tasks wait before the sweeper or the clean-up steps in (section 4.4). */
export const SWEEP = {
  /** A posted task with no pingback after this long is fetched by id. */
  noPingbackMinutes: 15,
  /** A task whose pingback came but was not collected after this long is fetched again. */
  uncollectedMinutes: 30,
  /** No task is fetched by the sweeper more often than this. */
  refetchMinutes: 10,
  /** A post whose outcome was unknown and that DataForSEO never reported fails after this long. */
  unknownPostHours: 2,
  /** A posted task DataForSEO never returned fails after this long; its check closed long before. */
  neverReturnedHours: 48,
} as const;

export interface SweepTarget {
  readonly id: string;
  readonly provider_task_id: string;
  readonly engine: Engine;
}

/** Posted tasks to fetch by id because their pingback never came or was not collected (SP-11). */
export async function tasksToSweep(db: Db, now: Date, limit = 500): Promise<SweepTarget[]> {
  const ago = (minutes: number) => iso(new Date(now.getTime() - minutes * MINUTE_MS));
  const rows = await db<SweepTarget[]>`
    select id, provider_task_id, engine from public.tasks
    where state = 'posted' and provider_task_id is not null
      and ((pingback_at is null and posted_at < ${ago(SWEEP.noPingbackMinutes)})
        or pingback_at < ${ago(SWEEP.uncollectedMinutes)})
      and (fetched_at is null or fetched_at < ${ago(SWEEP.refetchMinutes)})
    order by posted_at
    limit ${limit}`;
  return [...rows];
}

/**
 * Fails the tasks nothing more can be learned about: a post whose outcome was unknown and that no
 * pingback, sweep or error log matched within 2 hours, and posted tasks never returned in 48.
 */
export async function failStuckTasks(db: Db, now: Date): Promise<number> {
  const unknown = await db<{ id: string }[]>`
    select id from public.tasks
    where state = 'posting' and claimed_at < ${iso(new Date(now.getTime() - SWEEP.unknownPostHours * HOUR_MS))}`;
  const lost = await db<{ id: string }[]>`
    select id from public.tasks
    where state = 'posted' and posted_at < ${iso(new Date(now.getTime() - SWEEP.neverReturnedHours * HOUR_MS))}`;
  await failTasks(
    db,
    unknown.map((row) => row.id),
    { code: null, message: 'The post got no answer and DataForSEO never reported the task.' },
    now,
  );
  await failTasks(
    db,
    lost.map((row) => row.id),
    { code: null, message: 'DataForSEO never returned the task.' },
    now,
  );
  return unknown.length + lost.length;
}

/** The task a collect job fetches, with what storing its answer needs. */
export interface CollectTarget extends PostableTask {
  readonly provider: Provider;
  readonly provider_task_id: string | null;
  readonly state: 'pending' | 'posting' | 'posted' | 'collected' | 'failed';
  readonly cache_key: string;
  readonly cost_micros: number;
  readonly posted_at: string | null;
  /** When an audit asked for the same answer again in Live mode (step 10); null for other tasks. */
  readonly live_at: string | null;
}

/** The columns of a `CollectTarget`. */
export const COLLECT_TARGET = `${POSTABLE}, provider, provider_task_id, state, cache_key, cost_micros::float8 as cost_micros, posted_at, live_at`;

export type FoundTask =
  | { readonly found: 'ours'; readonly task: CollectTarget }
  /** No task of ours has this id or tag, such as step 02's leftover test pingbacks: skipped. */
  | { readonly found: 'unknown' }
  /** Our task already has another DataForSEO id: a second post of the same task, not collected. */
  | { readonly found: 'duplicate'; readonly task: CollectTarget };

/**
 * Finds the task a pingback or sweep names: by DataForSEO's id, or by our id in the tag when the
 * post's answer was lost and the id was never stored, which it then stores (section 4.3).
 */
export async function findTask(
  db: Db,
  ids: { readonly provider: Provider; readonly providerTaskId: string; readonly ourTaskId: string | null },
): Promise<FoundTask> {
  const [byProvider] = await db<CollectTarget[]>`
    select ${db.unsafe(COLLECT_TARGET)} from public.tasks
    where provider = ${ids.provider} and provider_task_id = ${ids.providerTaskId}`;
  if (byProvider) return { found: 'ours', task: byProvider };
  if (!ids.ourTaskId) return { found: 'unknown' };
  const [byTag] = await db<CollectTarget[]>`
    select ${db.unsafe(COLLECT_TARGET)} from public.tasks where id = ${ids.ourTaskId}`;
  if (!byTag) return { found: 'unknown' };
  if (byTag.provider_task_id !== null) return { found: 'duplicate', task: byTag };
  const [adopted] = await db<CollectTarget[]>`
    update public.tasks
    set provider_task_id = ${ids.providerTaskId},
        state = case when state = 'posting' then 'posted'::public.task_state else state end,
        posted_at = coalesce(posted_at, claimed_at)
    where id = ${byTag.id} and provider_task_id is null
    returning ${db.unsafe(COLLECT_TARGET)}`;
  return adopted ? { found: 'ours', task: adopted } : { found: 'unknown' };
}

/** Notes the first pingback for a task, for the sweeper and the timing figures. */
export async function recordPingback(db: Db, taskId: string, at: Date): Promise<void> {
  await db`update public.tasks set pingback_at = coalesce(pingback_at, ${iso(at)}) where id = ${taskId}`;
}

/** Notes a task_get call: when, and how many so far. */
export async function recordFetch(db: Db, taskId: string, at: Date): Promise<void> {
  await db`update public.tasks set fetched_at = ${iso(at)}, fetch_count = fetch_count + 1 where id = ${taskId}`;
}

export interface KnownTask extends SweepTarget {
  readonly state: CollectTarget['state'];
}

/**
 * Of the DataForSEO ids given, those that are tasks of ours, with their state: the error-log
 * recovery fetches the ones still `posted` (SP-11).
 */
export async function tasksByProviderIds(
  db: Db,
  provider: Provider,
  providerTaskIds: readonly string[],
): Promise<KnownTask[]> {
  if (providerTaskIds.length === 0) return [];
  const rows = await db<KnownTask[]>`
    select id, provider_task_id, engine, state from public.tasks
    where provider = ${provider} and provider_task_id = any(${db.array([...providerTaskIds])}::text[])`;
  return [...rows];
}
