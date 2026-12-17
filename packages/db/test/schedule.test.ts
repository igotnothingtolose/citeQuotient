import { slotKey } from '@cq/adapters';
import { DAILY_CHECK_HOUR_UTC, ENGINES, dueHours } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { checkRuns, dueChecks, questionOf, type TrackedPrompt } from '../src/pipeline';

// The scheduler's pure parts (step 08 section 4.1): which checks are due, and what each asks for.

const prompt = (over: Partial<TrackedPrompt> = {}): TrackedPrompt => ({
  prompt_version_id: '11111111-1111-4111-8111-111111111111',
  workspace_id: '22222222-2222-4222-8222-222222222222',
  project_id: '33333333-3333-4333-8333-333333333333',
  text: 'best CRM for small business in India',
  language: 'en',
  country: 'IN',
  schedule: 'weekly',
  is_branded: false,
  created_at: '2026-11-01T00:00:00.000Z',
  ...over,
});

const WEDNESDAY_10 = 2 * 24 + 10;

describe('due checks (F2-06)', () => {
  it('finds a weekly prompt in its slot, and a daily prompt at the daily hour', () => {
    const weekly = prompt();
    const daily = prompt({ prompt_version_id: '44444444-4444-4444-8444-444444444444', schedule: 'daily' });
    const slots = new Map([[weekly.prompt_version_id, WEDNESDAY_10]]);
    const due = dueChecks([weekly, daily], slots, dueHours(new Date('2026-12-02T10:05:00Z')));
    expect(due.map((check) => [check.prompt.schedule, check.hour.toISOString()])).toEqual([
      ['daily', `2026-12-02T0${DAILY_CHECK_HOUR_UTC}:00:00.000Z`],
      ['weekly', '2026-12-02T10:00:00.000Z'],
    ]);
  });

  it('never checks a version for an hour before it existed', () => {
    const edited = prompt({ created_at: '2026-12-02T15:00:00.000Z' });
    const slots = new Map([[edited.prompt_version_id, WEDNESDAY_10]]);
    expect(dueChecks([edited], slots, dueHours(new Date('2026-12-02T16:00:00Z')))).toEqual([]);
    // Created within its slot's hour: checked in it.
    const added = prompt({ created_at: '2026-12-02T10:05:00.000Z' });
    expect(dueChecks([added], slots, dueHours(new Date('2026-12-02T10:06:00Z')))).toHaveLength(1);
  });

  it('skips a weekly prompt without a slot', () => {
    expect(dueChecks([prompt()], new Map(), dueHours(new Date('2026-12-02T10:05:00Z')))).toEqual([]);
  });
});

describe('a check’s runs (F2-06, SP-16, FD-05)', () => {
  const hour = new Date('2026-12-02T10:00:00Z');

  it('asks every engine for 3 runs on the standard queue, keyed to the slot’s hour, 20 minutes apart', () => {
    const runs = checkRuns({ prompt: prompt(), hour }, 'check-1', new Date('2026-12-02T10:01:00Z'));
    expect(runs).toHaveLength(12);
    expect(new Set(runs.map((run) => run.request.engine))).toEqual(new Set(ENGINES));
    for (const run of runs) {
      expect(run).toMatchObject({ queue: 'standard', checkId: 'check-1', at: hour });
      expect(run.request).toMatchObject({ location_code: 2356, language_code: 'en', device: 'desktop' });
    }
    const onTime = checkRuns({ prompt: prompt(), hour }, 'check-1', hour);
    expect(
      onTime.filter((run) => run.request.engine === 'gemini').map((run) => run.notBefore?.toISOString()),
    ).toEqual(['2026-12-02T10:00:00.000Z', '2026-12-02T10:20:00.000Z', '2026-12-02T10:40:00.000Z']);
    // Opened a minute into the hour, the runs keep their 20 minutes apart from then.
    expect(
      runs.filter((run) => run.request.engine === 'gemini').map((run) => run.notBefore?.toISOString()),
    ).toEqual(['2026-12-02T10:01:00.000Z', '2026-12-02T10:21:00.000Z', '2026-12-02T10:41:00.000Z']);
  });

  it('asks once a day for a daily prompt', () => {
    const runs = checkRuns({ prompt: prompt({ schedule: 'daily' }), hour }, 'check-2', hour);
    expect(runs.map((run) => run.runIndex)).toEqual([1, 1, 1, 1]);
  });

  it('spreads a late check’s runs from now, keeping the slot’s hour for sharing', () => {
    const late = new Date('2026-12-02T13:30:00Z');
    const runs = checkRuns({ prompt: prompt(), hour }, 'check-3', late);
    expect(runs.every((run) => run.at === hour)).toBe(true);
    expect([...new Set(runs.map((run) => run.notBefore?.toISOString()))]).toEqual([
      '2026-12-02T13:30:00.000Z',
      '2026-12-02T13:50:00.000Z',
      '2026-12-02T14:10:00.000Z',
    ]);
  });

  it('asks Hindi and Hinglish prompts with language code en (D13) in their country', () => {
    expect(questionOf(prompt({ language: 'hinglish', country: 'UK' }))).toMatchObject({
      language_code: 'en',
      location_code: 2826,
    });
    expect(slotKey(questionOf(prompt({ language: 'hi' })))).toBe(slotKey(questionOf(prompt())));
  });
});
