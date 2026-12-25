import { randomUUID } from 'node:crypto';
import { JOB_NAMES } from '@cq/core';
import type { PaymentEvent } from '@cq/payments';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PAYMENT_EVENT_QUEUE,
  openPaymentEventStore,
  paymentEventJobId,
  type PaymentEventStore,
} from '../src/payment-events';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const quiet = { error: () => undefined };
const EVENT: PaymentEvent = {
  id: 'evt_1',
  type: 'subscription.charged',
  at: '2026-12-25T06:00:00.000Z',
  mandateId: 'sub_TestAAAAAAAAAA',
  linkId: null,
  paymentId: 'pay_TestBBBBBBBBBB',
  refundId: null,
};

describe('what Razorpay says, on the billing-sync queue (needs Redis)', () => {
  let store: PaymentEventStore | undefined;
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
    store = await openPaymentEventStore({ redisUrl: REDIS_URL, prefix, log: quiet });
    connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
    queue = new Queue(PAYMENT_EVENT_QUEUE, { connection, prefix });

    expect(await store.record(EVENT)).toEqual({ duplicate: false });
    expect(await store.record(EVENT)).toEqual({ duplicate: true });
    expect(await store.record({ ...EVENT, id: 'evt_2' })).toEqual({ duplicate: false });
    expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 2 });
    const job = await queue.getJob(paymentEventJobId('evt_1'));
    expect(job?.name).toBe(JOB_NAMES.paymentEvent);
    expect(job?.data).toEqual(EVENT);
    expect(job?.opts.attempts).toBe(5);
  });
});
