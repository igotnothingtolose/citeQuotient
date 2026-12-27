import { addDays, addMonths, daysBetween, type Day } from '@cq/billing';
import { describe, expect, it } from 'vitest';
import { moveBack, type PlanDates, type PlanDay } from '../src/smoke/plan-days';

/*
 * The moved calendar of `pnpm billing:scenario`. A founder may run it on any day, so every day of two years is
 * tried, with a 29 February among them.
 */

const EVERY_DAY = Array.from({ length: 731 }, (_, days) => addDays('2026-12-27', days));
const dateOf = (day: Day) => Number(day.slice(8));

/** A plan that was paid for by the month on a day. */
const paidOn = (day: Day): PlanDates => ({
  interval: 'month',
  start: day,
  end: addMonths(day, 1),
  paidUntil: addMonths(day, 1),
  overdue: null,
  closes: null,
});

/** Moves a plan and gives it back with its new dates; the same day asked for again moves nothing. */
function moved(plan: PlanDates, day: PlanDay, today: Day): PlanDates & { by: number; anchor: number } {
  const to = moveBack(plan, day, today);
  if (!to) throw new Error(`nothing was moved on ${today}`);
  const back = (at: Day | null) => at && addDays(at, -to.by);
  const after = { ...plan, ...to, overdue: back(plan.overdue), closes: back(plan.closes) };
  expect(moveBack(after, day, today)).toBeNull();
  // A period is as long as the calendar has it, from its day of the month to the next.
  expect(after.end).toBe(addMonths(after.start, 1, after.anchor));
  expect(after.start).toBe(addMonths(after.end, -1, after.anchor));
  return after;
}
/** The worker begins the next period. */
const rolled = (plan: PlanDates, anchor: number): PlanDates => ({
  ...plan,
  start: plan.end,
  end: addMonths(plan.end, 1, anchor),
});

describe('a plan’s dates, moved back until its day has come', () => {
  it('puts its renewal on today, and then today on day 10', () => {
    for (const today of EVERY_DAY) {
      const renews = moved(paidOn(today), { is: 'renewal', n: 0 }, today);
      expect([renews.end, renews.paidUntil, renews.anchor]).toEqual([today, today, dateOf(today)]);
      expect(renews.by).toBe(daysBetween(today, addMonths(today, 1)));

      const next = rolled(renews, renews.anchor);
      expect(next.start).toBe(today);
      const tenth = moved({ ...next, paidUntil: next.end }, { is: 'day', n: 10 }, today);
      expect([tenth.by, daysBetween(tenth.start, today), tenth.paidUntil]).toEqual([9, 9, tenth.end]);
    }
  });

  it('puts its renewal a few days ahead, and keeps what is paid ahead', () => {
    for (const today of EVERY_DAY) {
      const week = moved(paidOn(today), { is: 'renewal', n: 7 }, today);
      expect([daysBetween(today, week.end), week.paidUntil]).toEqual([7, week.end]);
      const days = moved(week, { is: 'renewal', n: 3 }, today);
      expect([days.by, daysBetween(today, days.end)]).toEqual([4, 3]);

      const ahead = { ...days, paidUntil: addMonths(days.end, 1, days.anchor) };
      const renews = moved(ahead, { is: 'renewal', n: 0 }, today);
      expect(renews.end).toBe(today);
      expect(rolled(renews, renews.anchor)).toMatchObject({ start: today, end: renews.paidUntil });
      // Or straight to a day of the period that is paid for and has not begun.
      const tenth = moved(ahead, { is: 'day', n: 10 }, today);
      const next = rolled(tenth, tenth.anchor);
      expect([daysBetween(next.start, today), next.end]).toEqual([9, tenth.paidUntil]);
    }
  });

  it('never goes further back than the day the period began', () => {
    for (const today of EVERY_DAY) {
      const plan = paidOn(today);
      const length = daysBetween(plan.start, plan.end);
      const to = moveBack(plan, { is: 'renewal', n: 30 }, today);
      if (length <= 30) expect(to).toBeNull();
      else expect(to).toMatchObject({ by: 1, start: addDays(today, -1) });
    }
    // A renewal in 30 days is further off than February is long, so today is its first day.
    const february = moved(
      { ...paidOn('2027-02-08'), end: '2027-04-08', paidUntil: '2027-04-08' },
      { is: 'renewal', n: 30 },
      '2027-02-08',
    );
    expect([february.start, february.end]).toEqual(['2027-02-08', '2027-03-08']);
  });

  it('counts from the day a renewal failed, and to the day the data goes', () => {
    for (const today of EVERY_DAY) {
      // The renewal was yesterday and failed today.
      const start = addDays(today, -1);
      const failed = { ...paidOn(start), paidUntil: start, overdue: today };
      const third = moved(failed, { is: 'overdue', n: 3 }, today);
      expect(third).toMatchObject({ by: 3, start: addDays(today, -4), overdue: addDays(today, -3) });
      expect(third.paidUntil).toBe(third.start);

      const closes = addDays(today, 30);
      const week = moved({ ...third, closes }, { is: 'closing', n: 7 }, today);
      expect(week).toMatchObject({ by: 23, closes: addDays(today, 7) });
      expect(week.paidUntil).toBe(week.start);
    }
    expect(moveBack(paidOn('2027-01-05'), { is: 'overdue', n: 1 }, '2027-01-05')).toBeNull();
    expect(moveBack(paidOn('2027-01-05'), { is: 'closing', n: 0 }, '2027-01-05')).toBeNull();
  });

  it('knows a year that was paid at once', () => {
    const year = {
      ...paidOn('2027-01-31'),
      interval: 'year',
      end: '2028-01-31',
      paidUntil: '2028-01-31',
    } as const;
    expect(moveBack(year, { is: 'renewal', n: 30 }, '2027-01-31')).toEqual({
      by: 335,
      start: '2026-03-02',
      end: '2027-03-02',
      anchor: 2,
      paidUntil: '2027-03-02',
    });
  });
});
