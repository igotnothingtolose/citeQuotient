import { atThisPace, runOutDay } from '@cq/core';
import { describe, expect, it } from 'vitest';
import {
  EXPORT_WORDING,
  annualSaving,
  collectionFor,
  feePercent,
  formatMoney,
  meterRows,
  paddleFee,
  periodFrom,
  quoteUpgrade,
  razorpayFee,
  taxLines,
  taxOn,
  type Terms,
} from '../src/index';

/*
 * F8's worked examples, the test vectors of step 15 section 5. Every expected value is written as the
 * requirements write it.
 */

const UP = '09';
const inMaharashtra = { sellerState: UP, country: 'IN', state: '27' };
const inUttarPradesh = { sellerState: UP, country: 'IN', state: UP };
const inTheUk = { sellerState: UP, country: 'GB', state: null };
const inr = (minor: number) => formatMoney(minor, 'INR');
const usd = (minor: number) => formatMoney(minor, 'USD');

describe('step 15 section 5: tax', () => {
  it('Agency Starter for a customer in Maharashtra, from Uttar Pradesh: IGST', () => {
    const taxed = taxOn(999_900, inMaharashtra);
    expect(inr(taxed.net)).toBe('₹9,999.00');
    expect(taxLines(taxed).map((line) => [line.label, inr(line.minor)])).toEqual([
      ['IGST at 18%', '₹1,799.82'],
    ]);
    expect(inr(taxed.total)).toBe('₹11,798.82');
  });

  it('a customer in our own state: CGST and SGST, to the same total', () => {
    const taxed = taxOn(999_900, inUttarPradesh);
    expect(taxLines(taxed).map((line) => [line.label, inr(line.minor)])).toEqual([
      ['CGST at 9%', '₹899.91'],
      ['SGST at 9%', '₹899.91'],
    ]);
    expect(inr(taxed.total)).toBe('₹11,798.82');
  });

  it('an agency in the UK: no tax, and the export wording in its place', () => {
    const taxed = taxOn(11_900, inTheUk);
    expect(taxLines(taxed)).toEqual([]);
    expect(usd(taxed.total)).toBe('$119.00');
    expect(EXPORT_WORDING).toBe('Supply meant for export under LUT without payment of IGST');
  });
});

describe('step 15 section 5: a year at once, and an upgrade', () => {
  it('a year of Starter saves ₹19,998', () => {
    expect(inr(annualSaving(999_900, 9_999_000))).toBe('₹19,998.00');
  });

  it('Starter to Growth on day 10 of 30: ₹10,000 and ₹1,800 GST', () => {
    const starter: Terms = { planId: 'starter', rank: 30, interval: 'month', priceMinor: 999_900 };
    const growth: Terms = { planId: 'growth', rank: 40, interval: 'month', priceMinor: 2_499_900 };
    // 1 to 30 November 2026; day 10 is the 10th.
    const quote = quoteUpgrade(
      starter,
      growth,
      periodFrom('2026-11-01', 'month'),
      new Date('2026-11-10T09:00:00Z'),
    );
    expect(quote).toMatchObject({ day: 10, days: 30, left: 20 });
    const taxed = taxOn(quote.netMinor, inMaharashtra);
    expect(inr(taxed.net)).toBe('₹10,000.00');
    expect(inr(taxed.igst)).toBe('₹1,800.00');
  });

  it('Growth with GST is above the ₹15,000 that may be taken without approval, founding price or not', () => {
    const growth = taxOn(2_499_900, inMaharashtra).total;
    const founding = taxOn(1_499_900, inMaharashtra).total;
    expect(inr(growth)).toBe('₹29,498.82'); // "₹29,499 with GST"
    expect(inr(founding)).toBe('₹17,698.82'); // "≈ ₹17,699"
    expect([growth, founding].map((total) => collectionFor('INR', total))).toEqual(['link', 'link']);
    expect(collectionFor('INR', taxOn(999_900, inMaharashtra).total)).toBe('auto');
    expect(collectionFor('USD', taxOn(299_000, inTheUk).total)).toBe('auto');
  });
});

describe('step 15 section 5: the providers’ fees', () => {
  it('Razorpay on a Starter charge of ₹11,798.82: ₹352.78 and ₹63.50 GST', () => {
    const fee = razorpayFee(1_179_882);
    expect(inr(fee.feeMinor)).toBe('₹352.78');
    expect(inr(fee.gstMinor)).toBe('₹63.50');
  });

  it('Paddle on $119, $299 and $39', () => {
    expect(
      [11_900, 29_900, 3_900].map((total) => [usd(paddleFee(total)), feePercent(paddleFee(total), total)]),
    ).toEqual([
      ['$6.45', 5.4],
      ['$15.45', 5.2],
      ['$2.45', 6.3],
    ]);
  });
});

describe('step 15 section 5: the usage meter', () => {
  // 21 November to 20 December 2026, as the prototype has it: 8 December is day 18 of 30.
  const { start, end } = periodFrom('2026-11-21', 'month');
  const period = { start: start.toISOString(), end: end.toISOString() };
  const day18 = new Date('2026-12-08T06:00:00Z');

  it('7 audits by day 18 make 11.7 in the period, and 10 run out on day 25.7', () => {
    expect(atThisPace(7, period, day18).toFixed(1)).toBe('11.7');
    expect(runOutDay(10, 7, period, day18).toFixed(1)).toBe('25.7');
  });

  it('shows the sample’s rows for Agency Starter on day 18 of 30', () => {
    const rows = meterRows(
      {
        planName: 'Agency Starter',
        planKind: 'paid',
        agency: true,
        period,
        limits: { projects: 5, prompts: 100, daily_prompts: 0, audits: 10 },
        used: { projects: 4, prompts: 86, daily_prompts: 0, audits: 7 },
        answers: 4_380,
      },
      day18,
    );
    expect(
      rows.map(({ label, used, limit, tone, pace, gate }) => [label, used, limit, tone, pace, gate]),
    ).toEqual([
      ['Client projects', 4, 5, 'warn', 'Stays at 4', '1 left'],
      ['Tracked prompts', 86, 100, 'warn', 'Stays at 86', '14 left'],
      ['Daily prompts', 0, 0, 'ok', 'Daily runs come with Agency Growth', null],
      ['White-label audits', 7, 10, 'ok', 'Runs out around day 26', null],
      ['Answers collected', 4_380, null, 'ok', 'About 7,300 at this pace', null],
    ]);
  });
});
