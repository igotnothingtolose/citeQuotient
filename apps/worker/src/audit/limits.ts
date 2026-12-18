import { performance } from 'node:perf_hooks';

/**
 * An audit has ten minutes (step 10 section 4.1), so nothing in it waits without a limit: a slow
 * site, page or model is "not checked" and the audit goes on.
 */

/** A length of time several pieces of work share, in real time from when it was made. */
export interface TimeLimit {
  /** Milliseconds left; 0 once it is over. */
  left(): number;
  /** The work's result, or `late` when the time is up first. The work itself is not stopped. */
  or<T>(work: () => Promise<T>, late: T): Promise<T>;
}

export function timeLimit(ms: number): TimeLimit {
  const until = performance.now() + ms;
  const left = () => Math.max(0, until - performance.now());
  return {
    left,
    async or<T>(work: () => Promise<T>, late: T): Promise<T> {
      if (left() === 0) return late;
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([
          work(),
          new Promise<T>((resolve) => {
            // Timers count whole milliseconds and may fire one early: never before the time is up.
            timer = setTimeout(() => resolve(late), Math.ceil(left()) + 1);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Does the work for every item, at most `atOnce` at a time; the results keep the items' order. */
export async function eachOf<T, R>(
  items: readonly T[],
  atOnce: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const take = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      try {
        results[index] = await work(items[index]!);
      } catch (error) {
        // One that fails stops the rest from starting.
        next = items.length;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, take));
  return results;
}

/**
 * Lets `atOnce` pieces of work run at a time, over everyone who shares the returned function; the
 * rest wait their turn, first come first served.
 */
export function sharedLimit(atOnce: number): <T>(work: () => Promise<T>) => Promise<T> {
  let free = atOnce;
  const waiting: (() => void)[] = [];
  return async (work) => {
    if (free > 0) free -= 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await work();
    } finally {
      // The place goes straight to whoever waits longest.
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
}

/** Lets the worker's other jobs run between pieces of long computing. */
export const breathe = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
