import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import {
  collectJobId,
  openPingbackStore,
  PINGBACK_JOB,
  PINGBACK_QUEUE,
  type PingbackStore,
} from '../src/pingbacks';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const SECRET = 's'.repeat(64);
const quiet = { error: () => undefined };

describe('the pingback store on the collect queue (needs Redis)', () => {
  let store: PingbackStore | undefined;
  let prefix = '';

  afterEach(async () => {
    if (store) {
      const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
      const queue = new Queue(PINGBACK_QUEUE, { connection, prefix });
      await queue.obliterate({ force: true });
      await queue.close();
      await connection.quit();
      await store.close();
      store = undefined;
    }
  });

  async function open(): Promise<PingbackStore> {
    prefix = `cq-test-${randomUUID()}`;
    store = await openPingbackStore({ redisUrl: REDIS_URL, prefix, log: quiet });
    return store;
  }

  it('turns a pingback into exactly one collect job, keyed on the task id', async () => {
    const pingbacks = await open();
    const app = createApp({
      env: { APP_ENV: 'test', PINGBACK_SECRET: SECRET },
      sendTestError: () => Promise.resolve({ eventId: 'unused', delivered: true }),
      reportError: (error) => {
        throw error;
      },
      pingbacks,
      log: () => undefined,
      now: () => new Date('2026-12-14T09:30:00.000Z'),
    });
    const url = `/dataforseo/pingback?token=${SECRET}&id=task-1&tag=Q01%7Cchatgpt%7C1`;
    expect((await app.request(url)).status).toBe(200);
    expect((await app.request(url)).status).toBe(200);

    const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
    const queue = new Queue(PINGBACK_QUEUE, { connection, prefix });
    try {
      expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 1 });
      const job = await queue.getJob(collectJobId('task-1'));
      expect(job?.name).toBe(PINGBACK_JOB);
      // The worker's collect job retries with exponential back-off before it is a dead letter (SP-08).
      expect(job?.opts.attempts).toBe(5);
      expect(job?.opts.backoff).toMatchObject({ type: 'exponential', delay: 30_000 });
      expect(job?.data).toEqual({
        taskId: 'task-1',
        tag: 'Q01|chatgpt|1',
        receivedAt: '2026-12-14T09:30:00.000Z',
      });
    } finally {
      await queue.close();
      await connection.quit();
    }
  });

  it('reports a repeat as a duplicate and lists pingbacks since a time, oldest first', async () => {
    const pingbacks = await open();
    const record = (taskId: string, receivedAt: string) =>
      pingbacks.record({ taskId, tag: taskId, receivedAt });
    expect(await record('b', '2026-12-14T09:31:00.000Z')).toEqual({ duplicate: false });
    expect(await record('a', '2026-12-14T09:30:00.000Z')).toEqual({ duplicate: false });
    expect(await record('b', '2026-12-14T09:35:00.000Z')).toEqual({ duplicate: true });
    expect(await pingbacks.list(new Date(0), 10)).toEqual([
      { taskId: 'a', tag: 'a', receivedAt: '2026-12-14T09:30:00.000Z' },
      { taskId: 'b', tag: 'b', receivedAt: '2026-12-14T09:31:00.000Z' },
    ]);
    expect((await pingbacks.list(new Date('2026-12-14T09:30:30.000Z'), 10)).map((p) => p.taskId)).toEqual([
      'b',
    ]);
    expect(await pingbacks.list(new Date(0), 1)).toHaveLength(1);
  });

  it('accepts an all-digit task id, which BullMQ refuses as a bare job id', async () => {
    const pingbacks = await open();
    await expect(
      pingbacks.record({ taskId: '12345', tag: '', receivedAt: '2026-12-14T09:30:00.000Z' }),
    ).resolves.toEqual({ duplicate: false });
  });

  it('refuses to start when Redis cannot be reached', async () => {
    await expect(
      openPingbackStore({ redisUrl: 'redis://127.0.0.1:1', connectTimeoutMs: 500, log: quiet }),
    ).rejects.toThrow('pingback cannot reach Redis at start-up');
  });
});
