/**
 * Posting a plan and collecting its answers, as `run_test.py post` and `fetch` do: the only
 * commands that touch DataForSEO. Posting shows the task count, the cost and the balance and asks
 * for a typed "yes" first; collecting is free.
 */
import { ENGINES, isEngine, type Engine } from '@cq/core';
import type { ApiTask, DataForSeoApi } from './api';
import { dollars, OK, PENDING_CODES, TASK_CREATED } from './engines';
import { costUnits, postCalls, tagOf, type PlannedTask } from './plan';
import type { TaskRecord } from './report';
import { answerFile, pyTimestamp, type RunFolder } from './runs';

export interface Clock {
  readonly now: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
}

export const systemClock: Clock = {
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** Runs `fn` over the items, at most `limit` at a time. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function planSummary(plan: readonly PlannedTask[]): string[] {
  const perEngine = ENGINES.map((engine) => `${engine} ${plan.filter((t) => t.engine === engine).length}`);
  const prompts = new Set(plan.map((t) => t.promptId)).size;
  return [
    `${plan.length} tasks: ${prompts} prompts; ${perEngine.join(', ')}; ${postCalls(plan).length} task_post calls`,
    `Estimated cost: ${dollars(costUnits(plan))}`,
  ];
}

export interface PostOptions {
  readonly sandbox: boolean;
  readonly yes: boolean;
  /** Post only the planned tasks that have no pending or collected task yet, after a failed post. */
  readonly resume: boolean;
  /** Send every task_post call at the same moment, as an audit does (the timing test). */
  readonly parallel?: boolean;
}

export interface PostDeps {
  readonly api: Pick<DataForSeoApi, 'post' | 'balance'>;
  readonly folder: RunFolder;
  readonly confirm: (question: string) => Promise<boolean>;
  readonly log: (line: string) => void;
  readonly clock: Clock;
}

const recordFor = (
  planned: PlannedTask,
  task: ApiTask | undefined,
  submittedAt: Date,
  postedAt: Date,
): TaskRecord => {
  const ok = task?.status_code === TASK_CREATED;
  return {
    task_id: task?.id ?? null,
    prompt_id: planned.promptId,
    surface: planned.engine,
    run: planned.run,
    status: ok ? 'pending' : 'post_error',
    message: task ? (task.status_message ?? '') : 'no task in the response',
    cost: task?.cost ?? 0,
    posted_at: pyTimestamp(postedAt),
    queue: planned.queue,
    submitted_at: submittedAt.toISOString(),
  };
};

/** Posts the plan, engine by engine in calls of up to 100, saving tasks.json after every call. */
export async function postPlan(
  plan: readonly PlannedTask[],
  deps: PostDeps,
  options: PostOptions,
): Promise<TaskRecord[]> {
  const { api, folder, confirm, log, clock } = deps;
  const existing = folder.loadTasks();
  if (existing.length > 0 && !options.resume) {
    throw new Error(
      `${folder.tasksPath} already has ${existing.length} tasks. Run fetch to collect them, or post with --resume to post only the tasks a failed post left out.`,
    );
  }
  const live = new Set(
    existing
      .filter((t) => t.status !== 'post_error')
      .map((t) => tagOf(t.prompt_id, t.surface as Engine, t.run)),
  );
  const todo = plan.filter((t) => !live.has(tagOf(t.promptId, t.engine, t.run)));
  if (todo.length === 0) {
    log('Every planned task is already posted. Next: fetch.');
    return existing;
  }

  for (const line of planSummary(todo)) log(line);
  const estimate = costUnits(todo) / 10_000;
  const balance = await api.balance();
  if (balance === undefined)
    log('Current balance: unknown (DataForSEO did not say); check it in the dashboard.');
  else {
    log(`Current balance: $${balance.toFixed(2)}`);
    if (!options.sandbox && balance < estimate) {
      throw new Error('The balance is lower than the estimated cost. Nothing was posted.');
    }
  }
  if (options.sandbox) log('Sandbox: dummy answers, no charge.');
  else if (!options.yes && !(await confirm(`Type yes to post these ${todo.length} tasks: `))) {
    throw new Error('Cancelled. Nothing was posted.');
  }

  const redone = new Set(todo.map((t) => tagOf(t.promptId, t.engine, t.run)));
  const tasks = existing.filter((t) => !redone.has(tagOf(t.prompt_id, t.surface as Engine, t.run)));
  const postCall = async (call: { engine: Engine; tasks: PlannedTask[] }) => {
    const submittedAt = clock.now();
    const returned = await api.post(
      call.engine,
      call.tasks.map((t) => t.body),
    );
    const postedAt = clock.now();
    const byTag = new Map<string, ApiTask>();
    for (const task of returned) {
      const tag = task.data?.tag;
      if (typeof tag === 'string') byTag.set(tag, task);
    }
    return call.tasks.map((planned) =>
      recordFor(
        planned,
        byTag.get(tagOf(planned.promptId, planned.engine, planned.run)),
        submittedAt,
        postedAt,
      ),
    );
  };
  const keep = (engine: Engine, records: readonly TaskRecord[]) => {
    for (const record of records) {
      if (record.status === 'post_error') {
        log(`  ! ${tagOf(record.prompt_id, engine, record.run)}: ${String(record.message)}`);
      }
      tasks.push(record);
    }
    folder.saveTasks(tasks);
    log(`  posted ${records.length} ${engine} tasks`);
  };

  const calls = postCalls(todo);
  let sent = 0;
  let failure: unknown;
  if (options.parallel) {
    // All calls at the same moment, as an audit submits them (the timing test).
    const settled = await Promise.allSettled(calls.map(postCall));
    settled.forEach((result, index) => {
      const call = calls[index];
      if (!call) return;
      if (result.status === 'fulfilled') {
        keep(call.engine, result.value);
        sent += call.tasks.length;
      } else {
        failure ??= result.reason;
      }
    });
  } else {
    for (const call of calls) {
      try {
        keep(call.engine, await postCall(call));
        sent += call.tasks.length;
      } catch (error) {
        failure = error;
        break;
      }
    }
  }
  if (failure !== undefined) {
    throw new Error(
      `${failure instanceof Error ? failure.message : 'task_post failed.'} ${sent} of ${todo.length} tasks were posted ` +
        `and saved in tasks.json. Check the tasks list in the DataForSEO dashboard, then run post with --resume ` +
        `to post the other ${todo.length - sent}.`,
      { cause: failure },
    );
  }
  const charged = tasks.reduce((sum, t) => sum + (t.cost ?? 0), 0);
  log(
    `Posted ${tasks.filter((t) => t.status === 'pending').length} tasks. Charged so far: $${charged.toFixed(4)}`,
  );
  return tasks;
}

export interface CollectOptions {
  readonly pollSeconds: number;
  readonly maxWaitMinutes: number;
}

export interface CollectDeps {
  readonly api: Pick<DataForSeoApi, 'get'>;
  readonly folder: RunFolder;
  readonly log: (line: string) => void;
  readonly clock: Clock;
}

/** Fetches one task; returns true once it is collected or has failed for good. */
export async function fetchTask(task: TaskRecord, deps: CollectDeps): Promise<boolean> {
  if (!task.task_id || !isEngine(task.surface)) return false;
  let answer: ApiTask;
  try {
    answer = await deps.api.get(task.surface, task.task_id);
  } catch (error) {
    deps.log(
      `  ! ${task.prompt_id} ${task.surface} r${task.run}: ${error instanceof Error ? error.message : 'fetch failed'}`,
    );
    return false;
  }
  const code = answer.status_code ?? 0;
  if (code === OK) {
    const file = answerFile(task.prompt_id, task.surface, task.run);
    deps.folder.writeAnswer(file, answer);
    Object.assign(task, { status: 'done', file, fetched_at: pyTimestamp(deps.clock.now()) });
    return true;
  }
  if (!PENDING_CODES.has(code)) {
    Object.assign(task, {
      status: 'error',
      message: `${code} ${answer.status_message ?? ''}`,
      fetched_at: pyTimestamp(deps.clock.now()),
    });
    return true;
  }
  return false;
}

/** Polls the pending tasks until all are collected or failed, or the wait runs out. */
export async function collectAnswers(deps: CollectDeps, options: CollectOptions): Promise<TaskRecord[]> {
  const { folder, log, clock } = deps;
  const tasks = folder.loadTasks();
  if (tasks.length === 0) throw new Error(`No tasks in ${folder.tasksPath}. Post first.`);
  const deadline = clock.now().getTime() + options.maxWaitMinutes * 60_000;
  for (;;) {
    const pending = tasks.filter((t) => t.status === 'pending');
    log(`Checking ${pending.length} waiting tasks...`);
    await mapLimit(pending, 8, (task) => fetchTask(task, deps));
    folder.saveTasks(tasks);
    const count = (status: string) => tasks.filter((t) => t.status === status).length;
    log(
      `[${clock.now().toISOString().slice(11, 19)}] done ${count('done')}  waiting ${count('pending')}  errors ${count('error') + count('post_error')}`,
    );
    if (count('pending') === 0) {
      log('All tasks collected or failed. Next: report.');
      break;
    }
    if (clock.now().getTime() > deadline) {
      log("Stopped waiting. Run fetch again later to collect the rest (it's free).");
      break;
    }
    await clock.sleep(options.pollSeconds * 1000);
  }
  return tasks;
}

/** Tasks per engine and status, for a quick look at a run. */
export function statusLines(tasks: readonly TaskRecord[]): string[] {
  return ENGINES.map((engine) => {
    const own = tasks.filter((t) => t.surface === engine);
    const statuses = [...new Set(own.map((t) => t.status))].map(
      (status) => `${status} ${own.filter((t) => t.status === status).length}`,
    );
    return `  ${engine.padEnd(12)} ${own.length} tasks: ${statuses.join(', ') || 'none'}`;
  });
}
