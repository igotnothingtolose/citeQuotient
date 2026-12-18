import { cacheKey, promptForKey, uniqueKey, type AnswerRequest } from '@cq/adapters';
import { splitAnswerCosts } from './answers';
import { refreshChecks } from './checks';
import { atomic, iso, type Db } from './db';

/**
 * One run a project needs: one engine, one run index, for a check (tracking, step 08) or an audit
 * (step 10). Identical runs from any projects in the same UTC hour share one task (SP-16).
 */
export interface RunRequest {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly promptVersionId: string;
  /** Exactly one of `checkId` and `auditId`. */
  readonly checkId?: string;
  readonly auditId?: string;
  readonly runIndex: number;
  /** `standard` for tracking checks, `priority` for audits (section 4.3). */
  readonly queue: 'standard' | 'priority';
  readonly request: AnswerRequest;
  /** When the run is asked for: its UTC hour is part of the cache key. */
  readonly at: Date;
  /** Not posted before this time, so a project's runs spread within the hour (section 4.6). */
  readonly notBefore?: Date;
}

export interface LinkedRun {
  readonly linkId: string;
  readonly taskId: string;
  /** True when this request created the task; false when it joined a shared unit or was re-sent. */
  readonly newTask: boolean;
  /** Set when the shared unit already had its answer: the run is answered at once. */
  readonly answerId: string | null;
}

interface UnitTask {
  readonly id: string;
  readonly state: 'pending' | 'posting' | 'posted' | 'collected' | 'failed';
  readonly queue: 'standard' | 'priority' | 'live';
}

/** The shared unit's current task: its latest attempt (attempt 2 after a 40101 retry). */
async function currentTask(db: Db, cache: string, runIndex: number): Promise<UnitTask | undefined> {
  const [task] = await db<UnitTask[]>`
    select id, state, queue from public.tasks
    where cache_key = ${cache} and run_index = ${runIndex}
    order by attempt desc
    limit 1
    for update`;
  return task;
}

/**
 * Links each run to the task of its shared unit, creating the task only when the unit has none
 * (sections 4.3 and 4.6). A unit already posted or answered in that hour is linked instead of
 * posted again; an answered one answers the run at once. Re-sending the same runs changes nothing:
 * the unique key admits one task per unit and attempt, and a check or audit one link per run.
 */
export async function requestRuns(db: Db, runs: readonly RunRequest[], now: Date): Promise<LinkedRun[]> {
  if (runs.length === 0) return [];
  const linked: LinkedRun[] = [];
  await atomic(db, async (tx) => {
    for (const run of runs) linked.push(await requestRun(tx, run, now));
  });
  return linked;
}

async function requestRun(tx: Db, run: RunRequest, now: Date): Promise<LinkedRun> {
  if ((run.checkId === undefined) === (run.auditId === undefined)) {
    throw new RangeError('a run belongs to exactly one check or audit');
  }
  const request: AnswerRequest = { ...run.request, prompt_text: promptForKey(run.request.prompt_text) };
  const cache = cacheKey(request, run.at);

  let task = await currentTask(tx, cache, run.runIndex);
  let newTask = false;
  if (!task) {
    const [created] = await tx<UnitTask[]>`
      insert into public.tasks (unique_key, engine, queue, run_index, cache_key, prompt_text, location_code,
                                language_code, device, not_before)
      values (${uniqueKey(cache, run.runIndex)}, ${request.engine}, ${run.queue}, ${run.runIndex}, ${cache},
              ${request.prompt_text}, ${request.location_code}, ${request.language_code}, ${request.device},
              ${run.notBefore ? iso(run.notBefore) : null})
      on conflict (unique_key) do nothing
      returning id, state, queue`;
    // Another request may have created it a moment earlier; then it is shared like any other.
    task = created ?? (await currentTask(tx, cache, run.runIndex));
    newTask = created !== undefined;
    if (!task) throw new Error('the shared task was neither created nor found');
  } else if (task.state === 'pending' && run.queue === 'priority' && task.queue === 'standard') {
    // An audit joins a unit still waiting on the standard queue: it cannot wait for it.
    await tx`update public.tasks set queue = 'priority', not_before = null where id = ${task.id}`;
  }

  const [link] = await tx<{ id: string }[]>`
    insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, audit_id, engine,
                                     run_index, cache_key, task_id)
    values (${run.workspaceId}, ${run.projectId}, ${run.promptVersionId}, ${run.checkId ?? null},
            ${run.auditId ?? null}, ${request.engine}, ${run.runIndex}, ${cache}, ${task.id})
    on conflict do nothing
    returning id`;
  if (!link) {
    // The same run was asked for before: return its link as it stands.
    const [existing] = await tx<{ id: string; task_id: string; answer_id: string | null }[]>`
      select id, task_id, answer_id from public.answer_links
      where engine = ${request.engine} and run_index = ${run.runIndex}
        and prompt_version_id = ${run.promptVersionId}
        and ${run.checkId ? tx`check_id = ${run.checkId}` : tx`audit_id = ${run.auditId ?? null}`}`;
    if (!existing) throw new Error('the run is neither linked nor found');
    return { linkId: existing.id, taskId: existing.task_id, newTask: false, answerId: existing.answer_id };
  }

  let answerId: string | null = null;
  if (task.state === 'collected') {
    const [answer] = await tx<{ id: string }[]>`select id from public.answers where task_id = ${task.id}`;
    if (answer) {
      await tx`update public.answer_links set answer_id = ${answer.id}, answered_at = ${iso(now)} where id = ${link.id}`;
      await splitAnswerCosts(tx, [answer.id]);
      answerId = answer.id;
    }
  }
  if (run.checkId && (answerId !== null || task.state === 'failed'))
    await refreshChecks(tx, [run.checkId], now);
  return { linkId: link.id, taskId: task.id, newTask, answerId };
}
