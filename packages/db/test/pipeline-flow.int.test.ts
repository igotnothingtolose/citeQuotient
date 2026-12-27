import { randomUUID } from 'node:crypto';
import { cacheKey, type ParsedAnswer } from '@cq/adapters';
import { ENGINES, type Engine } from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  claimTasks,
  closeStaleChecks,
  engineOutcomesSince,
  failStuckTasks,
  failTasks,
  findTask,
  markPosted,
  openCheck,
  raiseAlert,
  recordDeadLetter,
  requestRuns,
  resolveAlertsExcept,
  retryAfterSearchError,
  spendSince,
  storeAnswer,
  tasksToSweep,
  type CollectTarget,
  type RunRequest,
} from '../src/pipeline';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  fillAudit,
  fillWorkspace,
  inRolledBackTransaction,
  type Tx,
} from './support';

// The collection pipeline's database steps (step 04 sections 4.3 to 4.9), on the service
// connection as the workers run them. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const NOW = new Date('2026-12-15T09:10:00Z');
const PROMPT = 'best crm for small business in india';
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

async function project(tx: Tx, name: string) {
  const user = await createUser(tx, name);
  const ws = await createWorkspace(tx, user, 'agency', `${name} agency`);
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  const checkId = await openCheck(tx, {
    workspaceId: ws.id,
    projectId: rows.projectId,
    promptVersionId: rows.promptId,
    scheduledFor: NOW,
    runsExpected: 12,
  });
  return { user, workspaceId: ws.id, ...rows, checkId };
}

type Project = Awaited<ReturnType<typeof project>>;

/** Every run of one check: 4 engines x 3 runs, asked in India in English on desktop. */
function checkRuns(p: Project, overrides: Partial<RunRequest> = {}): RunRequest[] {
  return ENGINES.flatMap((engine) =>
    [1, 2, 3].map((runIndex) => ({
      workspaceId: p.workspaceId,
      projectId: p.projectId,
      promptVersionId: p.promptId,
      checkId: p.checkId,
      runIndex,
      queue: 'standard' as const,
      request: {
        engine,
        prompt_text: PROMPT,
        location_code: 2356,
        language_code: 'en',
        device: 'desktop' as const,
      },
      at: NOW,
      ...overrides,
    })),
  );
}

function parsed(engine: Engine, overrides: Partial<ParsedAnswer> = {}): ParsedAnswer {
  return {
    provider: 'dataforseo',
    engine,
    model_label: engine === 'chatgpt' ? 'gpt-6' : null,
    location_code: 2356,
    language_code: 'en',
    device: 'desktop',
    captured_at: NOW.toISOString(),
    prompt_text: PROMPT,
    status: 'ok',
    status_code: 20000,
    status_message: 'Ok.',
    markdown: 'Corvana and PipeLoop are popular CRMs in India.',
    citations: [
      { url: 'https://corvana.com/', domain: 'corvana.com', title: 'Corvana', kind: 'website', position: 1 },
    ],
    fanout_queries: engine === 'chatgpt' ? ['best crm india'] : [],
    provider_brand_entities: [],
    local_businesses: [],
    searched_domains: [],
    check_url: null,
    ...overrides,
  };
}

/** Posts every pending task of one engine, as the submit worker does. */
async function post(tx: Tx, engine: Engine, at = NOW) {
  const claimed = await claimTasks(tx, { engine, queue: 'standard', now: at });
  await markPosted(
    tx,
    claimed.map((task) => ({
      taskId: task.id,
      providerTaskId: randomUUID(),
      statusCode: 20100,
      statusMessage: 'Task Created.',
      costMicros: 1200,
    })),
    at,
  );
  return claimed;
}

async function target(tx: Tx, taskId: string): Promise<CollectTarget> {
  const [row] = await tx<
    { provider_task_id: string }[]
  >`select provider_task_id from public.tasks where id = ${taskId}`;
  const found = await findTask(tx, {
    provider: 'dataforseo',
    providerTaskId: row!.provider_task_id,
    ourTaskId: null,
  });
  if (found.found !== 'ours') throw new Error('task not found');
  return found.task;
}

