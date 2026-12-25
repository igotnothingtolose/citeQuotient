import { JOB_NAMES, JOB_RETENTION, JOB_RETRIES, QUEUE_PREFIX, type QueueName } from '@cq/core';
import type { PaymentEvent } from '@cq/payments';
import { Queue } from 'bullmq';
import { connectRedis, type StoreOptions } from './redis';

/*
 * What Razorpay says of a subscription, a payment link, a payment or a refund (step 15 section 4.2). Only
 * the ids go on to the worker, which reads the rest from Razorpay itself.
 */

/** Where they go: the worker's `billing-sync` queue. */
export interface PaymentEventStore {
  /** Queues one job per message: Razorpay sends a message again until it is answered 200. */
  record(event: PaymentEvent): Promise<{ readonly duplicate: boolean }>;
  close(): Promise<void>;
}

export const PAYMENT_EVENT_QUEUE: QueueName = 'billing-sync';

export const paymentEventJobId = (eventId: string): string => `razorpay-${eventId}`;

/** Connects to Redis and opens the `billing-sync` queue. */
export async function openPaymentEventStore(options: StoreOptions): Promise<PaymentEventStore> {
  const connection = await connectRedis(options);
  const queue = new Queue<PaymentEvent>(PAYMENT_EVENT_QUEUE, {
    connection,
    prefix: options.prefix ?? QUEUE_PREFIX,
  });
  return {
    async record(event) {
      const jobId = paymentEventJobId(event.id);
      if (await queue.getJob(jobId)) return { duplicate: true };
      await queue.add(JOB_NAMES.paymentEvent, event, { jobId, ...JOB_RETRIES, ...JOB_RETENTION });
      return { duplicate: false };
    },
    async close() {
      await queue.close();
      await connection.quit();
    },
  };
}
