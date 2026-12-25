import { describe, expect, it } from 'vitest';
import {
  allPrices,
  formatMoney,
  formatPrice,
  priceOf,
  razorpayFee,
  shareOf,
  taxIn,
  taxOn,
  type PriceRow,
} from '../src/index';

const plans = [
  { id: 'free', price_inr_minor: 0, price_usd_minor: 0, price_gbp_minor: null },
  { id: 'starter', price_inr_minor: 999_900, price_usd_minor: 11_900, price_gbp_minor: null },
  { id: 'scale', price_inr_minor: null, price_usd_minor: null, price_gbp_minor: null },
];
const rows: PriceRow[] = [
  { plan_id: 'starter', currency: 'INR', interval: 'month', founding: true, amount_minor: 599_900 },
  { plan_id: 'starter', currency: 'INR', interval: 'year', founding: false, amount_minor: 9_999_000 },
];

describe('prices are rows (F8-11, F8-20)', () => {
  const prices = allPrices(plans, rows);

  it('finds the price of a plan, an interval and an offer', () => {
    const inr = { plan_id: 'starter', currency: 'INR' } as const;
    expect(priceOf(prices, { ...inr, interval: 'month', founding: false })).toBe(999_900);
    expect(priceOf(prices, { ...inr, interval: 'month', founding: true })).toBe(599_900);
    expect(priceOf(prices, { ...inr, interval: 'year', founding: false })).toBe(9_999_000);
  });

  it('has none for what is not sold: a year at the founding price, pounds, a deal or the free plan', () => {
    const choice = { interval: 'month', founding: false } as const;
    expect(
      priceOf(prices, { plan_id: 'starter', currency: 'INR', interval: 'year', founding: true }),
    ).toBeNull();
    expect(priceOf(prices, { plan_id: 'starter', currency: 'GBP', ...choice })).toBeNull();
    expect(priceOf(prices, { plan_id: 'scale', currency: 'INR', ...choice })).toBeNull();
    expect(priceOf(prices, { plan_id: 'free', currency: 'INR', ...choice })).toBeNull();
  });
});

describe('money', () => {
  it('is written as invoices and as price lists write it', () => {
    expect(formatMoney(29_498_820, 'INR')).toBe('₹2,94,988.20');
    expect(formatMoney(11_900, 'GBP')).toBe('£119.00');
    expect([599_900, 7_140].map((minor, index) => formatPrice(minor, index === 0 ? 'INR' : 'USD'))).toEqual([
      '₹5,999',
      '$71.40',
    ]);
  });

  it('is divided to whole minor units, and refuses what is no amount', () => {
    expect(shareOf(100, 1, 3)).toBe(33);
    expect(shareOf(50, 1, 100)).toBe(1); // a half goes up
    expect(() => shareOf(10.5, 1, 2)).toThrow(RangeError);
    expect(() => shareOf(-1, 1, 2)).toThrow(RangeError);
    expect(() => shareOf(10, 1, 0)).toThrow(RangeError);
  });

  it('always adds up on an invoice, whatever the amount and the tax', () => {
    for (let net = 1; net < 2_000; net += 7) {
      for (const state of ['09', '27']) {
        const taxed = taxOn(net, { sellerState: '09', country: 'IN', state });
        expect(taxed.net + taxIn(taxed)).toBe(taxed.total);
      }
    }
  });

  it('needs the state of a customer in India', () => {
    expect(() => taxOn(100, { sellerState: '09', country: 'IN', state: null })).toThrow(/has a state/);
  });

  it('estimates Razorpay’s fee abroad and by a link apart', () => {
    expect(razorpayFee(11_900, { international: true }).feeMinor).toBe(475); // 3.99%
    expect(razorpayFee(2_949_882, { subscription: false }).feeMinor).toBe(58_998); // 2%
  });
});
