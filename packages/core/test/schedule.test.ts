import { describe, expect, it } from 'vitest';
import {
  DAILY_CHECK_HOUR_UTC,
  DAILY_RUNS_PER_CHECK,
  ENGINES,
  HOURS_PER_WEEK,
  RUNS_PER_CHECK,
  RUN_SPREAD_MINUTES,
  SCHEDULE_CATCH_UP_HOURS,
  TRACKING_DEVICE,
  answersPerCheck,
  dueHours,
  hourOfWeek,
  hourStart,
  isDueAt,
  monthlyAnswers,
  nextCheckAt,
  runNotBefore,
  runsPerCheck,
  seededRandom,
  slotForNewQuestion,
  slotHour,
  slotWeekday,
  weeklySlotOf,
} from '../src';

// Step 08 section 4.1: when tracked prompts are checked (F2-06, F2-07, F2-19, SP-37, FD-05).

/** Version-4 UUIDs from a seeded generator, so the spread checks are the same on every run. */
function uuids(count: number, seed: number): string[] {
  const random = seededRandom(seed);
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(random() * 16).toString(16)).join('');
  return Array.from(
    { length: count },
    () => `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(random() * 4)]}${hex(3)}-${hex(12)}`,
  );
}

describe('daily runs (FD-05, SP-37)', () => {
  it('runs daily prompts once a day and weekly prompts 3 times, on every engine', () => {
    expect(DAILY_RUNS_PER_CHECK).toBe(1);
    expect(runsPerCheck('daily')).toBe(1);
    expect(runsPerCheck('weekly')).toBe(RUNS_PER_CHECK);
    expect(answersPerCheck('weekly')).toBe(12);
    expect(answersPerCheck('daily')).toBe(ENGINES.length);
  });

  it('plans a Growth-sized project at 17,629 answers a month with daily prompts once a day', () => {
    // 270 weekly and 30 daily prompts (step 08 section 7's cost check).
    const once = monthlyAnswers({ weeklyPrompts: 270, dailyPrompts: 30 });
    expect(Math.round(once.weekly)).toBe(14_029);
    expect(once.daily).toBe(3_600);
    expect(Math.round(once.total)).toBe(17_629);
    // The requirements' example runs daily prompts 3 times a day.
    expect(Math.round(monthlyAnswers({ weeklyPrompts: 270, dailyPrompts: 30, dailyRuns: 3 }).total)).toBe(
      24_829,
    );
  });

  it('asks from a desktop at launch (FD-06)', () => {
    expect(TRACKING_DEVICE).toBe('desktop');
  });
});

describe('weekly slots (F2-06)', () => {
  it('gives each project a stable hour of the week from its id', () => {
    const id = '8d3b6b2e-4f0a-4c39-9d8e-2a1f7c5e9b10';
    expect(weeklySlotOf(id)).toBe(weeklySlotOf(id));
    expect(weeklySlotOf(id.toUpperCase())).toBe(weeklySlotOf(id));
    expect(weeklySlotOf(id)).toBeGreaterThanOrEqual(0);
    expect(weeklySlotOf(id)).toBeLessThan(HOURS_PER_WEEK);
  });

  it('spreads 20 projects across at least 5 weekdays', () => {
    for (const seed of [1, 2, 3, 20_261_216]) {
      const weekdays = new Set(uuids(20, seed).map((id) => slotWeekday(weeklySlotOf(id))));
      expect(weekdays.size, `seed ${seed}`).toBeGreaterThanOrEqual(5);
    }
  });

  it('spreads many projects evenly over the days and hours of the week', () => {
    const slots = uuids(14_000, 7).map(weeklySlotOf);
    const perDay = Array.from({ length: 7 }, (_, day) => slots.filter((s) => slotWeekday(s) === day).length);
    for (const count of perDay) expect(Math.abs(count - 2_000)).toBeLessThan(200);
    const perHour = Array.from({ length: 24 }, (_, hour) => slots.filter((s) => slotHour(s) === hour).length);
    for (const count of perHour) expect(Math.abs(count - 14_000 / 24)).toBeLessThan(120);
  });

  it('numbers hours of the week from Monday 00:00 UTC', () => {
    expect(hourOfWeek(new Date('2026-11-30T00:00:00Z'))).toBe(0); // a Monday
    expect(hourOfWeek(new Date('2026-12-02T10:59:59Z'))).toBe(2 * 24 + 10);
    expect(hourOfWeek(new Date('2026-12-06T23:30:00Z'))).toBe(167); // Sunday night
    expect(hourStart(new Date('2026-12-02T10:59:59.999Z')).toISOString()).toBe('2026-12-02T10:00:00.000Z');
  });
});

