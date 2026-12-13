import { describe, expect, it } from 'vitest';
import { QUEUE_PREFIX, startWorker } from '../src/worker';

const quiet = { info: () => undefined, error: () => undefined };

describe('startWorker without Redis', () => {
  it('refuses to start, so the platform restarts it, without echoing the Redis URL', async () => {
    const redisUrl = 'redis://default:not-a-real-password@127.0.0.1:1';
    const started = startWorker({ redisUrl, connectTimeoutMs: 1000, log: quiet });
    await expect(started).rejects.toThrow('worker cannot reach Redis at start-up');
    await expect(started).rejects.not.toThrow(/not-a-real-password/);
  });

  it('namespaces queue keys under its own prefix', () => {
    expect(QUEUE_PREFIX).toBe('cq');
  });
});
