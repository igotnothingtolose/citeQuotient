import type { StoredBrand } from '@cq/core';
import { describe, expect, it } from 'vitest';
import {
  answersTitle,
  brandsWords,
  excerpt,
  promptChecksBehind,
  rollupChecksBehind,
} from '../../lib/tracking/answers';
import { ALL_ANSWERS } from '../../lib/tracking/filters';
import type { CheckRow, PromptRow } from '../../lib/supabase/database';

/*
 * The answers behind a number (F2-17) are the answers of the checks the number was computed from:
 * the same weekly checks, each daily prompt's last 3 days, and the same branded split.
 */

const WEEK = '2026-11-30';

function check(id: string, prompt: string, scheduled: string, extra: Partial<CheckRow> = {}): CheckRow {
  return {
    id,
    workspace_id: 'w',
    project_id: 'p',
    prompt_version_id: prompt,
    scheduled_for: scheduled,
    posted_at: scheduled,
    closed_at: scheduled,
    status: 'complete',
    runs_expected: 12,
    runs_returned: 12,
    is_branded: false,
    created_at: scheduled,
    ...extra,
  };
}

const versions = new Map<string, Pick<PromptRow, 'intent' | 'language' | 'schedule'>>([
  ['weekly-price', { intent: 'price', language: 'en', schedule: 'weekly' }],
  ['weekly-hindi', { intent: 'discovery', language: 'hi', schedule: 'weekly' }],
  ['daily', { intent: 'discovery', language: 'en', schedule: 'daily' }],
  ['branded', { intent: 'brand', language: 'en', schedule: 'weekly' }],
]);

const daily = ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'].map(
  (day, index) => check(`d${index}`, 'daily', `${day}T02:00:00Z`, { runs_expected: 4, runs_returned: 4 }),
);
const week = [
  check('w-price', 'weekly-price', '2026-12-01T09:00:00Z'),
  check('w-hindi', 'weekly-hindi', '2026-12-01T09:00:00Z'),
  check('w-branded', 'branded', '2026-12-01T09:00:00Z', { is_branded: true }),
  ...daily.slice(2),
];

describe('the checks behind a roll-up', () => {
  it('reads the headline’s weekly checks and a daily prompt’s last 3 days of the week', () => {
    expect(rollupChecksBehind(week, versions, ALL_ANSWERS).map((c) => c.id)).toEqual([
      'w-price',
      'w-hindi',
      'd3',
      'd4',
      'd5',
    ]);
  });

  it('reads only branded checks for the branded panel, and narrows by intent or language', () => {
    expect(rollupChecksBehind(week, versions, { ...ALL_ANSWERS, branded: true }).map((c) => c.id)).toEqual([
      'w-branded',
    ]);
    expect(rollupChecksBehind(week, versions, { ...ALL_ANSWERS, intent: 'price' }).map((c) => c.id)).toEqual([
      'w-price',
    ]);
    expect(rollupChecksBehind(week, versions, { ...ALL_ANSWERS, language: 'hi' }).map((c) => c.id)).toEqual([
      'w-hindi',
    ]);
  });

  it('follows the check’s own branded mark, as the metric layer does (F2-03)', () => {
    const remarked = check('w-price-2', 'weekly-price', '2026-12-02T09:00:00Z', { is_branded: true });
    expect(
      rollupChecksBehind([...week, remarked], versions, { ...ALL_ANSWERS, branded: true }).map((c) => c.id),
    ).toEqual(['w-branded', 'w-price-2']);
  });
});

describe('the checks behind one prompt’s number', () => {
  it('reads a weekly prompt’s latest check of the week', () => {
    const pool = [
      check('a', 'weekly-price', '2026-11-30T09:00:00Z'),
      check('b', 'weekly-price', '2026-12-02T09:00:00Z'),
      check('next-week', 'weekly-price', '2026-12-07T09:00:00Z'),
    ];
    expect(promptChecksBehind(pool, false, { week: WEEK }).map((c) => c.id)).toEqual(['b']);
    expect(promptChecksBehind(pool, false, { check: 'a' }).map((c) => c.id)).toEqual(['a']);
  });

  it('reads a daily prompt’s last 3 days, reaching back before the week', () => {
    expect(promptChecksBehind(daily.slice(0, 3), true, { week: WEEK }).map((c) => c.id)).toEqual([
      'd0',
      'd1',
      'd2',
    ]);
    expect(promptChecksBehind(daily, true, { check: 'd3' }).map((c) => c.id)).toEqual(['d1', 'd2', 'd3']);
    expect(promptChecksBehind(daily, true, { check: 'missing' })).toEqual([]);
    expect(promptChecksBehind([], true, { week: WEEK })).toEqual([]);
  });
});

describe('the list’s words', () => {
  const brand = (position: number, name: string): StoredBrand => ({
    position,
    brand_id: null,
    name,
    role: 'unknown',
    first_offset: 0,
    mention_count: 1,
    spans: [],
    sentiment: null,
    phrases: [],
    found_by: 'alias',
  });

  it('names the brands in order', () => {
    expect(brandsWords([brand(2, 'Corvana'), brand(1, 'PipeLoop')])).toBe('1. PipeLoop · 2. Corvana');
    expect(brandsWords([])).toBeNull();
    expect(brandsWords(null)).toBeNull();
  });

  it('says what the list holds', () => {
    expect(answersTitle(ALL_ANSWERS, {})).toBe('Answers');
    expect(
      answersTitle(
        { ...ALL_ANSWERS, engine: 'gemini', brand: 'b', phrase: 'generous free plan' },
        { brand: 'Briskly', prompt: 'best CRM for small business in India' },
      ),
    ).toBe(
      'Answers naming Briskly that call it “generous free plan” on Gemini to “best CRM for small business in India”',
    );
    expect(answersTitle({ ...ALL_ANSWERS, branded: true }, {})).toBe('Branded answers');
  });

  it('starts an answer as plain text, never as markup', () => {
    expect(excerpt('## Best CRMs\n\n1. **PipeLoop** — [site](https://pipeloop.example) ![logo](x.png)')).toBe(
      'Best CRMs 1. PipeLoop — site',
    );
    expect(excerpt('word '.repeat(100), 20)).toBe('word word word word…');
    expect(excerpt(null)).toBe('');
  });
});
