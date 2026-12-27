import { formatPercent } from '@cq/core';
import { describe, expect, it } from 'vitest';
import {
  converted,
  costShare,
  monthPrice,
  resultsOf,
  type Currency,
  type Income,
  type Interval,
} from '../src/index';

/* How the business does, for the founders alone (step 15 sections 4.1 and 4.9; F8-07, F8-16). */

const dollars = (amount: number) => amount * 1_000_000;
const share = (
  cost: number,
  priceMinor: number,
  currency: Currency,
  interval: Interval = 'month',
  days = 30,
) => formatPercent(costShare(dollars(cost), days, { priceMinor, currency, interval })!);

describe('what an account costs us', () => {
  it('is the prototype’s share of its price, at ₹93 to the dollar', () => {
    // "Our cost per account": Northlight, Saffron Signal, Kettle & Key, Brindle, Mehr and Tamarind.
    expect(share(17.4, 999_900, 'INR')).toBe('16.2%');
    expect(share(38.9, 1_499_900, 'INR')).toBe('24.1%');
    expect(share(14.8, 7_140, 'USD')).toBe('20.7%');
    expect(share(2.4, 3_900, 'USD')).toBe('6.2%');
    expect(share(15.6, 599_900, 'INR')).toBe('24.2%');
    expect(share(41.2, 1_499_900, 'INR')).toBe('25.5%');
  });

  it('is the requirements’ monthly data cost per plan', () => {
    // Brand $2.51, Starter $17.96 and Growth $58.17: at the list price, and at the founding price.
    expect([share(2.51, 3_900, 'USD'), share(2.51, 299_900, 'INR')]).toEqual(['6.4%', '7.8%']);
    expect([share(17.96, 11_900, 'USD'), share(17.96, 999_900, 'INR')]).toEqual(['15.1%', '16.7%']);
    // The report prints 25.1% for the first, from a cost it had not rounded to the cent.
    expect([share(17.96, 7_140, 'USD'), share(17.96, 599_900, 'INR')]).toEqual(['25.2%', '27.8%']);
    expect([share(58.17, 29_900, 'USD'), share(58.17, 2_499_900, 'INR')]).toEqual(['19.5%', '21.6%']);
    expect([share(58.17, 17_940, 'USD'), share(58.17, 1_499_900, 'INR')]).toEqual(['32.4%', '36.1%']);
  });

  it('holds a year’s price against it by the month, and a young account’s cost by the day', () => {
    // ₹99,990 a year is ₹8,332.50 a month: $89.60.
    expect(monthPrice({ priceMinor: 9_999_000, interval: 'year', currency: 'INR' })).toBe(833_250);
    expect(share(17.92, 9_999_000, 'INR', 'year')).toBe('20.0%');
    // $5.80 in ten days is $17.40 in thirty.
    expect(share(5.8, 999_900, 'INR', 'month', 10)).toBe('16.2%');
    // Its first check would look like a day's cost.
    expect(costShare(1, 6.9, { priceMinor: 3_900, currency: 'USD', interval: 'month' })).toBeNull();
  });

  it('has no share in a currency that the requirements name no rate for', () => {
    expect(costShare(dollars(5), 30, { priceMinor: 9_500, currency: 'GBP', interval: 'month' })).toBeNull();
    expect(converted(9_500, 'GBP', 'GBP')).toBe(9_500);
    expect(converted(9_300, 'INR', 'USD')).toBe(100);
    expect(converted(100, 'USD', 'INR')).toBe(9_300);
  });
});

describe('what is left of the revenue', () => {
  const income = (over: Partial<Income>): Income => ({
    currency: 'INR',
    netMinor: 0,
    feeCurrency: null,
    feeMinor: 0,
    totalWithoutFeeMinor: 0,
    ...over,
  });

  it('takes off the data, the models and the payment fees', () => {
    // ₹93,000 and $500 are $1,500. $75 for data and models, ₹2,790 and ₹1,860 in fees, which are $50.
    const results = resultsOf(
      [
        income({ netMinor: 9_300_000, feeCurrency: 'INR', feeMinor: 279_000 }),
        income({ currency: 'USD', netMinor: 50_000, feeCurrency: 'INR', feeMinor: 186_000 }),
      ],
      dollars(75),
    );
    expect(results).toEqual({
      rupeesMinor: 13_950_000,
      dollarsMinor: 150_000,
      inRupees: 1000 / 1500,
      feesMinor: 5_000,
      margin: (1500 - 75 - 50) / 1500,
      apart: [],
    });
  });

  it('counts a fee that is not known yet at Razorpay’s list price', () => {
    // 2.99% of ₹11,798.82 is ₹352.78, which is $3.79; 3.99% of $119 is $4.75.
    const inIndia = resultsOf([income({ netMinor: 999_900, totalWithoutFeeMinor: 1_179_882 })], 0);
    expect(inIndia.feesMinor).toBe(379);
    const abroad = income({ currency: 'USD', netMinor: 11_900, totalWithoutFeeMinor: 11_900 });
    expect(resultsOf([abroad], 0)).toMatchObject({ feesMinor: 475, inRupees: 0 });
  });

  it('is no margin while nobody pays, and below zero when the data costs more', () => {
    expect(resultsOf([], dollars(12))).toMatchObject({
      rupeesMinor: 0,
      inRupees: null,
      margin: null,
    });
    expect(resultsOf([income({ currency: 'USD', netMinor: 1_000 })], dollars(15)).margin).toBe(-0.5);
  });

  it('leaves pounds apart until there is a rate for them', () => {
    const results = resultsOf(
      [income({ currency: 'GBP', netMinor: 9_500 }), income({ currency: 'USD', netMinor: 100 })],
      0,
    );
    expect(results).toMatchObject({ dollarsMinor: 100, apart: [{ currency: 'GBP', netMinor: 9_500 }] });
  });
});
