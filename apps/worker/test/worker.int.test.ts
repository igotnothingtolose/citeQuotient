import { randomUUID } from 'node:crypto';
import { QUEUES } from '@cq/core';
import { afterEach, describe, expect, it } from 'vitest';
import { startWorker, type StartedWorker } from '../src/worker';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const quiet = { info: () => undefined, error: () => undefined };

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

    const submit = worker.queues.get('submit');
    await submit?.add('probe', { step: 1 });
    expect(await submit?.getJobCounts('waiting')).toEqual({ waiting: 1 });
  });

  it('stops cleanly, closing the queues and the connection', async () => {
    const started = await startWorker({ redisUrl: REDIS_URL, prefix: `cq-test-${randomUUID()}`, log: quiet });
    await expect(started.stop()).resolves.toBeUndefined();
  });
});
