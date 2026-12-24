import { describe, expect, it } from 'vitest';
import { amountIn, amountWords, moneyFigures } from '../src';

const words = (text: string): string | null => {
  const amount = amountIn(text);
  return amount && amountWords(amount);
};

describe('prices as engines and facts sheets write them (F7-04)', () => {
  it.each([
    ['₹499 a month', '₹499 a month'],
    ['₹499/month', '₹499 a month'],
    ['₹499 per month', '₹499 a month'],
    ['Rs. 1,499/- per month', '₹1,499 a month'],
    ['INR 499 monthly', '₹499 a month'],
    ['499 rupees per month', '₹499 a month'],
    ['₹४९९ प्रति माह', '₹४९९ a month'],
    ['$20/yr', '$20 a year'],
    ['US$20 annually', '$20 a year'],
    ['£38.99', '£38.99'],
    ['$349 flat fee', '$349 flat fee'],
    ['$199 plus state fees', '$199 plus state fees'],
    ['€12 per user per month', '€12 per user per month'],
    ['₹499 a month, billed yearly', '₹499 a month billed yearly'],
    ['₹499 a month.', '₹499 a month'],
  ])('reads “%s” as “%s”', (text, expected) => {
    expect(words(text)).toBe(expected);
  });

  it('keeps the words before the amount apart', () => {
    expect(amountIn('Starter plan: ₹799 a month')).toEqual({
      money: '₹799',
      per: 'a month',
      before: 'Starter plan:',
      after: '',
    });
  });

  it('reads no single amount where there is none, or where there are two', () => {
    expect(amountIn('14 days, no card')).toBeNull();
    expect(amountIn('2019')).toBeNull();
    expect(amountIn('₹499 to ₹999 a month')).toBeNull();
    expect(amountIn('')).toBeNull();
  });

  it('takes no word for a currency that only starts like one', () => {
    expect(amountIn('users 499')).toBeNull();
    expect(amountIn('within 24 hrs 7 days')).toBeNull();
    expect(moneyFigures('499 users, 20 pounds')).toEqual(['20']);
  });

  it('compares amounts by their number', () => {
    expect(moneyFigures('₹1,499.00')).toEqual(['1499']);
    expect(moneyFigures('₹१,४९९')).toEqual(['1499']);
    expect(moneyFigures('Starter ₹799, Growth Rs 1,499')).toEqual(['799', '1499']);
  });
});
