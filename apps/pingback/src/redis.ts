import { Redis } from 'ioredis';

export interface StoreOptions {
  readonly redisUrl: string;
  /** Queue key prefix; tests pass their own so they never touch real queues. */
  readonly prefix?: string;
  readonly connectTimeoutMs?: number;
  readonly log?: Pick<Console, 'error'>;
}

/**
 * Connects to Redis. Throws when it cannot be reached, so the platform restarts the service instead of
 * answering calls it cannot queue.
 */
export async function connectRedis({
  redisUrl,
  connectTimeoutMs = 10_000,
  log = console,
}: StoreOptions): Promise<Redis> {
  // Fail fast while Redis is away, so a call is answered 503 inside its sender's patience and the sender
  // records the failure, instead of the request waiting on a reconnect.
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
  return connection;
}
