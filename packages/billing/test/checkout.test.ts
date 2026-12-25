import { describe, expect, it } from 'vitest';
import {
  chargeWords,
  periodFrom,
  priceName,
  quoteCheckout,
  startOfDay,
  type CheckoutInput,
  type PaidPlan,
  type TaxPlace,
  type Terms,
} from '../src/index';

const PRICES = {
  INR: {
    starter: { month: 999_900, year: 9_999_000 },
    growth: { month: 2_499_900, year: 24_999_000 },
  },
  USD: { starter: { month: 11_900, year: 119_000 }, growth: { month: 29_900, year: 299_000 } },
} as const;
const terms = (
  planId: 'starter' | 'growth',
  interval: 'month' | 'year' = 'month',
  currency: 'INR' | 'USD' = 'INR',
): Terms => ({
  planId,
  rank: planId === 'starter' ? 30 : 40,
  interval,
  priceMinor: PRICES[currency][planId][interval],
});
const at = (day: string, time = '10:00') => new Date(`${day}T${time}:00+05:30`);

const MAHARASHTRA: TaxPlace = { sellerState: '09', country: 'IN', state: '27' };
const ABROAD: TaxPlace = { sellerState: '09', country: 'GB', state: null };

/** Starter by the month since the 21st: day 18 of 30 on 8 December. */
const starter: PaidPlan = {
  terms: terms('starter'),
  period: periodFrom('2026-11-21', 'month'),
  anchor: 21,
  paidUntil: startOfDay('2026-12-21'),
};

const quote = (input: Partial<CheckoutInput> & Pick<CheckoutInput, 'kind' | 'buys'>) => {
  const answer = quoteCheckout({
    current: null,
    currency: 'INR',
    place: MAHARASHTRA,
    now: at('2026-12-08'),
    ...input,
  });
  if (!answer.ok) throw new Error(answer.problem);
  return answer;
};
const problem = (input: Partial<CheckoutInput> & Pick<CheckoutInput, 'kind' | 'buys'>) => {
  const answer = quoteCheckout({
    current: null,
    currency: 'INR',
    place: MAHARASHTRA,
    now: at('2026-12-08'),
    ...input,
  });
  return answer.ok ? null : answer.problem;
};

describe('the first payment of a plan (F8-09, F8-10)', () => {
  it('charges a month of Starter with GST, and the same from the bank account each month', () => {
    expect(quote({ kind: 'subscribe', buys: terms('starter') })).toMatchObject({
      collection: 'auto',
      charge: { net: 999_900, igst: 179_982, total: 1_179_882 },
      period: periodFrom('2026-12-08', 'month'),
      anchor: 8,
      renewsMinor: 1_179_882,
      renewsFrom: null,
    });
  });

  it('charges a customer abroad the price alone', () => {
    expect(
      quote({ kind: 'subscribe', buys: terms('starter', 'month', 'USD'), currency: 'USD', place: ABROAD }),
    ).toMatchObject({
      collection: 'auto',
      charge: { treatment: 'export_lut', total: 11_900 },
      renewsMinor: 11_900,
    });
  });

  it('sets up no mandate for what is above ₹15,000 (F8-12)', () => {
    expect(quote({ kind: 'subscribe', buys: terms('growth') })).toMatchObject({
      collection: 'link',
      charge: { total: 2_949_882 },
      renewsMinor: null,
    });
    expect(quote({ kind: 'subscribe', buys: terms('growth', 'year') })).toMatchObject({
      collection: 'link',
      charge: { total: 29_498_820 },
      period: periodFrom('2026-12-08', 'year'),
    });
  });
});

