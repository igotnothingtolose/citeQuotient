import { JOB_NAMES, JOB_RETENTION, JOB_RETRIES, QUEUE_PREFIX, type QueueName } from '@cq/core';
import { Queue, type JobType } from 'bullmq';
import { Redis } from 'ioredis';

/** One DataForSEO pingback: the task that finished, its tag, and when we received the call (UTC). */
export interface Pingback {
  readonly taskId: string;
  readonly tag: string;
  /** ISO 8601 in UTC, taken when the request arrived. */
  readonly receivedAt: string;
}

/**
 * Where pingbacks go: the `collect` queue, whose jobs fetch the finished task (SP-09). Step 02
 * filled the queue; step 04's worker fetches each task, retrying with back-off (SP-08).
 */
export interface PingbackStore {
  /** Queues one fetch per task id: a repeated pingback for the same task queues nothing new. */
  record(pingback: Pingback): Promise<{ readonly duplicate: boolean }>;
  /** Pingbacks received at or after `since`, oldest first, at most `limit` (read by the step 02 timing test). */
  list(since: Date, limit: number): Promise<Pingback[]>;
  close(): Promise<void>;
}

export const PINGBACK_QUEUE: QueueName = 'collect';
export const PINGBACK_JOB = JOB_NAMES.pingback;

/** Every state a job can be in, so `list` still finds a pingback once step 04's processor has run it. */
const LISTED_STATES: JobType[] = ['waiting', 'prioritized', 'delayed', 'active', 'completed', 'failed'];

/**
 * The job id for a DataForSEO task: one job per task, so DataForSEO repeating a pingback queues it
 * once. BullMQ refuses custom ids that are all digits or contain ':'; the prefix rules out the first.
 */
export function collectJobId(taskId: string): string {
  return `dataforseo-${taskId}`;
}

export interface StoreOptions {
  readonly redisUrl: string;
  /** Queue key prefix; tests pass their own so they never touch real queues. */
  readonly prefix?: string;
  readonly connectTimeoutMs?: number;
  readonly log?: Pick<Console, 'error'>;
}

/**
 * Connects to Redis and opens the `collect` queue. Throws when Redis cannot be reached, so the
 * platform restarts the service instead of answering pingbacks it cannot queue.
 */
export async function openPingbackStore(options: StoreOptions): Promise<PingbackStore> {
  const { redisUrl, prefix = QUEUE_PREFIX, connectTimeoutMs = 10_000, log = console } = options;

  // Fail fast while Redis is away, so a pingback is answered 503 inside DataForSEO's 10 seconds and
  // DataForSEO records the failure, instead of the request waiting on a reconnect.
  const connection = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: connectTimeoutMs,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
  // Without a listener ioredis prints every reconnect error twice; the message never holds the URL.
  connection.on('error', (error: Error) => log.error(`redis: ${error.message}`));

  try {
    await connection.connect();
    await connection.ping();
  } catch (error) {
    connection.disconnect();
    throw new Error('pingback cannot reach Redis at start-up', { cause: error });
  }

  const queue = new Queue<Pingback>(PINGBACK_QUEUE, { connection, prefix });

  return {
    async record(pingback) {
      const jobId = collectJobId(pingback.taskId);
      if (await queue.getJob(jobId)) return { duplicate: true };
      // Two simultaneous repeats can both get here; BullMQ still keeps one job per id.
      await queue.add(PINGBACK_JOB, pingback, { jobId, ...JOB_RETRIES, ...JOB_RETENTION });
      return { duplicate: false };
    },

    async list(since, limit) {
      const jobs = await queue.getJobs(LISTED_STATES, 0, -1, true);
      return jobs
        .filter((job) => job.name === PINGBACK_JOB)
        .map((job) => job.data)
        .filter((pingback) => Date.parse(pingback.receivedAt) >= since.getTime())
        .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
        .slice(0, limit);
    },

    async close() {
      await queue.close();
      await connection.quit();
    },
  };
}
