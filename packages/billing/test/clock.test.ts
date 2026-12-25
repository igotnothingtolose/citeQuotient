import { describe, expect, it } from 'vitest';
import {
  addDays,
  chargeIsLate,
  dayOf,
  daysBetween,
  longDay,
  nextStep,
  periodFrom,
  startOfDay,
  type BillingStep,
  type Day,
  type RunningPlan,
} from '../src/index';

// What time does to a paid plan (step 15 sections 4.2 and 4.5 to 4.8). The requirements' example runs from
// 21 Nov to 20 Dec 2026 and renews on 21 Dec.

const STARTER = 1_179_882;
const GROWTH = 2_949_882;
const NOVEMBER = periodFrom('2026-11-21', 'month');

const plan = (over: Partial<RunningPlan> = {}): RunningPlan => ({
  status: 'active',
  period: NOVEMBER,
  paidUntil: NOVEMBER.end,
  ending: false,
  overdueSince: null,
  foundingUntil: null,
  changes: false,
  renewalInterval: 'month',
  renewalMinor: STARTER,
  mandateMinor: STARTER,
  asked: false,
  ...over,
});
/** At 00:05 in India, when the clock has just looked for the first time that day. */
const at = (day: Day) => new Date(startOfDay(day).getTime() + 5 * 60_000);

/** What a step does to a plan, as the database does it. */
function take(now: Date, { period, ...before }: RunningPlan, step: BillingStep): RunningPlan | null {
  const as = { period, ...before };
  switch (step) {
    case 'end':
    case 'pause':
      return null;
    case 'roll':
      return { ...as, period: periodFrom(dayOf(period.end), as.renewalInterval), changes: false };
    case 'overdue':
      return { ...as, status: 'past_due', overdueSince: now };
    case 'list_price':
      return { ...as, changes: true, foundingUntil: null, renewalMinor: STARTER };
    case 'stop_mandate':
      return { ...as, mandateMinor: null };
    case 'ask':
      return { ...as, asked: true };
  }
}

/** Every step a plan takes, day by day, when nobody pays and nothing else happens to it. */
function days(start: RunningPlan, from: Day, until: Day, pays: Readonly<Record<Day, Date>> = {}) {
  const taken: string[] = [];
  let now: RunningPlan | null = start;
  for (let day = from; now && daysBetween(day, until) >= 0; day = addDays(day, 1)) {
    const paid = pays[day];
    if (paid) now = { ...now, paidUntil: paid, status: 'active', overdueSince: null, asked: false };
    for (let step = nextStep(now, at(day)); now && step; step = now && nextStep(now, at(day))) {
      taken.push(`${longDay(day)}: ${step}`);
      expect(taken.length, 'the clock comes to rest').toBeLessThan(50);
      now = take(at(day), now, step);
    }
  }
  return taken;
}

describe('a plan that renews', () => {
  it('goes on by itself with a mandate, and waits while the bank is asked for the money', () => {
    expect(days(plan(), '2026-11-21', '2026-12-28')).toEqual(['21 Dec 2026: roll']);
    // Paid on the day it renews, it rolls on month after month.
    expect(
      days(plan(), '2026-11-21', '2027-02-20', {
        '2026-12-21': startOfDay('2027-01-21'),
        '2027-01-21': startOfDay('2027-02-21'),
      }),
    ).toEqual(['21 Dec 2026: roll', '21 Jan 2027: roll']);
  });

  it('is asked for 7 days ahead by a link, or 30 days for a year, and pauses on day 8 (F8-12, F8-14)', () => {
    const byLink = { mandateMinor: null, renewalMinor: GROWTH };
    expect(days(plan(byLink), '2026-11-21', '2027-01-31')).toEqual([
      '14 Dec 2026: ask',
      '21 Dec 2026: roll',
      '21 Dec 2026: overdue',
      '29 Dec 2026: pause',
    ]);
    const year = periodFrom('2026-11-21', 'year');
    expect(
      days(
        plan({ ...byLink, period: year, paidUntil: year.end, renewalInterval: 'year' }),
        '2027-10-01',
        '2028-01-31',
      ),
    ).toEqual(['22 Oct 2027: ask', '21 Nov 2027: roll', '21 Nov 2027: overdue', '29 Nov 2027: pause']);
  });

  it('has nothing asked of it once the next period is paid ahead of time', () => {
    const ahead = { '2026-12-16': startOfDay('2027-01-21') };
    expect(days(plan({ mandateMinor: null }), '2026-11-21', '2027-01-13', ahead)).toEqual([
      '14 Dec 2026: ask',
      '21 Dec 2026: roll',
    ]);
  });

  it('asks again after a page that could not be made or was not used, and not while one is open', () => {
    const due = plan({ mandateMinor: null });
    expect(nextStep(due, at('2026-12-15'))).toBe('ask');
    expect(nextStep({ ...due, asked: true }, at('2026-12-15'))).toBeNull();
    // Without the details an invoice needs, no page could be made.
    expect(nextStep({ ...due, renewalMinor: null }, at('2026-12-15'))).toBeNull();
  });
});

