import { describe, expect, it } from 'vitest';
import { oneAtATime, throwAny } from '../src/parts';

// The parts of a job that looks every few seconds (steps 13 and 14).

describe('one part of a job', () => {
  it('is left to the look that is still busy with it', async () => {
    let finish = (): void => undefined;
    let runs = 0;
    const part = oneAtATime(async () => {
      runs += 1;
      await new Promise<void>((resolve) => (finish = resolve));
      return 3;
    });
    const first = part([]);
    expect(await part([])).toBe(0);
    expect(runs).toBe(1);
    finish();
    expect(await first).toBe(3);

    const second = part([]);
    expect(runs).toBe(2);
    finish();
    expect(await second).toBe(3);
  });

  it('keeps what goes wrong for the end, and is free again', async () => {
    const errors: unknown[] = [];
    let fails = true;
    const part = oneAtATime(() => (fails ? Promise.reject(new Error('no database')) : Promise.resolve(2)));
    expect(await part(errors)).toBe(0);
    expect(errors).toEqual([new Error('no database')]);
    fails = false;
    expect(await part(errors)).toBe(2);
    expect(errors).toHaveLength(1);
  });
});

describe('what went wrong in a job', () => {
  it('fails it with the one error, or with all of them', () => {
    expect(() => throwAny([], 'several')).not.toThrow();
    expect(() => throwAny([new TypeError('one')], 'several')).toThrow(new TypeError('one'));
    const errors = [new Error('one'), new Error('two')];
    expect(() => throwAny(errors, 'several')).toThrow(new AggregateError(errors, 'several'));
    expect(() => throwAny(['a word'], 'several')).toThrow('several');
  });
});
