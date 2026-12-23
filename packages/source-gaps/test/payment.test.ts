import { describe, expect, it } from 'vitest';
import { paymentNote } from '../src/payment';

describe('likely paid placements (F5-10, F5-14)', () => {
  it.each([
    ['1. PipeLoop (Sponsored)\nBest for growing teams', '1. PipeLoop (Sponsored)'],
    ['Vendors can buy a sponsored listing at the top.', 'Vendors can buy a sponsored listing at the top.'],
    ['Some of these are paid placements.', 'Some of these are paid placements.'],
    ['Get listed on this page for ₹15,000 a year.', 'Get listed on this page for ₹15,000 a year.'],
    ['A listing fee applies to new tools.', 'A listing fee applies to new tools.'],
    ['Companies pay to be included in our guide.', 'Companies pay to be included in our guide.'],
    ['This article is sponsored by PipeLoop.', 'This article is sponsored by PipeLoop.'],
  ])('quotes the page’s own words: %s', (text, words) => {
    expect(paymentNote(text)).toBe(words);
  });

  it.each([
    'We may earn a commission when you buy through our links.',
    'We never accept paid placements: every tool was tested.',
    'Our rankings are free of sponsored listings.',
    'PipeLoop charges a set-up fee and pays partners.',
    'Get listed in our newsletter by writing to us.',
    'Advertise with us',
  ])('says nothing about: %s', (text) => {
    expect(paymentNote(text)).toBeNull();
  });

  it('reads the footer for places on sale, but not a sidebar’s advert marks', () => {
    expect(paymentNote('The best CRMs.', 'About us\nSubmit your tool: paid listings from $99')).toBe(
      'Submit your tool: paid listings from $99',
    );
    expect(paymentNote('The best CRMs.', 'Try Zeno today (Ad)')).toBeNull();
  });

  it('skips a denial and still finds an offer further on', () => {
    expect(paymentNote('No paid placements in the top three. Paid placements start at number four.')).toBe(
      'No paid placements in the top three. Paid placements start at number four.',
    );
  });
});