describe('an upgrade (F8-13)', () => {
  it('charges the days left now and the new price from the renewal', () => {
    const dollars: PaidPlan = { ...starter, terms: terms('starter', 'month', 'USD') };
    expect(
      quote({
        kind: 'upgrade',
        buys: terms('growth', 'month', 'USD'),
        current: dollars,
        currency: 'USD',
        place: ABROAD,
      }),
    ).toEqual({
      ok: true,
      collection: 'auto',
      // Day 18 of 30: 12 ÷ 30 × ($299 − $119) = $72.
      charge: { treatment: 'export_lut', net: 7_200, cgst: 0, sgst: 0, igst: 0, total: 7_200 },
      period: starter.period,
      anchor: 21,
      renewsMinor: 29_900,
      renewsFrom: startOfDay('2026-12-21'),
      left: 12,
      days: 30,
      creditMinor: null,
    });
  });

  it('adds GST in India, and the renewals of Growth are paid by a link', () => {
    expect(quote({ kind: 'upgrade', buys: terms('growth'), current: starter })).toMatchObject({
      // 12 ÷ 30 × (₹24,999 − ₹9,999) = ₹6,000, and ₹1,080 GST.
      charge: { net: 600_000, igst: 108_000, total: 708_000 },
      collection: 'link',
      renewsMinor: null,
    });
  });

  it('starts a year today when months become a year, less what is left of the month', () => {
    expect(quote({ kind: 'upgrade', buys: terms('starter', 'year'), current: starter })).toMatchObject({
      // 13 of 30 days, today's among them, are paid for already: ₹4,332.90.
      creditMinor: 433_290,
      charge: { net: 9_999_000 - 433_290 },
      period: periodFrom('2026-12-08', 'year'),
      anchor: 8,
    });
  });

  it('has nothing to charge on the last day, and only sets up the new price', () => {
    const dollars: PaidPlan = { ...starter, terms: terms('starter', 'month', 'USD') };
    expect(
      quote({
        kind: 'upgrade',
        buys: terms('growth', 'month', 'USD'),
        current: dollars,
        currency: 'USD',
        place: ABROAD,
        now: at('2026-12-20'),
      }),
    ).toMatchObject({ charge: null, renewsMinor: 29_900, renewsFrom: startOfDay('2026-12-21') });
  });

  it('is refused when it is no upgrade, or when the plan renews within the half hour', () => {
    expect(problem({ kind: 'upgrade', buys: terms('starter'), current: starter })).toBe('changed');
    expect(
      problem({
        kind: 'upgrade',
        buys: terms('starter'),
        current: { ...starter, terms: terms('growth') },
      }),
    ).toBe('waits');
    expect(problem({ kind: 'upgrade', buys: terms('growth') })).toBe('changed');
    const evening = { kind: 'upgrade', buys: terms('growth'), current: starter } as const;
    expect(problem({ ...evening, now: at('2026-12-20', '23:29') })).toBeNull();
    expect(problem({ ...evening, now: at('2026-12-20', '23:31') })).toBe('changed');
    expect(problem({ ...evening, now: at('2026-12-21', '00:10') })).toBe('changed');
  });

  it('waits for a renewal that is still being paid, or is paid ahead of time', () => {
    for (const paidUntil of ['2026-11-21', '2027-01-21'])
      expect(
        problem({
          kind: 'upgrade',
          buys: terms('growth'),
          current: { ...starter, paidUntil: startOfDay(paidUntil) },
        }),
      ).toBe('changed');
  });
});

describe('a renewal that is paid on a page', () => {
  it('pays for the period after the last one that is paid for, early or late', () => {
    const next = periodFrom('2026-12-21', 'month', 21);
    for (const now of [at('2026-12-14'), at('2026-12-24')])
      expect(quote({ kind: 'renewal', buys: terms('starter'), current: starter, now })).toMatchObject({
        charge: { total: 1_179_882 },
        period: next,
        renewsMinor: 1_179_882,
        renewsFrom: next.end,
      });
  });

  it('keeps the day a plan renews on through a short month', () => {
    const from31st: PaidPlan = {
      terms: terms('starter'),
      period: periodFrom('2027-01-31', 'month', 31),
      anchor: 31,
      paidUntil: startOfDay('2027-02-28'),
    };
    expect(quote({ kind: 'renewal', buys: terms('starter'), current: from31st }).period).toEqual({
      start: startOfDay('2027-02-28'),
      end: startOfDay('2027-03-31'),
    });
  });
});

describe('another card or mandate', () => {
  it('charges nothing now and the next price from the renewal', () => {
    expect(quote({ kind: 'method', buys: terms('starter'), current: starter })).toMatchObject({
      charge: null,
      period: starter.period,
      renewsMinor: 1_179_882,
      renewsFrom: startOfDay('2026-12-21'),
    });
  });

  it('is not for renewals that a link pays, nor for one that is due', () => {
    expect(problem({ kind: 'method', buys: terms('growth'), current: starter })).toBe('by_link');
    expect(problem({ kind: 'method', buys: terms('starter') })).toBe('changed');
    expect(problem({ kind: 'method', buys: terms('starter'), current: starter, now: at('2026-12-22') })).toBe(
      'changed',
    );
  });
});

describe('the words on the provider’s page and the invoice', () => {
  const period = periodFrom('2026-11-21', 'month');
  const base = {
    planName: 'Agency Growth',
    fromName: 'Agency Starter',
    period,
    left: null,
    days: null,
    creditMinor: null,
    currency: 'INR',
  } as const;

  it('names the plan and the period, and for an upgrade the days it is for', () => {
    expect(priceName('Agency Starter', 'month')).toBe('Agency Starter, a month');
    expect(priceName('Brand', 'year')).toBe('Brand, a year');
    expect(chargeWords({ ...base, kind: 'subscribe' })).toBe('Agency Growth, 21 Nov – 20 Dec 2026');
    expect(chargeWords({ ...base, kind: 'upgrade', left: 12, days: 30 })).toBe(
      'Upgrade from Agency Starter to Agency Growth: 12 of 30 days, until 20 Dec 2026',
    );
    expect(
      chargeWords({
        ...base,
        kind: 'upgrade',
        period: periodFrom('2026-12-08', 'year'),
        left: 12,
        days: 30,
        creditMinor: 433_290,
      }),
    ).toBe('Agency Growth, 8 Dec 2026 – 7 Dec 2027, less ₹4,332.90 for the days left on Agency Starter');
  });
});
