import { ENGINES } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { repeatPlan } from '../src/commands';
import { dollars, ENDPOINTS } from '../src/engines';
import { brandRows, indianPromptRows, repeatPrompts, usUkPromptRows } from '../src/inputs';
import { costUnits, marketOfLocation, parseTag, planTasks, postCalls, tagOf } from '../src/plan';
import { buildMatchers, findBrands } from '../src/report';

describe('the 4-week repeat plan (step 02 section 4.1)', () => {
  const plan = repeatPlan();

  it('is 600 tasks a week: 50 prompts x 4 engines x 3 runs', () => {
    expect(plan).toHaveLength(600);
    expect(new Set(plan.map((t) => t.promptId)).size).toBe(50);
    for (const engine of ENGINES) expect(plan.filter((t) => t.engine === engine)).toHaveLength(150);
    expect(new Set(plan.map((t) => tagOf(t.promptId, t.engine, t.run))).size).toBe(600);
  });

  it('asks every engine at country level: India 2356, US 2840, UK 2826', () => {
    const codes = (prefixes: string) =>
      new Set(plan.filter((t) => prefixes.includes(t.promptId.charAt(0))).map((t) => t.body.location_code));
    expect(codes('ABC')).toEqual(new Set([2356]));
    expect(codes('DE')).toEqual(new Set([2840]));
    expect(codes('FG')).toEqual(new Set([2826]));
    // The original test used the Noida city code 1007826 for most Noida prompts; the repeat does not.
    expect(indianPromptRows().filter((p) => p.google_location_code === '1007826')).toHaveLength(8);
    expect(plan.some((t) => t.body.location_code === 1007826)).toBe(false);
  });

  it('uses en, the standard queue and 3 runs, with no pingback URL', () => {
    for (const task of plan) {
      expect(task.body).toMatchObject({ language_code: 'en', priority: 1 });
      expect(task.body).not.toHaveProperty('pingback_url');
      expect(task.queue).toBe('standard');
    }
    expect(new Set(plan.map((t) => t.run))).toEqual(new Set([1, 2, 3]));
  });

  it('sends desktop to the Google engines only, and the engine settings run_test.py sends', () => {
    const body = (engine: string) => plan.find((t) => t.engine === engine)?.body ?? {};
    expect(body('chatgpt')).toMatchObject({ force_web_search: true });
    expect(body('chatgpt')).not.toHaveProperty('device');
    expect(body('gemini')).not.toHaveProperty('device');
    expect(body('gemini')).not.toHaveProperty('force_web_search');
    expect(body('ai_overview')).toMatchObject({ load_async_ai_overview: true, depth: 10, device: 'desktop' });
    expect(body('ai_mode')).toMatchObject({ device: 'desktop' });
  });

  it('tags each task prompt|engine|run, as run_test.py does', () => {
    const first = plan.find((t) => t.promptId === 'A01' && t.engine === 'ai_mode' && t.run === 2);
    expect(first?.body).toMatchObject({ keyword: 'best marketing agency in noida', tag: 'A01|ai_mode|2' });
    expect(parseTag('A01|ai_mode|2')).toEqual({ promptId: 'A01', engine: 'ai_mode', run: 2 });
    expect(parseTag('nonsense')).toBeUndefined();
  });

  it('posts in 8 calls of 75 tasks: one engine per call, never more than 100', () => {
    const calls = postCalls(plan);
    expect(calls.map((c) => [c.engine, c.tasks.length])).toEqual([
      ['chatgpt', 100],
      ['chatgpt', 50],
      ['gemini', 100],
      ['gemini', 50],
      ['ai_overview', 100],
      ['ai_overview', 50],
      ['ai_mode', 100],
      ['ai_mode', 50],
    ]);
    for (const call of calls) expect(call.tasks.every((t) => t.engine === call.engine)).toBe(true);
  });

  it('costs $0.72 a week, $2.88 for the 4 weeks, as the step file plans', () => {
    expect(costUnits(plan)).toBe(7200);
    expect(dollars(costUnits(plan))).toBe('$0.72');
    expect(dollars(4 * costUnits(plan))).toBe('$2.88');
  });

  it('builds priority, mobile and Hindi variants of the same tasks', () => {
    const prompts = repeatPrompts().slice(0, 1);
    const [priority] = planTasks(prompts, {
      queue: 'priority',
      pingbackUrl: 'https://x.test/p?id=$id&tag=$tag',
    });
    expect(priority?.body).toMatchObject({ priority: 2, pingback_url: 'https://x.test/p?id=$id&tag=$tag' });
    expect(costUnits(planTasks(prompts, { queue: 'priority' }))).toBe(12 * 24);
    const mobile = planTasks(prompts, {
      engines: ['ai_overview', 'ai_mode'],
      device: 'mobile',
      languageCode: 'hi',
    });
    expect(mobile.map((t) => t.body.device)).toEqual(Array(6).fill('mobile'));
    expect(new Set(mobile.map((t) => t.body.language_code))).toEqual(new Set(['hi']));
  });

  it('knows every engine endpoint and refuses a location code outside the three markets', () => {
    for (const engine of ENGINES) {
      expect(ENDPOINTS[engine].get('12041753-3391-0626-0000-2d89df997c2a')).toMatch(
        /\/task_get\/advanced\/12041753-/,
      );
      expect(ENDPOINTS[engine].live).toMatch(/\/live\/advanced$/);
    }
    expect(marketOfLocation('2840')).toBe('US');
    expect(() => marketOfLocation('1007826')).toThrow(/not a Phase 1 market/);
  });
});

