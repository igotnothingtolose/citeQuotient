import { randomUUID } from 'node:crypto';
import { JOB_NAMES, JOB_RETRIES, QUEUES } from '@cq/core';
import { DATABASE_URL, inRolledBackTransaction, type Tx } from '@cq/db/testing';
import type { Job, Queue } from 'bullmq';
import postgres from 'postgres';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { submitDue } from '../src/pipeline/submit';
import {
  PROCESSED_QUEUES,
  SCHEDULES,
  registerSchedules,
  startWorker,
  type StartedWorker,
} from '../src/worker';
import { harness, quiet, trackedPrompt } from './harness';

// BullMQ on a real Redis: `pnpm redis:start` locally, a service container in CI. The pipeline tests
// also need the local Supabase database, and run inside a transaction that is rolled back.

const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

async function settled(job: Job | undefined, timeoutMs = 15_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = (await job?.getState()) ?? 'unknown';
    if (state === 'completed' || state === 'failed' || Date.now() > deadline) return state;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe('startWorker (needs Redis)', () => {
  let worker: StartedWorker | undefined;

  afterEach(async () => {
    if (worker) {
      await Promise.all([...worker.queues.values()].map((queue) => queue.obliterate({ force: true })));
      await worker.stop();
      worker = undefined;
    }
  });

  it('declares every queue on a working Redis connection', async () => {
    worker = await startWorker({ redisUrl: REDIS_URL, prefix: `cq-test-${randomUUID()}`, log: quiet });
    expect([...worker.queues.keys()]).toEqual([...QUEUES]);
    expect(worker.workers.size).toBe(0);

    const submit = worker.queues.get('submit');
    await submit?.add('probe', { step: 1 });
    expect(await submit?.getJobCounts('waiting')).toEqual({ waiting: 1 });
  });

  it('stops cleanly, closing the queues and the connection', async () => {
    const started = await startWorker({ redisUrl: REDIS_URL, prefix: `cq-test-${randomUUID()}`, log: quiet });
    await expect(started.stop()).resolves.toBeUndefined();
  });

  it('registers each schedule once, however often the worker starts', async () => {
    worker = await startWorker({ redisUrl: REDIS_URL, prefix: `cq-test-${randomUUID()}`, log: quiet });
    await registerSchedules(worker.queues);
    await registerSchedules(worker.queues);
    const schedulers: string[] = [];
    for (const queue of worker.queues.values()) {
      for (const scheduler of await queue.getJobSchedulers())
        schedulers.push(`${queue.name}:${scheduler.key}`);
    }
    expect(schedulers.sort()).toEqual(SCHEDULES.map((s) => `${s.queue}:${s.name}`).sort());
  });

  it('hands the looks for alerts, and Slack’s word that our app was removed, to step 14', async () => {
    await inRolledBackTransaction(sql, async (tx: Tx) => {
      const seen: unknown[] = [];
      const see = (what: unknown) => Promise.resolve(seen.push(what));
      worker = await startWorker({
        redisUrl: REDIS_URL,
        prefix: `cq-test-${randomUUID()}`,
        log: quiet,
        pipeline: {
          context: harness(tx).ctx,
          report: () => undefined,
          schedules: false,
          alertsDue: () => see('a look'),
          slackEvent: see,
        },
      });
      const alert = worker.queues.get('alert') as Queue;
      expect(await settled(await alert.add(JOB_NAMES.alertsDue, {}))).toBe('completed');
      // As the pingback service adds it (apps/pingback/src/slack-events.ts).
      const event = { team: 'T0NORTHLIGHT', reason: 'app_uninstalled', at: '2026-12-02T09:00:00.000Z' };
      expect(await settled(await alert.add(JOB_NAMES.slackEvent, event, JOB_RETRIES))).toBe('completed');
      expect(seen).toEqual(['a look', event]);
      await Promise.all([...worker.queues.values()].map((queue) => queue.obliterate({ force: true })));
      await worker.stop();
      worker = undefined;
    });
  });

  it('collects a pingback job end to end, and lists a job that failed for good as a dead letter', async () => {
    await inRolledBackTransaction(sql, async (tx: Tx) => {
      const h = harness(tx);
      await trackedPrompt(tx, 'alice');
      await submitDue(h.ctx);
      const [providerTaskId, posted] = [...h.fake.posted][0]!;
      h.fake.ready(providerTaskId);

      worker = await startWorker({
        redisUrl: REDIS_URL,
        prefix: `cq-test-${randomUUID()}`,
        log: quiet,
        pipeline: { context: h.ctx, report: () => undefined, schedules: false },
      });
      expect([...worker.workers.keys()].sort()).toEqual(['alert', 'collect', 'extract', 'metrics', 'submit']);
      expect(PROCESSED_QUEUES).toEqual([
        'submit',
        'collect',
        'extract',
        'metrics',
        'fetch',
        'report',
        'alert',
        'billing-sync',
      ]);
      const collect = worker.queues.get('collect') as Queue;
      // As the pingback service adds it (apps/pingback/src/pingbacks.ts).
      const job = await collect.add(
        JOB_NAMES.pingback,
        {
          taskId: providerTaskId,
          tag: (posted.body as { tag: string }).tag,
          receivedAt: new Date().toISOString(),
        },
        { jobId: `dataforseo-${providerTaskId}`, ...JOB_RETRIES },
      );
      expect(await settled(job)).toBe('completed');
      const [answer] = await tx<{ id: string; status: string }[]>`
        select a.id, a.status from public.answers a join public.tasks t on t.id = a.task_id
        where t.provider_task_id = ${providerTaskId}`;
      expect(answer?.status).toBe('ok');
      // The collector queued the answer for extraction, which ran without a model (none is set up
      // here): the alias stage alone, labelled "LLM unavailable", or skipped by the skip rule when
      // a ChatGPT answer names no tracked brand (step 05).
      const [link] = await tx<{ project_id: string }[]>`
        select project_id from public.answer_links where answer_id = ${answer!.id} limit 1`;
      const extract = await worker.queues.get('extract')?.getJob(`extract-${answer!.id}-${link!.project_id}`);
      expect(await settled(extract)).toBe('completed');
      const [extraction] = await tx<{ status: string; skipped: boolean; llm_model: string | null }[]>`
        select status, (llm->>'skipped')::boolean as skipped, llm_model from public.extractions
        where answer_id = ${answer!.id} and project_id = ${link!.project_id}`;
      expect(extraction?.llm_model).toBeNull();
      expect(extraction?.status).toBe(extraction?.skipped ? 'complete' : 'llm_unavailable');

      // A job no processor knows fails at once, and is mirrored to dead_letters for /admin.
      const bad = await collect.add('no-such-job', {}, { jobId: `bad-${randomUUID()}`, ...JOB_RETRIES });
      expect(await settled(bad)).toBe('failed');
      let letters: unknown[] = [];
      for (let i = 0; i < 50 && letters.length === 0; i++) {
        letters = [
          ...(await tx`select queue, job_name, state from public.dead_letters where job_id = ${bad.id ?? ''}`),
        ];
        if (letters.length === 0) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(letters).toEqual([{ queue: 'collect', job_name: 'no-such-job', state: 'dead' }]);
      await Promise.all([...worker.queues.values()].map((queue) => queue.obliterate({ force: true })));
      await worker.stop();
      worker = undefined;
    });
  });
});
