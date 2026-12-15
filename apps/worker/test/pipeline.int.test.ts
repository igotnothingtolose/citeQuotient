import { randomUUID } from 'node:crypto';
import { MemoryRawStore, type RawStore } from '@cq/adapters';
import { ENGINES, JOB_NAMES, type Engine } from '@cq/core';
import { recordDeadLetter, type QueueSnapshot } from '@cq/db/pipeline';
import { DATABASE_URL, inRolledBackTransaction, type Tx } from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { collectTask } from '../src/pipeline/collect';
import { monitor, type QueueOps } from '../src/pipeline/monitor';
import { recoverFailedPingbacks, sweep } from '../src/pipeline/recovery';
import { nextHour, submitDue } from '../src/pipeline/submit';
import { NOW, SECRET, harness, minutes, trackedPrompt } from './harness';

// The collection pipeline's jobs against the database, with a fake DataForSEO answering from the
// stored fixtures (no Redis needed). Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

async function taskRows(tx: Tx, ids: readonly string[]) {
  return tx<
    {
      id: string;
      engine: Engine;
      state: string;
      provider_task_id: string | null;
      cost: number;
      not_before: Date | null;
      attempt: number;
    }[]
  >`
    select id, engine, state, provider_task_id, cost_micros::float8 as cost, not_before, attempt
    from public.tasks where id = any(${tx.array([...ids])}::uuid[]) order by engine, run_index`;
}

const tagOf = (body: unknown) => (body as { tag?: string }).tag ?? '';