describe('when a prompt is due', () => {
  const wednesday10 = 2 * 24 + 10;

  it('checks weekly prompts in their slot only', () => {
    expect(isDueAt('weekly', wednesday10, new Date('2026-12-02T10:00:00Z'))).toBe(true);
    expect(isDueAt('weekly', wednesday10, new Date('2026-12-09T10:00:00Z'))).toBe(true);
    expect(isDueAt('weekly', wednesday10, new Date('2026-12-02T11:00:00Z'))).toBe(false);
    expect(isDueAt('weekly', wednesday10, new Date('2026-12-03T10:00:00Z'))).toBe(false);
  });

  it('checks daily prompts every day at the fixed hour', () => {
    for (const day of ['2026-11-30', '2026-12-02', '2026-12-06'])
      expect(isDueAt('daily', 0, new Date(`${day}T0${DAILY_CHECK_HOUR_UTC}:00:00Z`))).toBe(true);
    expect(isDueAt('daily', 0, new Date(`2026-12-02T0${DAILY_CHECK_HOUR_UTC + 1}:00:00Z`))).toBe(false);
  });

  it('looks at the current hour and the catch-up hours before it, oldest first', () => {
    const hours = dueHours(new Date('2026-12-02T10:41:00Z'));
    expect(hours).toHaveLength(SCHEDULE_CATCH_UP_HOURS + 1);
    expect(hours.at(-1)?.toISOString()).toBe('2026-12-02T10:00:00.000Z');
    expect(hours[0]?.toISOString()).toBe('2026-12-01T10:00:00.000Z');
  });

  it('spreads a check’s 3 runs inside its hour (40205)', () => {
    const hour = new Date('2026-12-02T10:00:00Z');
    expect([1, 2, 3].map((run) => runNotBefore(hour, run).toISOString())).toEqual([
      '2026-12-02T10:00:00.000Z',
      `2026-12-02T10:${RUN_SPREAD_MINUTES}:00.000Z`,
      `2026-12-02T10:${2 * RUN_SPREAD_MINUTES}:00.000Z`,
    ]);
    expect(() => runNotBefore(hour, 0)).toThrow(RangeError);
  });

  it('finds the next check after a time', () => {
    const from = new Date('2026-12-02T10:30:00Z');
    expect(nextCheckAt('weekly', wednesday10, from).toISOString()).toBe('2026-12-09T10:00:00.000Z');
    expect(nextCheckAt('weekly', wednesday10, new Date('2026-12-02T09:59:00Z')).toISOString()).toBe(
      '2026-12-02T10:00:00.000Z',
    );
    expect(nextCheckAt('daily', 0, from).toISOString()).toBe(
      `2026-12-03T0${DAILY_CHECK_HOUR_UTC}:00:00.000Z`,
    );
    expect(() => nextCheckAt('weekly', HOURS_PER_WEEK, from)).toThrow(RangeError);
  });
});

describe('shared questions (F2-07)', () => {
  it('gives a new question its project’s slot', () => {
    expect(slotForNewQuestion(2 * 24 + 10, false)).toBe(2 * 24 + 10);
  });

  it('puts a question a daily prompt asks at the daily hour of the project’s weekday, to share that day’s answer', () => {
    expect(slotForNewQuestion(2 * 24 + 10, true)).toBe(2 * 24 + DAILY_CHECK_HOUR_UTC);
  });
});