describe('the US and UK prompts and brands (approved 14 Dec 2026)', () => {
  const prompts = usUkPromptRows();
  const brands = brandRows();

  it('has 10 US and 10 UK prompts in prompts.csv columns, all in English', () => {
    expect(prompts).toHaveLength(20);
    expect(Object.keys(prompts[0] ?? {})).toEqual([
      'id',
      'category',
      'language',
      'prompt',
      'google_location_code',
    ]);
    expect(prompts.filter((p) => p.google_location_code === '2840').map((p) => p.id)).toEqual([
      'D01',
      'D02',
      'D03',
      'D04',
      'D05',
      'E01',
      'E02',
      'E03',
      'E04',
      'E05',
    ]);
    expect(prompts.filter((p) => p.google_location_code === '2826')).toHaveLength(10);
    expect(new Set(prompts.map((p) => p.language))).toEqual(new Set(['en']));
  });

  it('has a brand list for every prompt category, with no duplicates', () => {
    const categories = new Set(brands.map((b) => b.category));
    for (const prompt of [...indianPromptRows(), ...prompts]) expect(categories).toContain(prompt.category);
    for (const category of ['crm_us', 'crm_uk', 'skincare_us', 'skincare_uk']) {
      const names = brands.filter((b) => b.category === category).map((b) => b.brand);
      expect(new Set(names).size, category).toBe(names.length);
    }
    for (const brand of brands) expect(['yes', 'no']).toContain(brand.match_case);
  });

  it('matches spelling variants and keeps word-like names case-sensitive', () => {
    const skincare = buildMatchers(brands).get('skincare_uk') ?? [];
    expect(findBrands('Try Avene, Paula’s Choice and L’Oreal Paris', skincare)).toEqual([
      'Avène',
      "Paula's Choice",
      "L'Oréal Paris",
    ]);
    expect(findBrands('a dove of peace, Bubble in bubble wrap', skincare)).toEqual(['Bubble']);
    const crm = buildMatchers(brands).get('crm_us') ?? [];
    expect(findBrands('to close the deal in a nutshell', crm)).toEqual([]);
    expect(findBrands('Close CRM and Nutshell', crm)).toEqual(['Close CRM', 'Nutshell']);
  });
});