describe('submit (sections 4.3 and 4.5)', () => {
  it('posts the due tasks once, one call per engine, with our tag and the pingback URL', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = harness(tx);
      const p = await trackedPrompt(tx, 'alice');
      const summary = await submitDue(h.ctx);
      expect(summary).toMatchObject({ posted: 12, failed: 0, backedOff: 0, unknown: 0, paused: false });

      for (const engine of ENGINES) {
        const posts = h.fake.postsTo(engine);
        expect(posts).toHaveLength(1);
        const bodies = posts[0]?.body as Array<Record<string, unknown>>;
        expect(bodies).toHaveLength(3);
        for (const body of bodies) {
          expect(tagOf(body)).toMatch(new RegExp(`^[0-9a-f-]{36}\\|${engine}\\|[123]$`));
          expect(body.priority).toBe(1);
          expect(body.pingback_url).toBe(
            `https://pingback.example.com/dataforseo/pingback?token=${SECRET}&id=$id&tag=$tag`,
          );
        }
      }
      const tasks = await taskRows(tx, p.taskIds);
      expect(new Set(tasks.map((task) => task.state))).toEqual(new Set(['posted']));
      expect(tasks.every((task) => task.provider_task_id !== null && task.cost === 1200)).toBe(true);

      // A re-sent submit job finds nothing to post: no task is ever posted twice (SP-08).
      expect(await submitDue(h.ctx)).toMatchObject({ posted: 0 });
      expect(h.fake.calls.filter((call) => call.method === 'POST')).toHaveLength(4);
    });
  });

  it('posts audits first, on the priority queue', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = harness(tx);
      await trackedPrompt(tx, 'alice', 'standard');
      const audit = await trackedPrompt(tx, 'bob', 'priority');
      // Bob's audit asks the same prompt in the same hour: the waiting units move to the priority queue.
      expect(audit.taskIds).toHaveLength(12);
      await submitDue(h.ctx);
      const first = h.fake.calls.find((call) => call.method === 'POST');
      expect((first?.body as Array<{ priority: number }>)[0]?.priority).toBe(2);
    });
  });

  it('backs off a 40205 (hourly duplicate-task limit) to the next hour', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = harness(tx);
      const p = await trackedPrompt(tx, 'alice');
      const created = h.fake.postTask;
      h.fake.postTask = (body, engine) =>
        engine === 'gemini'
          ? { id: randomUUID(), status_code: 40205, status_message: 'Duplicate task limit.', data: body }
          : created(body, engine);
      expect(await submitDue(h.ctx)).toMatchObject({ posted: 9, backedOff: 3 });
      const gemini = (await taskRows(tx, p.taskIds)).filter((task) => task.engine === 'gemini');
      expect(gemini.map((task) => [task.state, task.not_before?.toISOString()])).toEqual(
        Array(3).fill(['pending', nextHour(NOW).toISOString()]),
      );
      h.fake.postTask = created;
      h.at(minutes(30));
      expect(await submitDue(h.ctx)).toMatchObject({ posted: 0 });
      h.at(nextHour(NOW));
      expect(await submitDue(h.ctx)).toMatchObject({ posted: 3 });
    });
  });

  it('pauses every submission on 40200 and alerts the founders once', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = harness(tx);
      const p = await trackedPrompt(tx, 'alice');
      h.fake.postCall = () =>
        new Response(JSON.stringify({ status_code: 40200, status_message: 'Payment Required.' }));
      expect(await submitDue(h.ctx)).toMatchObject({ posted: 0, paused: true });
      expect(h.alerts).toEqual([
        expect.objectContaining({
          kind: 'payment_required',
          message: expect.stringContaining('40200') as string,
        }),
      ]);
      const tasks = await taskRows(tx, p.taskIds);
      expect(new Set(tasks.map((task) => task.state))).toEqual(new Set(['pending']));
      const [paused] = await tx<{ paused: boolean }[]>`select public.collection_paused() as paused`;
      expect(paused?.paused).toBe(true);

      // Paused: the next runs post nothing and do not alert again, until a founder resumes.
      h.fake.postCall = null;
      expect(await submitDue(h.ctx)).toMatchObject({ posted: 0, paused: true });
      expect(h.alerts).toHaveLength(1);
      await tx`delete from public.ops_flags where key = 'submissions_paused'`;
      expect(await submitDue(h.ctx)).toMatchObject({ posted: 12, paused: false });
    });
  });

  it('pauses on a 40210 inside an accepted call, and on 40207 (IP not allowed) with its own alert', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = harness(tx);
      await trackedPrompt(tx, 'alice');
      h.fake.postTask = (body) => ({
        id: randomUUID(),
        status_code: 40210,
        status_message: 'Insufficient funds.',
        data: body,
      });
      expect(await submitDue(h.ctx)).toMatchObject({ paused: true });
      expect(h.alerts.map((alert) => alert.kind)).toEqual(['payment_required']);

      await tx`delete from public.ops_flags where key = 'submissions_paused'`;
      h.fake.postCall = () => new Response(JSON.stringify({ status_code: 40207 }), { status: 403 });
      expect(await submitDue(h.ctx)).toMatchObject({ paused: true });
      expect(h.alerts.map((alert) => alert.kind)).toEqual(['payment_required', 'ip_not_allowed']);
    });
  });

  it('never re-posts tasks whose post got no answer: their pingback adopts them by tag', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = harness(tx);
      const p = await trackedPrompt(tx, 'alice');
      h.fake.postCall = (engine) =>
        engine === 'chatgpt'
          ? Promise.reject(new TypeError('fetch failed'))
          : Promise.resolve(new Response('{}', { status: 500 }));
      expect(await submitDue(h.ctx)).toMatchObject({ posted: 0, unknown: 12 });
      h.fake.postCall = null;
      expect(await submitDue(h.ctx)).toMatchObject({ posted: 0 });

      // DataForSEO did create the ChatGPT tasks; the first pingback names one by its tag.
      const [task] = (await taskRows(tx, p.taskIds)).filter((row) => row.engine === 'chatgpt');
      const providerTaskId = randomUUID();
      h.fake.posted.set(providerTaskId, { engine: 'chatgpt', body: { tag: `${task!.id}|chatgpt|1` } });
      h.fake.ready(providerTaskId);
      const outcome = await collectTask(h.ctx, {
        taskId: providerTaskId,
        tag: `${task!.id}|chatgpt|1`,
        receivedAt: minutes(2).toISOString(),
      });
      expect(outcome).toMatchObject({ outcome: 'stored', taskId: task!.id });
      const [adopted] = await taskRows(tx, [task!.id]);
      // Its cost was never returned: the list price stands in (S04-02).
      expect(adopted).toMatchObject({ state: 'collected', provider_task_id: providerTaskId, cost: 1200 });
    });
  });
});

