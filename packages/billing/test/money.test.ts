import { describe, expect, it } from 'vitest';
import { formatMoney, plainMoney, readMoney } from '../src';

/* Money as it is written and typed (step 15). Whole minor units, whatever the currency. */

describe('an amount', () => {
  it('is written with its currency, and offered in a form without it', () => {
    expect(formatMoney(1_179_882, 'INR')).toBe('₹11,798.82');
    expect(plainMoney(1_179_882, 'INR')).toBe('11,798.82');
    expect(plainMoney(12_345_600, 'INR')).toBe('1,23,456.00');
    expect(plainMoney(12_345_600, 'USD')).toBe('123,456.00');
  });

  it.each([
    ['11,798.82', 1_179_882],
    [' ₹ 5 000 ', 500_000],
    ['$71.4', 7_140],
    ['£0.05', 5],
    ['0', 0],
  ])('is read as it is typed: %s', (typed, minor) => {
    expect(readMoney(typed)).toBe(minor);
  });

  it.each(['', '.5', '5.', '1.234', '-5', '1e3', '5 rupees', '₹₹5', '1234567890'])(
    'is not guessed at: “%s”',
    (typed) => {
      expect(readMoney(typed)).toBeNull();
    },
  );
});