const store = (tx: Tx, task: CollectTarget, at = NOW, overrides: Partial<ParsedAnswer> = {}) =>
  storeAnswer(tx, {
    task,
    parsed: parsed(task.engine, overrides),
    rawObjectKey: `raw/dataforseo/${task.engine}/2026/12/15/${task.provider_task_id}.json`,
    rawBytes: 2048,
    costMicros: task.cost_micros,
    now: at,
  });

describe('shared answers across customers (section 4.6)', () => {
  it('asks a prompt two workspaces track in the same hour once, with two independent sets of links', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      const b = await project(tx, 'bob');
      const first = await requestRuns(tx, checkRuns(a), NOW);
      const second = await requestRuns(tx, checkRuns(b), minutes(20));
      expect(first.every((run) => run.newTask)).toBe(true);
      expect(second.some((run) => run.newTask)).toBe(false);
      expect(second.map((run) => run.taskId)).toEqual(first.map((run) => run.taskId));

      const keys = ENGINES.map((engine) =>
        cacheKey(
          { engine, prompt_text: PROMPT, location_code: 2356, language_code: 'en', device: 'desktop' },
          NOW,
        ),
      );
      const [tasks] = await tx<{ count: number }[]>`
        select count(*)::int as count from public.tasks where cache_key = any(${tx.array(keys)}::text[])`;
      expect(tasks?.count).toBe(12);
      const links = await tx<{ workspace_id: string; count: number }[]>`
        select workspace_id, count(*)::int as count from public.answer_links
        where cache_key = any(${tx.array(keys)}::text[]) group by workspace_id order by workspace_id`;
      expect(links.map((row) => row.count)).toEqual([12, 12]);

      // Each person sees their own 12 links and nothing of the other's.
      for (const p of [a, b]) {
        const seen = await asUser(
          tx,
          p.user,
          (as) => as<{ workspace_id: string }[]>`
          select workspace_id from public.answer_links`,
        );
        expect(seen).toHaveLength(12);
        expect(new Set(seen.map((row) => row.workspace_id))).toEqual(new Set([p.workspaceId]));
      }
    });
  });

  it('never creates a second task or link when the same runs are asked for again (SP-08)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      const first = await requestRuns(tx, checkRuns(a), NOW);
      const again = await requestRuns(tx, checkRuns(a), minutes(5));
      expect(again.map((run) => run.linkId)).toEqual(first.map((run) => run.linkId));
      expect(again.some((run) => run.newTask)).toBe(false);
      const [count] = await tx<{ tasks: number; links: number }[]>`
        select (select count(*)::int from public.tasks where id = any(${tx.array(first.map((r) => r.taskId))}::uuid[])) as tasks,
               (select count(*)::int from public.answer_links where check_id = ${a.checkId}) as links`;
      expect(count).toEqual({ tasks: 12, links: 12 });
    });
  });

  it('keeps the hour in the key: the same prompt an hour later is a new task', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      const b = await project(tx, 'bob');
      const first = await requestRuns(tx, checkRuns(a), NOW);
      const later = await requestRuns(tx, checkRuns(b, { at: minutes(60) }), minutes(60));
      expect(later.every((run) => run.newTask)).toBe(true);
      expect(later[0]?.taskId).not.toBe(first[0]?.taskId);
    });
  });

  it('moves a waiting standard unit to the priority queue when an audit joins it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      const b = await project(tx, 'bob');
      const [run] = await requestRuns(tx, checkRuns(a).slice(0, 1), NOW);
      const { auditId, projectId } = await fillAudit(tx, b.workspaceId);
      const [prompt] = await tx<{ id: string }[]>`
        insert into public.prompts (workspace_id, project_id, text, intent, language, country, status)
        values (${b.workspaceId}, ${projectId}, 'best crm', 'discovery', 'en', 'IN', 'paused') returning id`;
      const audit = checkRuns(b, {
        checkId: undefined,
        auditId,
        projectId,
        promptVersionId: prompt!.id,
        queue: 'priority',
      }).slice(0, 1);
      const [joined] = await requestRuns(tx, audit, NOW);
      expect(joined?.taskId).toBe(run?.taskId);
      const [task] = await tx`select queue, not_before from public.tasks where id = ${run!.taskId}`;
      expect(task).toEqual({ queue: 'priority', not_before: null });
    });
  });
});

