import { randomUUID } from 'node:crypto';
import { JOB_NAMES, type SlackLost } from '@cq/core';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SLACK_EVENT_QUEUE,
  openSlackEventStore,
  slackEventJobId,
  type SlackEventStore,
} from '../src/slack-events';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const quiet = { error: () => undefined };
const LOST: SlackLost = { team: 'T0NORTHLIGHT', reason: 'app_uninstalled', at: '2026-12-01T03:31:07.000Z' };

describe('what Slack says, on the alert queue (needs Redis)', () => {
  let store: SlackEventStore | undefined;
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
    store = await openSlackEventStore({ redisUrl: REDIS_URL, prefix, log: quiet });
    connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
    queue = new Queue(SLACK_EVENT_QUEUE, { connection, prefix });

    expect(await store.record('Ev1', LOST)).toEqual({ duplicate: false });
    expect(await store.record('Ev1', LOST)).toEqual({ duplicate: true });
    expect(await store.record('Ev2', { ...LOST, reason: 'tokens_revoked' })).toEqual({ duplicate: false });
    expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 2 });
    const job = await queue.getJob(slackEventJobId('Ev1'));
    expect(job?.name).toBe(JOB_NAMES.slackEvent);
    expect(job?.data).toEqual(LOST);
    expect(job?.opts.attempts).toBe(5);
  });
});
