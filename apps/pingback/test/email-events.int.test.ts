import { randomUUID } from 'node:crypto';
import { JOB_NAMES, type EmailEvent } from '@cq/core';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EMAIL_EVENT_QUEUE,
  emailEventJobId,
  openEmailEventStore,
  type EmailEventStore,
} from '../src/email-events';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const quiet = { error: () => undefined };
const EVENT: EmailEvent = {
  kind: 'bounced',
  delivery: '0b5c1d2e-7f3a-4b1c-8d2e-000000000001',
  at: '2026-12-01T03:31:07.250Z',
  detail: 'Mailbox full',
};

describe('the email events on the report queue (needs Redis)', () => {
  let store: EmailEventStore | undefined;
  let queue: Queue | undefined;
  let connection: Redis | undefined;

  afterEach(async () => {
    await queue?.obliterate({ force: true });
    await queue?.close();
    await connection?.quit();
    await store?.close();
    store = queue = connection = undefined;
  });

  it('keeps one job for each message, retried like the other one-off jobs', async () => {
    const prefix = `cq-test-${randomUUID()}`;
    store = await openEmailEventStore({ redisUrl: REDIS_URL, prefix, log: quiet });
    connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
    queue = new Queue(EMAIL_EVENT_QUEUE, { connection, prefix });

    expect(await store.record('msg_1', EVENT)).toEqual({ duplicate: false });
    expect(await store.record('msg_1', EVENT)).toEqual({ duplicate: true });
    expect(await store.record('msg_2', { ...EVENT, kind: 'opened' })).toEqual({ duplicate: false });
    expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 2 });
    const job = await queue.getJob(emailEventJobId('msg_1'));
    expect(job?.name).toBe(JOB_NAMES.emailEvent);
    expect(job?.data).toEqual(EVENT);
    expect(job?.opts.attempts).toBe(5);
  });
});