describe('posting and collecting (sections 4.3 to 4.5)', () => {
  it('claims each due task once, at most 100 per call', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      await requestRuns(tx, checkRuns(a), NOW);
      const claimed = await claimTasks(tx, { engine: 'gemini', queue: 'standard', now: NOW });
      expect(claimed.map((task) => task.run_index).sort()).toEqual([1, 2, 3]);
      expect(await claimTasks(tx, { engine: 'gemini', queue: 'standard', now: NOW })).toEqual([]);
      const [state] = await tx`select count(*)::int as posting from public.tasks
        where id = any(${tx.array(claimed.map((t) => t.id))}::uuid[]) and state = 'posting'`;
      expect(state).toEqual({ posting: 3 });
    });
  });

  it('waits for not_before: a project’s runs spread within the hour', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      await requestRuns(tx, checkRuns(a, { notBefore: minutes(30) }), NOW);
      expect(await claimTasks(tx, { engine: 'ai_mode', queue: 'standard', now: NOW })).toEqual([]);
      expect(await claimTasks(tx, { engine: 'ai_mode', queue: 'standard', now: minutes(30) })).toHaveLength(
        3,
      );
    });
  });

  it('gives an answer to every waiting link, splits its cost and counts the run in each check', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      const b = await project(tx, 'bob');
      await requestRuns(tx, checkRuns(a), NOW);
      await requestRuns(tx, checkRuns(b), NOW);
      const [posted] = await post(tx, 'chatgpt');
      const task = await target(tx, posted!.id);
      const stored = await store(tx, task, minutes(3));
      expect(stored.created).toBe(true);
      expect(stored.answered.map((link) => link.workspaceId).sort()).toEqual(
        [a.workspaceId, b.workspaceId].sort(),
      );

      const [answer] =
        await tx`select model_label, status, raw_object_key is not null as raw, cost_micros::int as cost
        from public.answers where id = ${stored.answerId}`;
      expect(answer).toEqual({ model_label: 'gpt-6', status: 'ok', raw: true, cost: 1200 });
      const usage = await tx<{ cost: number }[]>`
        select cost_micros::int as cost from public.usage_events where answer_id = ${stored.answerId} order by id`;
      expect(usage.map((row) => row.cost)).toEqual([600, 600]);
      const checks = await tx`select runs_returned, status from public.checks
        where id in (${a.checkId}, ${b.checkId}) order by id`;
      expect(checks).toEqual([
        { runs_returned: 1, status: 'open' },
        { runs_returned: 1, status: 'open' },
      ]);

      // A repeated pingback stores nothing new.
      const again = await store(tx, task, minutes(4));
      expect(again).toEqual({ answerId: stored.answerId, created: false, answered: [] });

      // A third project asking in the same hour is answered at once, and the cost is split again.
      const c = await project(tx, 'carol');
      const joined = await requestRuns(
        tx,
        checkRuns(c).filter((r) => r.request.engine === 'chatgpt'),
        minutes(10),
      );
      expect(joined.find((run) => run.taskId === task.id)?.answerId).toBe(stored.answerId);
      const resplit = await tx<{ cost: number }[]>`
        select cost_micros::int as cost from public.usage_events where answer_id = ${stored.answerId} order by id`;
      expect(resplit.map((row) => row.cost)).toEqual([400, 400, 400]);
    });
  });

  it('retries a search engine error (40101) once, moving the waiting links to the retry', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      await requestRuns(tx, checkRuns(a), NOW);
      const [posted] = await post(tx, 'ai_overview');
      const task = await target(tx, posted!.id);
      const retryId = await retryAfterSearchError(
        tx,
        task,
        { code: 40101, message: 'Search engine error.' },
        NOW,
      );
      expect(await retryAfterSearchError(tx, task, { code: 40101, message: 'again' }, NOW)).toBe(retryId);
      const rows =
        await tx`select attempt, state, retry_of from public.tasks where id in (${task.id}, ${retryId})
        order by attempt`;
      expect(rows).toEqual([
        { attempt: 1, state: 'failed', retry_of: null },
        { attempt: 2, state: 'pending', retry_of: task.id },
      ]);
      const [link] = await tx`select task_id from public.answer_links
        where check_id = ${a.checkId} and engine = 'ai_overview' and run_index = ${task.run_index}`;
      expect(link).toEqual({ task_id: retryId });
      const [check] = await tx`select runs_returned from public.checks where id = ${a.checkId}`;
      expect(check).toEqual({ runs_returned: 0 });
      // The retry is the unit's task now: a request in the same hour joins it.
      const b = await project(tx, 'bob');
      const joined = await requestRuns(tx, checkRuns(b), NOW);
      expect(joined.map((run) => run.taskId)).toContain(retryId);
      await expect(
        retryAfterSearchError(tx, { ...task, id: retryId, attempt: 2 }, { code: 40101, message: 'x' }, NOW),
      ).rejects.toThrow(RangeError);
    });
  });

  it('completes a check once every run has an answer or ended in a handled status (section 4.9)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      await requestRuns(tx, checkRuns(a), NOW);
      for (const engine of ['chatgpt', 'gemini', 'ai_mode'] as const) {
        for (const posted of await post(tx, engine)) await store(tx, await target(tx, posted.id), minutes(5));
      }
      const [noOverview, ...rest] = await post(tx, 'ai_overview');
      await store(tx, await target(tx, noOverview!.id), minutes(5), {
        status: 'no_ai_overview',
        markdown: '',
        citations: [],
      });
      let [check] = await tx`select runs_returned, status from public.checks where id = ${a.checkId}`;
      expect(check).toEqual({ runs_returned: 10, status: 'open' });
      await failTasks(
        tx,
        rest.map((task) => task.id),
        { code: 40501, message: 'Invalid field.' },
        minutes(6),
      );
      [check] = await tx`select runs_returned, status, closed_at from public.checks where id = ${a.checkId}`;
      expect(check).toEqual({ runs_returned: 12, status: 'complete', closed_at: minutes(6) });
    });
  });

  it('closes a check still missing runs 24 hours after posting as partial, with its run count', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      await requestRuns(tx, checkRuns(a), NOW);
      for (const posted of await post(tx, 'gemini')) await store(tx, await target(tx, posted.id), minutes(5));
      await tx`update public.checks set posted_at = ${NOW.toISOString()} where id = ${a.checkId}`;
      expect(await closeStaleChecks(tx, minutes(23 * 60))).toEqual([]);
      const closed = await closeStaleChecks(tx, minutes(24 * 60 + 1));
      expect(closed).toEqual([{ id: a.checkId, runs_returned: 3, runs_expected: 12 }]);
      // Closed checks stay closed, even when a late answer arrives.
      const [late] = await post(tx, 'chatgpt', minutes(24 * 60 + 2));
      await store(tx, await target(tx, late!.id), minutes(24 * 60 + 3));
      const [check] = await tx`select status, runs_returned from public.checks where id = ${a.checkId}`;
      expect(check).toEqual({ status: 'partial', runs_returned: 3 });
    });
  });
});