describe('a change that waits for the renewal (F8-13)', () => {
  it('has the old mandate stopped 3 days ahead, and the new price asked for by a page', () => {
    const smaller = plan({ mandateMinor: STARTER, renewalMinor: 353_882, changes: true });
    expect(days(smaller, '2026-11-21', '2026-12-22')).toEqual([
      '18 Dec 2026: stop_mandate',
      '18 Dec 2026: ask',
      '21 Dec 2026: roll',
      '21 Dec 2026: overdue',
    ]);
  });

  it('needs neither when the Owner has approved a mandate for the new price', () => {
    const smaller = plan({ mandateMinor: 353_882, renewalMinor: 353_882, changes: true });
    expect(days(smaller, '2026-11-21', '2026-12-22')).toEqual(['21 Dec 2026: roll']);
  });
});

describe('a cancelled plan (F8-13)', () => {
  it('runs to its last day, with its mandate stopped 3 days before', () => {
    expect(days(plan({ ending: true }), '2026-11-21', '2027-01-31')).toEqual([
      '18 Dec 2026: stop_mandate',
      '21 Dec 2026: end',
    ]);
    expect(days(plan({ ending: true, mandateMinor: null }), '2026-11-21', '2027-01-31')).toEqual([
      '21 Dec 2026: end',
    ]);
  });

  it('runs on through a period that was paid for ahead of time', () => {
    const ahead = plan({ ending: true, mandateMinor: null, paidUntil: startOfDay('2027-01-21') });
    expect(days(ahead, '2026-12-16', '2027-02-28')).toEqual(['21 Dec 2026: roll', '21 Jan 2027: end']);
  });

  it('ends at once when its period is not paid for, unless the bank is just being asked', () => {
    const december = periodFrom('2026-12-21', 'month');
    const unpaid = plan({ ending: true, period: december, paidUntil: december.start });
    expect(nextStep({ ...unpaid, mandateMinor: null }, at('2026-12-21'))).toBe('end');
    expect(nextStep(unpaid, at('2026-12-21'))).toBeNull();
    expect(
      nextStep({ ...unpaid, status: 'past_due', overdueSince: at('2026-12-22') }, at('2026-12-22')),
    ).toBe('end');
  });
});

describe('the end of a founding price (section 4.5, F8-11)', () => {
  const founding = { foundingUntil: '2028-12-21', mandateMinor: 707_882, renewalMinor: 707_882 };
  const last = periodFrom('2028-11-21', 'month');

  it('sets the list price for the first renewal after the 24 months, 30 days ahead', () => {
    const before = periodFrom('2028-10-21', 'month');
    const pays = { '2028-11-21': last.end, '2028-12-21': startOfDay('2029-01-21') };
    expect(
      days(plan({ ...founding, period: before, paidUntil: before.end }), '2028-10-21', '2028-12-21', pays),
    ).toEqual([
      '21 Nov 2028: roll',
      // The renewal is on 21 Dec, and 21 Nov is 30 days before it.
      '21 Nov 2028: list_price',
      '18 Dec 2028: stop_mandate',
      '18 Dec 2028: ask',
      '21 Dec 2028: roll',
    ]);
  });

  it('leaves alone a plan that ends or changes then, or renews once more at the founding price', () => {
    const inLast = plan({ ...founding, period: last, paidUntil: last.end });
    expect(nextStep(inLast, at('2028-11-25'))).toBe('list_price');
    expect(nextStep({ ...inLast, changes: true }, at('2028-11-25'))).toBeNull();
    expect(nextStep({ ...inLast, ending: true }, at('2028-11-25'))).toBeNull();
    expect(nextStep({ ...inLast, foundingUntil: '2028-12-22' }, at('2028-11-25'))).toBeNull();
  });
});

describe('a mandate at the renewal', () => {
  const due = startOfDay('2026-12-21');

  it('is given two days to be charged, and as long as the provider’s own month needs', () => {
    expect(chargeIsLate(due, null, at('2026-12-22'))).toBe(false);
    expect(chargeIsLate(due, null, at('2026-12-23'))).toBe(true);
    // The provider will charge it on the 24th: its month began later than ours.
    expect(chargeIsLate(due, startOfDay('2026-12-24'), at('2026-12-23'))).toBe(false);
    expect(chargeIsLate(due, startOfDay('2026-12-24'), at('2026-12-24'))).toBe(true);
    // One that comes a month later is not this one.
    expect(chargeIsLate(due, startOfDay('2027-01-21'), at('2026-12-23'))).toBe(true);
  });

  it('that charges another amount than the period costs is stopped even then', () => {
    const december = periodFrom('2026-12-21', 'month');
    const wrong = plan({ period: december, paidUntil: december.start, mandateMinor: GROWTH });
    expect(days(wrong, '2026-12-21', '2026-12-22')).toEqual([
      '21 Dec 2026: stop_mandate',
      '21 Dec 2026: overdue',
      '21 Dec 2026: ask',
    ]);
  });
});
