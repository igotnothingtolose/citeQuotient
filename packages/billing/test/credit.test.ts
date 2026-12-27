import { describe, expect, it } from 'vitest';
import { creditFor, taxOn, type Taxed, type TaxPlace } from '../src/index';

/*
 * What is given back of a payment (step 15 section 4.10; F8-17): with the tax that was in it.
 */

const PLACES: readonly (readonly [string, TaxPlace])[] = [
  ['our own state', { sellerState: '09', country: 'IN', state: '09' }],
  ['another state', { sellerState: '09', country: 'IN', state: '27' }],
  ['abroad', { sellerState: '09', country: 'GB', state: null }],
];
const inMaharashtra = PLACES[1]![1];

describe('what a credit note takes back', () => {
  it.each(PLACES)('is the whole invoice when everything is given back: %s', (_where, place) => {
    const charge = taxOn(999_900, place);
    expect(creditFor(charge, 0, charge.total)).toEqual(charge);
  });

  it('has the tax that was in the amount: ₹5,000 of ₹11,798.82 is ₹4,237.29 and ₹762.71 IGST', () => {
    expect(creditFor(taxOn(999_900, inMaharashtra), 0, 500_000)).toEqual({
      treatment: 'igst',
      net: 423_729,
      cgst: 0,
      sgst: 0,
      igst: 76_271,
      total: 500_000,
    });
  });

  it.each(PLACES)('adds up to the invoice, given back bit by bit: %s', (_where, place) => {
    const charge = taxOn(599_917, place);
    for (const bit of [100, 777, 33_333, 250_001]) {
      const sum: Record<keyof Omit<Taxed, 'treatment'>, number> = {
        net: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
        total: 0,
      };
      while (sum.total < charge.total) {
        const credit = creditFor(charge, sum.total, Math.min(bit, charge.total - sum.total));
        expect(credit.cgst).toBe(credit.sgst);
        expect(credit.net + credit.cgst + credit.sgst + credit.igst).toBe(credit.total);
        expect(Math.min(credit.net, credit.cgst, credit.igst)).toBeGreaterThanOrEqual(0);
        for (const part of ['net', 'cgst', 'sgst', 'igst', 'total'] as const) sum[part] += credit[part];
      }
      expect({ treatment: charge.treatment, ...sum }).toEqual(charge);
    }
  });

  it('is never more than was paid, nor nothing', () => {
    const charge = taxOn(11_900, inMaharashtra);
    expect(() => creditFor(charge, 0, charge.total + 1)).toThrow(RangeError);
    expect(() => creditFor(charge, 5_000, charge.total - 4_999)).toThrow(RangeError);
    expect(() => creditFor(charge, 0, 0)).toThrow(RangeError);
  });
});