describe('recovery (section 4.4)', () => {
  it('sweeps posted tasks whose pingback never came or was never collected', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      await requestRuns(tx, checkRuns(a), NOW);
      const [silent, pinged, stale] = await post(tx, 'chatgpt');
      await tx`update public.tasks set pingback_at = ${minutes(10).toISOString()} where id = ${pinged!.id}`;
      await tx`update public.tasks set pingback_at = ${minutes(1).toISOString()} where id = ${stale!.id}`;
      expect((await tasksToSweep(tx, minutes(14))).map((t) => t.id)).toEqual([]);
      expect((await tasksToSweep(tx, minutes(16))).map((t) => t.id)).toEqual([silent!.id]);
      const later = (await tasksToSweep(tx, minutes(35))).map((t) => t.id).sort();
      expect(later).toEqual([silent!.id, stale!.id].sort());
      // Fetched a moment ago: left alone for 10 minutes.
      await tx`update public.tasks set fetched_at = ${minutes(30).toISOString()} where id = ${silent!.id}`;
      expect((await tasksToSweep(tx, minutes(35))).map((t) => t.id)).toEqual([stale!.id]);
    });
  });

  it('matches a task whose post got no answer by the tag, and skips tasks that are not ours', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      await requestRuns(tx, checkRuns(a), NOW);
      const [claimed] = await claimTasks(tx, { engine: 'gemini', queue: 'standard', now: NOW });
      const providerTaskId = randomUUID();
      const adopted = await findTask(tx, { provider: 'dataforseo', providerTaskId, ourTaskId: claimed!.id });
      expect(adopted).toMatchObject({
        found: 'ours',
        task: { id: claimed!.id, state: 'posted', provider_task_id: providerTaskId },
      });
      const duplicate = await findTask(tx, {
        provider: 'dataforseo',
        providerTaskId: randomUUID(),
        ourTaskId: claimed!.id,
      });
      expect(duplicate.found).toBe('duplicate');
      // Step 02's leftover test pingbacks carry ids and tags that are not ours.
      expect(
        await findTask(tx, { provider: 'dataforseo', providerTaskId: 'fake-0001', ourTaskId: null }),
      ).toEqual({
        found: 'unknown',
      });
    });
  });

  it('fails what can no longer be learned about, so checks can close', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      await requestRuns(tx, checkRuns(a), NOW);
      const unknown = await claimTasks(tx, { engine: 'gemini', queue: 'standard', now: NOW });
      const lost = await post(tx, 'ai_mode');
      expect(await failStuckTasks(tx, minutes(119))).toBe(0);
      expect(await failStuckTasks(tx, minutes(48 * 60 + 1))).toBe(6);
      const ids = [...unknown, ...lost].map((task) => task.id);
      const rows = await tx`select distinct state from public.tasks where id = any(${tx.array(ids)}::uuid[])`;
      expect(rows).toEqual([{ state: 'failed' }]);
    });
  });
});

