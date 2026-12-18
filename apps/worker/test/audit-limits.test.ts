import { describe, expect, it } from 'vitest';
import { eachOf, sharedLimit, timeLimit } from '../src/audit/limits';

const after = <T>(ms: number, value: T) =>
  new Promise<T>((resolve) => {
    setTimeout(() => resolve(value), ms);
  });

describe('an audit’s time limits', () => {
  it('give the work’s result, or the fallback once the shared time is up', async () => {
    const limit = timeLimit(120);
    expect(await limit.or(() => after(1, 'read'), 'late')).toBe('read');
    expect(await limit.or(() => after(5_000, 'read'), 'late')).toBe('late');
    expect(limit.left()).toBe(0);
    let asked = false;
    expect(
      await limit.or(() => {
        asked = true;
        return after(1, 'read');
      }, 'late'),
    ).toBe('late');
    expect(asked).toBe(false);
  });

  it('pass on an error that comes in time', async () => {
    await expect(timeLimit(1_000).or(() => Promise.reject(new Error('refused')), 'late')).rejects.toThrow(
      'refused',
    );
  });
});

describe('work done a few at a time', () => {
  it('keeps the order and never goes over the limit', async () => {
    let running = 0;
    let most = 0;
    const doubled = await eachOf([5, 1, 4, 2, 3], 2, async (n) => {
      running += 1;
      most = Math.max(most, running);
      await after(n, null);
      running -= 1;
      return n * 2;
    });
    expect(doubled).toEqual([10, 2, 8, 4, 6]);
    expect(most).toBe(2);
    expect(await eachOf([], 5, () => Promise.resolve(1))).toEqual([]);
  });

  it('starts nothing more after one fails', async () => {
    const started: number[] = [];
    await expect(
      eachOf([1, 2, 3, 4], 1, (n) => {
        started.push(n);
        return n === 2 ? Promise.reject(new Error('no')) : Promise.resolve(n);
      }),
    ).rejects.toThrow('no');
    expect(started).toEqual([1, 2]);
  });
});

describe('a limit several audits share', () => {
  it('holds over all of them, gives turns in order, and is not used up by a failure', async () => {
    const inTurn = sharedLimit(2);
    let running = 0;
    let most = 0;
    const order: string[] = [];
    const call = (name: string, fails = false) =>
      inTurn(async () => {
        order.push(name);
        running += 1;
        most = Math.max(most, running);
        await after(2, null);
        running -= 1;
        if (fails) throw new Error(`${name} failed`);
        return name;
      });
    const results = await Promise.allSettled([
      ...['a1', 'a2', 'a3'].map((name) => call(name, name === 'a1')),
      ...['b1', 'b2'].map((name) => call(name)),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      'rejected',
      'fulfilled',
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ]);
    expect(order).toEqual(['a1', 'a2', 'a3', 'b1', 'b2']);
    expect(most).toBe(2);
    expect(await call('c1')).toBe('c1');
  });
});