describe('collect (sections 4.4 and 4.5)', () => {
  it('writes the raw JSON first, without the secret, then the answer, its links, cost and extraction', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const before: number[] = [];
      const inner = new MemoryRawStore();
      const raw: RawStore = {
        label: 'checked',
        async put(key, body) {
          const [row] = await tx<{ n: number }[]>`
            select count(*)::int as n from public.answers where raw_object_key = ${key}`;
          before.push(row?.n ?? -1);
          await inner.put(key, body);
        },
        get: (key) => inner.get(key),
      };
      const h = harness(tx, { raw });
      const p = await trackedPrompt(tx, 'alice');
      await submitDue(h.ctx);
      const [posted] = h.fake.postsTo('chatgpt');
      const tag = tagOf((posted?.body as unknown[])[0]);
      const providerTaskId = [...h.fake.posted].find(([, task]) => tagOf(task.body) === tag)?.[0] ?? '';
      h.fake.ready(providerTaskId);

      const outcome = await collectTask(h.ctx, {
        taskId: providerTaskId,
        tag,
        receivedAt: minutes(2).toISOString(),
      });
      expect(outcome).toMatchObject({ outcome: 'stored', status: 'ok', extractions: 1 });
      expect(before).toEqual([0]);

      const key = `raw/dataforseo/chatgpt/2026/12/15/${providerTaskId}.json`;
      const stored = (await inner.get(key)) ?? '';
      expect(stored).toContain('REDACTED');
      expect(stored).not.toContain(SECRET);
      const [answer] = await tx`
        select model_label, status, raw_object_key, raw_bytes, cost_micros::int as cost,
               jsonb_array_length(citations) > 0 as cited, markdown <> '' as has_text
        from public.answers where task_id = (select id from public.tasks where provider_task_id = ${providerTaskId})`;
      expect(answer).toEqual({
        model_label: 'gpt-6',
        status: 'ok',
        raw_object_key: key,
        raw_bytes: Buffer.byteLength(stored),
        cost: 1200,
        cited: true,
        has_text: true,
      });
      expect(h.extracts).toEqual([
        {
          name: JOB_NAMES.extract,
          jobId: expect.stringMatching(new RegExp(`^extract-[0-9a-f-]{36}-${p.projectId}$`)) as string,
          data: {
            answerId: expect.any(String) as string,
            projectId: p.projectId,
            workspaceId: p.workspaceId,
          },
        },
      ]);
      const [check] = await tx`select runs_returned from public.checks where id = ${p.checkId}`;
      expect(check).toEqual({ runs_returned: 1 });

      // A repeated pingback stores nothing and does not call DataForSEO again.
      const gets = h.fake.gets().length;
      expect(await collectTask(h.ctx, { taskId: providerTaskId, tag })).toMatchObject({
        outcome: 'already_collected',
      });
      expect(h.fake.gets()).toHaveLength(gets);
    });
  });

  it('retries a 40101 once, then stores the second failure as an error', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = harness(tx);
      await trackedPrompt(tx, 'alice');
      await submitDue(h.ctx);
      const [first] = [...h.fake.posted].filter(([, task]) => task.engine === 'ai_overview');
      const searchError = { status_code: 40101, status_message: 'Search Engine Error.', result: null };
      h.fake.ready(first![0], searchError);
      const retried = await collectTask(h.ctx, { taskId: first![0], tag: tagOf(first![1].body) });
      expect(retried).toMatchObject({ outcome: 'retried' });
      const retryId = retried.outcome === 'retried' ? retried.retryId : '';
      expect(await taskRows(tx, [retryId])).toEqual([
        expect.objectContaining({ state: 'pending', attempt: 2 }),
      ]);

      expect(await submitDue(h.ctx)).toMatchObject({ posted: 1 });
      const [second] = [...h.fake.posted].filter(([, task]) => tagOf(task.body).startsWith(retryId));
      h.fake.ready(second![0], searchError);
      expect(await collectTask(h.ctx, { taskId: second![0], tag: tagOf(second![1].body) })).toMatchObject({
        outcome: 'stored',
        status: 'error',
      });
      const [count] = await tx<
        { n: number }[]
      >`select count(*)::int as n from public.tasks where retry_of = ${retryId}`;
      expect(count?.n).toBe(0);
    });
  });

  it('stores a 40102 as "no answer" and never retries it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = harness(tx);
      await trackedPrompt(tx, 'alice');
      await submitDue(h.ctx);
      const [id, task] = [...h.fake.posted].find(([, posted]) => posted.engine === 'gemini')!;
      h.fake.ready(id, { status_code: 40102, status_message: 'No Search Results.', result: null });
      expect(await collectTask(h.ctx, { taskId: id, tag: tagOf(task.body) })).toMatchObject({
        outcome: 'stored',
        status: 'no_answer',
      });
      const [retries] = await tx<{ n: number }[]>`
        select count(*)::int as n from public.tasks where retry_of = (select id from public.tasks where provider_task_id = ${id})`;
      expect(retries?.n).toBe(0);
    });
  });

  it('leaves a task DataForSEO still has queued for later, and skips pingbacks that are not ours', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = harness(tx);
      await trackedPrompt(tx, 'alice');
      await submitDue(h.ctx);
      const [id, task] = [...h.fake.posted][0]!;
      expect(await collectTask(h.ctx, { taskId: id, tag: tagOf(task.body) })).toMatchObject({
        outcome: 'waiting',
      });
      const [row] = await tx`select state, fetch_count from public.tasks where provider_task_id = ${id}`;
      expect(row).toEqual({ state: 'posted', fetch_count: 1 });

      // Step 02's test pingbacks in staging carry ids and tags that are not ours.
      const gets = h.fake.gets().length;
      expect(await collectTask(h.ctx, { taskId: 'fake-0001', tag: 'A01|chatgpt|1' })).toEqual({
        outcome: 'not_ours',
      });
      expect(h.fake.gets()).toHaveLength(gets);
    });
  });
});