describe('monitoring figures (section 4.8)', () => {
  it('adds up the day’s spend and counts failures per engine', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const a = await project(tx, 'alice');
      await requestRuns(tx, checkRuns(a), NOW);
      const before = await spendSince(tx, NOW);
      const posted = await post(tx, 'gemini');
      await store(tx, await target(tx, posted[0]!.id), minutes(2));
      await store(tx, await target(tx, posted[1]!.id), minutes(2), {
        status: 'error',
        markdown: '',
        citations: [],
      });
      await failTasks(tx, [posted[2]!.id], { code: 40501, message: 'Invalid field.' }, minutes(2));
      await tx`
        insert into public.usage_events (workspace_id, project_id, kind, cost_micros, source, occurred_at)
        values (${a.workspaceId}, ${a.projectId}, 'llm_call', 500, ${randomUUID()}, ${NOW}),
               (${a.workspaceId}, ${a.projectId}, 'screenshot', 4000, ${randomUUID()}, ${NOW})`;
      expect((await spendSince(tx, NOW)) - before).toBe(3 * 1200 + 500 + 4000);
      const outcomes = await engineOutcomesSince(tx, NOW);
      expect(outcomes.gemini).toEqual({ finished: 3, failed: 2 });
    });
  });

  it('keeps one open alert per kind and subject, and resolves those no longer firing', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const first = await raiseAlert(
        tx,
        { kind: 'failure_rate', subject: 'gemini', message: 'Gemini 30%' },
        NOW,
      );
      const again = await raiseAlert(
        tx,
        { kind: 'failure_rate', subject: 'gemini', message: 'Gemini 35%' },
        minutes(5),
      );
      expect(first.isNew).toBe(true);
      expect(again).toEqual({ id: first.id, isNew: false });
      await raiseAlert(tx, { kind: 'failure_rate', subject: 'chatgpt', message: 'ChatGPT 25%' }, NOW);
      expect(await resolveAlertsExcept(tx, 'failure_rate', ['chatgpt'], minutes(10))).toBe(1);
      const open = await tx`select subject, times_seen from public.ops_alerts
        where kind = 'failure_rate' and resolved_at is null and subject in ('gemini', 'chatgpt')`;
      expect(open).toEqual([{ subject: 'chatgpt', times_seen: 1 }]);
    });
  });

  it('lists a job that failed for good once in the dead letters', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const letter = {
        queue: 'collect',
        jobId: `job-${randomUUID()}`,
        jobName: 'dataforseo-pingback',
        data: { taskId: 't' },
        error: 'HTTP 500',
        attempts: 8,
      };
      await recordDeadLetter(tx, letter, NOW);
      await recordDeadLetter(tx, letter, minutes(1));
      const rows = await tx`select state, attempts from public.dead_letters where job_id = ${letter.jobId}`;
      expect(rows).toEqual([{ state: 'dead', attempts: 8 }]);
    });
  });
});
