import { describe, expect, it } from 'vitest';
import { taxIn, taxOn, taxedAs } from '../src/index';

describe('a charge that was worked out when its page was opened', () => {
  it.each([
    ['our own state', { sellerState: '09', country: 'IN', state: '09' }],
    ['another state', { sellerState: '09', country: 'IN', state: '27' }],
    ['abroad', { sellerState: '09', country: 'US', state: null }],
  ])('has the parts it had then: %s', (_where, place) => {
    const taxed = taxOn(599_940, place);
    expect(taxedAs(taxed.treatment, taxed.net, taxIn(taxed))).toEqual(taxed);
  });

  it('has no tax on an export, and two equal halves in our own state', () => {
    expect(() => taxedAs('export_lut', 11_900, 1)).toThrow(RangeError);
    expect(() => taxedAs('cgst_sgst', 100, 19)).toThrow(RangeError);
  });
});