describe('recovery (section 4.4)', () => {
  it('loses nothing when the pingback service is down: the sweeper fetches every task by id', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = harness(tx);
      const p = await trackedPrompt(tx, 'alice');
      await submitDue(h.ctx);
      for (const id of h.fake.posted.keys()) h.fake.ready(id);

      // No pingback arrives. 16 minutes after posting, the sweeper queues a fetch of each task.
      h.at(minutes(16));
      expect(await sweep(h.ctx)).toMatchObject({ queued: 12 });
      expect(
        h.collects.every((job) => job.name === JOB_NAMES.sweepTask && job.jobId.startsWith('sweep-')),
      ).toBe(true);
      for (const job of h.collects.splice(0)) await collectTask(h.ctx, job.data);

      const [check] = await tx`select status, runs_returned from public.checks where id = ${p.checkId}`;
      expect(check).toEqual({ status: 'complete', runs_returned: 12 });
      expect(await sweep(h.ctx)).toMatchObject({ queued: 0 });
    });
  });

  it("reads DataForSEO's error log of failed pingbacks and fetches the tasks of ours still waiting", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = harness(tx);
      const p = await trackedPrompt(tx, 'alice');
      await submitDue(h.ctx);
      const [waiting, collected] = [...h.fake.posted.keys()];
      h.fake.ready(collected!);
      await collectTask(h.ctx, { taskId: collected! });
      const lost = (await taskRows(tx, p.taskIds)).find(
        (task) => task.provider_task_id !== waiting && task.provider_task_id !== collected,
      )!;
      await tx`update public.tasks set state = 'posting', provider_task_id = null where id = ${lost.id}`;
      const lostId = randomUUID();
      const url = (tag: string) =>
        `https://pingback.example.com/dataforseo/pingback?token=${SECRET}&id=x&tag=${encodeURIComponent(tag)}`;
      h.fake.errorLog = [
        { api: 'ai_optimization', id: waiting!, http_url: url('ignored'), http_code: 503 },
        { api: 'serp', id: collected!, http_url: url('ignored'), http_code: 503 },
        { api: 'serp', id: lostId, http_url: url(`${lost.id}|${lost.engine}|1`), http_code: 503 },
        { api: 'serp', id: randomUUID(), http_url: url('A01|ai_mode|1'), http_code: 503 },
      ];
      expect(await recoverFailedPingbacks(h.ctx)).toEqual({ read: 4, queued: 2 });
      expect(h.collects.map((job) => [job.name, job.data])).toEqual([
        [JOB_NAMES.recoverTask, { taskId: waiting, tag: null }],
        [JOB_NAMES.recoverTask, { taskId: lostId, tag: `${lost.id}|${lost.engine}|1` }],
      ]);
      const [flag] = await tx`select value from public.ops_flags where key = 'error_log_read_until'`;
      expect(flag).toEqual({ value: { until: NOW.toISOString() } });
      // The error-log reads start where the last one ended (less an overlap), never further back than 7 days.
      const reads = h.fake.calls.filter((call) => call.path.endsWith('/errors'));
      expect(reads).toHaveLength(2);
    });
  });
});

