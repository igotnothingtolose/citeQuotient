import type { Pingback, PingbackStore } from '../src/pingbacks';

/** An in-memory pingback store with the same one-job-per-task rule as the BullMQ one. */
export class FakePingbackStore implements PingbackStore {
  readonly recorded: Pingback[] = [];
  /** Set to make the next record() fail or hang, as a broken Redis would. */
  failWith: Error | undefined;
  hang = false;
  closed = false;

  record(pingback: Pingback): Promise<{ readonly duplicate: boolean }> {
    if (this.hang) return new Promise(() => undefined);
    if (this.failWith) return Promise.reject(this.failWith);
    const duplicate = this.recorded.some((seen) => seen.taskId === pingback.taskId);
    if (!duplicate) this.recorded.push(pingback);
    return Promise.resolve({ duplicate });
  }

  list(since: Date, limit: number): Promise<Pingback[]> {
    return Promise.resolve(
      this.recorded
        .filter((pingback) => Date.parse(pingback.receivedAt) >= since.getTime())
        .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
        .slice(0, limit),
    );
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}
