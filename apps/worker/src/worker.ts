import { QUEUES, type QueueName } from '@cq/core';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

/** Prefix of every queue key in Redis, so our keys stand apart in a shared Redis. */
export const QUEUE_PREFIX = 'cq';

export interface StartOptions {
  readonly redisUrl: string;
  /** Queue key prefix; tests pass their own so they never touch real queues. */
  readonly prefix?: string;
  /** How long to wait for Redis at start-up before giving up. */
  readonly connectTimeoutMs?: number;
  readonly log?: Pick<Console, 'info' | 'error'>;
}

export interface StartedWorker {
  readonly queues: ReadonlyMap<QueueName, Queue>;
  stop(): Promise<void>;
}

/**
 * Connects to Redis and declares every queue (SP-07: workers behind a queue). Step 01 builds the
 * structure only; step 04 adds the processors. Throws when Redis cannot be reached, so the
 * platform restarts the service instead of leaving it half-started.
 */
export async function startWorker(options: StartOptions): Promise<StartedWorker> {
  const { redisUrl, prefix = QUEUE_PREFIX, connectTimeoutMs = 10_000, log = console } = options;

  // BullMQ needs maxRetriesPerRequest: null for the blocking commands its workers will use.
  const connection = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    lazyConnect: true,
    connectTimeout: connectTimeoutMs,
  });
  // Without a listener ioredis prints every reconnect error twice; the message never holds the URL.
  connection.on('error', (error: Error) => log.error(`redis: ${error.message}`));

  try {
    await connection.connect();
    await connection.ping();
  } catch (error) {
    connection.disconnect();
    throw new Error('worker cannot reach Redis at start-up', { cause: error });
  }

  const queues = new Map(QUEUES.map((name) => [name, new Queue(name, { connection, prefix })] as const));
  log.info(`worker ready: ${queues.size} queues (${QUEUES.join(', ')}); their processors arrive in step 04`);

  return {
    queues,
    async stop() {
      await Promise.all([...queues.values()].map((queue) => queue.close()));
      await connection.quit();
    },
  };
}