describe('monitor (sections 4.7 and 4.8)', () => {
  const healthy: Record<string, QueueSnapshot> = {
    collect: { waiting: 0, active: 0, delayed: 0, failed: 0, oldest_waiting_seconds: null, processed: true },
    extract: {
      waiting: 40,
      active: 0,
      delayed: 0,
      failed: 0,
      oldest_waiting_seconds: 86_400,
      processed: false,
    },
  };

  function queues(stats: Record<string, QueueSnapshot>, actions: string[] = []): QueueOps {
    return {
      stats: () => Promise.resolve(stats),
      retry: (queue, jobId) => Promise.resolve(actions.push(`retry ${queue} ${jobId}`) > 0),
      discard: (queue, jobId) => Promise.resolve(actions.push(`discard ${queue} ${jobId}`) > 0),
    };
  }

  it('records what /admin shows and sends each alert once, until it clears', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = harness(tx, { budgetMicros: 1 });
      await trackedPrompt(tx, 'alice');
      await submitDue(h.ctx);
      h.fake.balance = 4.5;
      // 25 Gemini tasks failed in the past hour.
      await tx`
        insert into public.tasks (unique_key, engine, queue, run_index, cache_key, prompt_text, location_code,
                                  language_code, device, state, posted_at, fetched_at)
        select md5(random()::text) || md5(random()::text) || '.r1.a1', 'gemini', 'standard', 1,
               md5(random()::text) || md5(random()::text), 'q', 2356, 'en', 'desktop', 'failed',
               ${minutes(-60).toISOString()}, ${minutes(-60).toISOString()}
        from generate_series(1, 25)`;
      const delayed = {
        ...healthy,
        collect: { ...healthy.collect!, waiting: 3, oldest_waiting_seconds: 1_200 },
      } as Record<string, QueueSnapshot>;

      const summary = await monitor(h.ctx, queues(delayed));
      expect(summary.firing).toEqual(
        expect.arrayContaining([
          'balance_low',
          'daily_spend:2026-12-15',
          'failure_rate:gemini',
          'queue_delay:collect',
        ]),
      );
      expect(summary.firing).not.toContain('queue_delay:extract');
      expect(h.alerts.map((alert) => alert.kind).sort()).toEqual([
        'balance_low',
        'daily_spend',
        'failure_rate',
        'queue_delay',
      ]);
      const [snapshot] = await tx`
        select balance_micros::float8 as balance, daily_spend_micros::float8 >= 14400 as spent,
               failure_rates -> 'gemini' ->> 'failed' as gemini_failed, queues -> 'collect' ->> 'waiting' as waiting
        from public.ops_snapshots where taken_at = ${NOW.toISOString()}`;
      expect(snapshot).toEqual({ balance: 4_500_000, spent: true, gemini_failed: '25', waiting: '3' });

      // Five minutes later the same alerts are still open: nothing is sent again.
      h.at(minutes(5));
      await monitor(h.ctx, queues(delayed));
      expect(h.alerts).toHaveLength(4);

      // The balance is topped up and the queue drained: those alerts resolve.
      h.fake.balance = 50;
      h.at(minutes(10));
      await monitor(h.ctx, queues(healthy));
      const open = await tx<{ kind: string }[]>`
        select kind from public.ops_alerts where resolved_at is null and kind in ('balance_low', 'queue_delay')`;
      expect(open).toEqual([]);
    });
  });

  it("carries out the founders' retry and discard requests for dead letters", async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const h = harness(tx);
      const letter = (jobId: string) => ({
        queue: 'collect',
        jobId,
        jobName: JOB_NAMES.pingback,
        data: { taskId: 't' },
        error: 'HTTP 500',
        attempts: 5,
      });
      const retry = `job-${randomUUID()}`;
      const discard = `job-${randomUUID()}`;
      await recordDeadLetter(tx, letter(retry), NOW);
      await recordDeadLetter(tx, letter(discard), NOW);
      await tx`update public.dead_letters set state = 'retry_requested', requested_at = now() where job_id = ${retry}`;
      await tx`update public.dead_letters set state = 'discard_requested', requested_at = now() where job_id = ${discard}`;
      const actions: string[] = [];
      expect(await monitor(h.ctx, queues(healthy, actions))).toMatchObject({ deadLetterActions: 2 });
      expect(actions.sort()).toEqual([`discard collect ${discard}`, `retry collect ${retry}`]);
      const states =
        await tx`select job_id, state from public.dead_letters where job_id in (${retry}, ${discard})
        order by state`;
      expect(states).toEqual([
        { job_id: retry, state: 'retried' },
        { job_id: discard, state: 'discarded' },
      ]);
    });
  });
});
