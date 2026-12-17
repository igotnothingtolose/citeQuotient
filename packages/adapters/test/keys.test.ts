import { describe, expect, it } from 'vitest';
import { cacheKey, hourBucket, parseTag, slotKey, tagFor, uniqueKey, type AnswerRequest } from '../src';

const request: AnswerRequest = {
  engine: 'chatgpt',
  prompt_text: 'best crm for real estate in india',
  location_code: 2356,
  language_code: 'en',
  device: 'desktop',
};
const at = new Date('2026-12-15T09:05:00Z');
const TASK_ID = '0f8b6c1e-2d3a-4b5c-8d9e-0a1b2c3d4e5f';

describe('cache key (section 4.6)', () => {
  it('is the same for the same question in the same UTC hour, in any workspace', () => {
    expect(cacheKey(request, at)).toMatch(/^[0-9a-f]{64}$/);
    expect(cacheKey(request, new Date('2026-12-15T09:59:59.999Z'))).toBe(cacheKey(request, at));
  });

  it('trims only leading and trailing spaces from the prompt', () => {
    expect(cacheKey({ ...request, prompt_text: '  best crm for real estate in india \n' }, at)).toBe(
      cacheKey(request, at),
    );
    expect(cacheKey({ ...request, prompt_text: 'best crm for real  estate in india' }, at)).not.toBe(
      cacheKey(request, at),
    );
    expect(cacheKey({ ...request, prompt_text: 'Best crm for real estate in india' }, at)).not.toBe(
      cacheKey(request, at),
    );
  });

  it('changes with the engine, location, language, device and hour', () => {
    const base = cacheKey(request, at);
    expect(cacheKey({ ...request, engine: 'gemini' }, at)).not.toBe(base);
    expect(cacheKey({ ...request, location_code: 2840 }, at)).not.toBe(base);
    expect(cacheKey({ ...request, language_code: 'hi' }, at)).not.toBe(base);
    expect(cacheKey({ ...request, device: 'mobile' }, at)).not.toBe(base);
    expect(cacheKey(request, new Date('2026-12-15T10:00:00Z'))).not.toBe(base);
  });

  it('buckets by the UTC hour', () => {
    expect(hourBucket(new Date('2026-12-15T23:30:00+05:30'))).toBe('2026-12-15T18');
    expect(() => hourBucket(new Date(Number.NaN))).toThrow(RangeError);
  });
});

describe('slot key (step 08, F2-07)', () => {
  it('names the question whatever the engine and hour, so every project asking it shares a slot', () => {
    expect(slotKey(request)).toMatch(/^[0-9a-f]{64}$/);
    expect(slotKey({ ...request, engine: 'gemini' } as AnswerRequest)).toBe(slotKey(request));
    expect(slotKey({ ...request, prompt_text: `  ${request.prompt_text} ` })).toBe(slotKey(request));
    expect(slotKey(request)).not.toBe(cacheKey(request, at));
  });

  it('changes with the prompt, location, language and device', () => {
    const base = slotKey(request);
    expect(slotKey({ ...request, prompt_text: 'best crm for real estate in India' })).not.toBe(base);
    expect(slotKey({ ...request, location_code: 2840 })).not.toBe(base);
    expect(slotKey({ ...request, language_code: 'hi' })).not.toBe(base);
    expect(slotKey({ ...request, device: 'mobile' })).not.toBe(base);
  });
});

describe('unique key (section 4.3)', () => {
  it('is the shared unit plus the attempt', () => {
    const key = cacheKey(request, at);
    expect(uniqueKey(key, 2)).toBe(`${key}.r2.a1`);
    expect(uniqueKey(key, 2, 2)).toBe(`${key}.r2.a2`);
    expect(uniqueKey(key, 1)).not.toBe(uniqueKey(key, 2));
  });

  it('refuses anything but a cache key, a run from 1 and an attempt from 1', () => {
    const key = cacheKey(request, at);
    expect(() => uniqueKey('not-a-key', 1)).toThrow(RangeError);
    expect(() => uniqueKey(key, 0)).toThrow(RangeError);
    expect(() => uniqueKey(key, 1, 0)).toThrow(RangeError);
  });
});

describe('tags (section 4.3)', () => {
  it('carry our task id, the engine and the run, well inside 255 characters', () => {
    const tag = tagFor(TASK_ID, 'ai_overview', 3);
    expect(tag).toBe(`${TASK_ID}|ai_overview|3`);
    expect(tag.length).toBeLessThanOrEqual(255);
    expect(parseTag(tag)).toEqual({ taskId: TASK_ID, engine: 'ai_overview', runIndex: 3 });
  });

  it("reads nothing from tags this pipeline did not write, such as step 02's", () => {
    expect(parseTag('A01|chatgpt|1')).toBeNull();
    expect(parseTag('preflight')).toBeNull();
    expect(parseTag('')).toBeNull();
    expect(parseTag(undefined)).toBeNull();
    expect(parseTag(`${TASK_ID}|perplexity|1`)).toBeNull();
    expect(parseTag(`${TASK_ID}|chatgpt|0`)).toBeNull();
    expect(parseTag(`${TASK_ID}|chatgpt|1|extra`)).toBeNull();
  });

  it('refuses to tag anything but our task id', () => {
    expect(() => tagFor('A01', 'chatgpt', 1)).toThrow(RangeError);
  });
});
