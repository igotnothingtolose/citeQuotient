import { describe, expect, it } from 'vitest';
import {
  changeWhen,
  dayOf,
  foundingNoticeOn,
  foundingUntil,
  linkOn,
  listPriceFrom,
  periodFrom,
  progress,
  providerMustKnow,
  quoteUpgrade,
  reminderOn,
  type Terms,
} from '../src/index';

const terms = (planId: 'starter' | 'growth', interval: 'month' | 'year'): Terms => ({
  planId,
  rank: planId === 'starter' ? 30 : 40,
  interval,
  priceMinor: {
    starter: { month: 999_900, year: 9_999_000 },
    growth: { month: 2_499_900, year: 24_999_000 },
  }[planId][interval],
});
const at = (day: string, time = '10:00') => new Date(`${day}T${time}:00+05:30`);

describe('when a change takes effect (F8-13)', () => {
  it('starts a bigger plan now, and a smaller one at the renewal', () => {
    expect(changeWhen(terms('starter', 'month'), terms('growth', 'month'))).toBe('now');
    expect(changeWhen(terms('starter', 'month'), terms('growth', 'year'))).toBe('now');
    expect(changeWhen(terms('starter', 'year'), terms('growth', 'year'))).toBe('now');
    expect(changeWhen(terms('growth', 'month'), terms('starter', 'month'))).toBe('renewal');
    expect(changeWhen(terms('growth', 'year'), terms('starter', 'year'))).toBe('renewal');
    expect(changeWhen(terms('growth', 'month'), terms('starter', 'year'))).toBe('renewal');
  });

  it('starts a year paid at once now, and goes back to months at the renewal, whatever the plan', () => {
    expect(changeWhen(terms('starter', 'month'), terms('starter', 'year'))).toBe('now');
    expect(changeWhen(terms('starter', 'year'), terms('starter', 'month'))).toBe('renewal');
    expect(changeWhen(terms('starter', 'year'), terms('growth', 'month'))).toBe('renewal');
    expect(changeWhen(terms('starter', 'month'), terms('starter', 'month'))).toBe('same');
  });
});

describe('what an upgrade costs now (F8-16)', () => {
  const period = periodFrom('2026-11-21', 'month');

  it('is the days left at the difference, and keeps the period', () => {
    const quote = quoteUpgrade(terms('starter', 'month'), terms('growth', 'month'), period, at('2026-12-08'));
    // Day 18 of 30: 12 ÷ 30 × (₹24,999 − ₹9,999) = ₹6,000.
    expect(quote).toEqual({ day: 18, days: 30, left: 12, netMinor: 600_000, creditMinor: null, period });
  });

  it('counts the days as they are in India', () => {
    const quote = (moment: Date) =>
      quoteUpgrade(terms('starter', 'month'), terms('growth', 'month'), period, moment).day;
    expect(quote(at('2026-11-21', '00:00'))).toBe(1);
    expect(quote(at('2026-12-07', '23:59'))).toBe(17);
    expect(quote(at('2026-12-08', '00:00'))).toBe(18);
  });

  it('is nothing on the last day, and once the period is over', () => {
    const cost = (moment: Date) =>
      quoteUpgrade(terms('starter', 'month'), terms('growth', 'month'), period, moment).netMinor;
    expect(cost(at('2026-12-20'))).toBe(0);
    expect(cost(at('2026-12-21'))).toBe(0);
  });

  it('is a year less what was paid for today and after, when the year starts today', () => {
    const quote = quoteUpgrade(terms('starter', 'month'), terms('growth', 'year'), period, at('2026-12-08'));
    // 13 of 30 days are left, today among them: 13 ÷ 30 × ₹9,999 = ₹4,332.90.
    expect(quote.creditMinor).toBe(433_290);
    expect(quote.netMinor).toBe(24_999_000 - 433_290);
    expect(quote.period).toEqual(periodFrom('2026-12-08', 'year'));
    const firstDay = quoteUpgrade(
      terms('starter', 'month'),
      terms('starter', 'year'),
      period,
      at('2026-11-21'),
    );
    expect(firstDay.creditMinor).toBe(999_900);
    const tooLate = quoteUpgrade(
      terms('starter', 'month'),
      terms('starter', 'year'),
      period,
      at('2026-12-21'),
    );
    expect(tooLate.creditMinor).toBe(0);
  });

  it('is prorated over a year too', () => {
    const year = periodFrom('2026-11-21', 'year');
    const quote = quoteUpgrade(terms('starter', 'year'), terms('growth', 'year'), year, at('2027-05-22'));
    // Day 183 of 365: 182 ÷ 365 × (₹2,49,990 − ₹99,990).
    expect(quote).toMatchObject({ day: 183, days: 365, left: 182, netMinor: 7_479_452 });
  });

  it('says how far a period has come', () => {
    expect(progress(period, at('2026-12-08'))).toEqual({ day: 18, days: 30 });
  });
});

describe('the founding price (F8-11)', () => {
  it('is kept for 24 months, and the list price counts from the next renewal', () => {
    const until = foundingUntil('2026-12-21');
    expect(until).toBe('2028-12-21');
    expect(listPriceFrom(until, periodFrom('2028-10-21', 'month'), 'month', 21)).toBe('2028-12-21');
    expect(listPriceFrom(until, periodFrom('2028-11-21', 'month'), 'month', 21)).toBe('2028-12-21');
    expect(foundingNoticeOn('2028-12-21')).toBe('2028-11-21');
  });

  it('never ends inside a period that is paid for', () => {
    // A year that began in May 2028 keeps its price to its end in 2029.
    expect(listPriceFrom('2028-12-21', periodFrom('2028-05-10', 'year'), 'year', 10)).toBe('2029-05-10');
    // Renewals on the 10th: the first after 21 December is in January.
    expect(listPriceFrom('2028-12-21', periodFrom('2028-11-10', 'month'), 'month', 10)).toBe('2029-01-10');
  });
});

describe('renewals by a payment link (F8-12)', () => {
  it('are asked for a week ahead, a year’s a month ahead, with a reminder 3 days before', () => {
    const month = periodFrom('2026-11-21', 'month');
    expect(linkOn(month, 'month')).toBe('2026-12-14');
    expect(reminderOn(month)).toBe('2026-12-18');
    expect(linkOn(periodFrom('2026-11-21', 'year'), 'year')).toBe('2027-10-22');
  });

  it('tells the provider of an end or a change 3 days before the renewal, not sooner', () => {
    const month = periodFrom('2026-11-21', 'month');
    expect(providerMustKnow(month.end, at('2026-12-17', '23:59'))).toBe(false);
    expect(providerMustKnow(month.end, at('2026-12-18', '00:00'))).toBe(true);
    expect(providerMustKnow(month.end, at('2026-12-25'))).toBe(true);
    expect(dayOf(month.end)).toBe('2026-12-21');
  });
});
