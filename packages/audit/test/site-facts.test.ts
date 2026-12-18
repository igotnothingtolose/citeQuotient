import { describe, expect, it } from 'vitest';
import type { RepeatedClaim } from '@cq/core';
import { siteFacts, wrongFacts, type KeyPageText } from '../src/site-facts';

const PRICING = 'https://corvana.in/pricing';
const ABOUT = 'https://corvana.in/about';
const PAGES: KeyPageText[] = [
  { page: 'home', url: 'https://corvana.in/', text: 'Corvana CRM for small teams.' },
  { page: 'about', url: ABOUT, text: 'Founded in 2019 in Pune. Plans start at ₹499 a month.' },
  { page: 'pricing', url: PRICING, text: 'Starter ₹799 a month. Growth ₹1,499 a month.' },
];

const FACTS = siteFacts(
  [
    { field: 'price', value: '₹499 a month', sourceUrl: ABOUT, sure: true },
    { field: 'price', value: 'Starter ₹799 a month', sourceUrl: PRICING, sure: true },
    { field: 'price', value: 'Growth ₹1,499 a month', sourceUrl: PRICING, sure: true },
    { field: 'founding_year', value: '2019', sourceUrl: ABOUT, sure: true },
    { field: 'location', value: 'Pune', sourceUrl: ABOUT, sure: true },
    { field: 'service', value: 'Payroll', sourceUrl: ABOUT, sure: false },
  ],
  PAGES,
);

const claim = (over: Partial<RepeatedClaim> = {}): RepeatedClaim => ({
  prompt_id: 'q20',
  engine: 'chatgpt',
  fact_field: 'price',
  claimed_value: '₹499 a month',
  quote: 'Corvana’s Starter plan costs ₹499 a month.',
  runs: 3,
  of: 3,
  ...over,
});

describe('facts from the website (F1-06)', () => {
  it('drop what the model was unsure of, and take a price from the pricing page', () => {
    expect(FACTS.map((fact) => [fact.field, fact.value])).toEqual([
      ['price', 'Starter ₹799 a month'],
      ['price', 'Growth ₹1,499 a month'],
      ['founding_year', '2019'],
      ['location', 'Pune'],
    ]);
  });

  it('take a price from the next page that states one when the pricing page does not', () => {
    const facts = siteFacts(
      [
        { field: 'price', value: '₹499 a month', sourceUrl: ABOUT, sure: true },
        { field: 'price', value: '₹599 a month', sourceUrl: 'https://corvana.in/', sure: true },
      ],
      PAGES,
    );
    expect(facts.map((fact) => fact.value)).toEqual(['₹599 a month']);
  });
});

describe('wrong facts (F1-14, "compared with your website")', () => {
  it('set the claim beside the plan it is about, and the page that still shows it', () => {
    expect(wrongFacts([claim()], FACTS, PAGES)).toEqual([
      {
        field: 'price',
        says: '₹499 a month',
        quote: 'Corvana’s Starter plan costs ₹499 a month.',
        seen: [{ prompt_id: 'q20', engine: 'chatgpt', runs: 3, of: 3 }],
        website: 'Starter ₹799 a month',
        websiteUrl: PRICING,
        stillOn: { page: 'about', url: ABOUT },
      },
    ]);
  });

  it('put the same claim from several engines together', () => {
    const [fact] = wrongFacts(
      [claim(), claim({ engine: 'ai_mode', claimed_value: 'Rs 499 per month', runs: 2 })],
      FACTS,
      PAGES,
    );
    expect(fact?.seen.map((seen) => [seen.engine, seen.runs])).toEqual([
      ['chatgpt', 3],
      ['ai_mode', 2],
    ]);
  });

  it('say nothing when the website states the claimed value, or nothing on that subject', () => {
    expect(wrongFacts([claim({ claimed_value: 'Rs. 1,499' })], FACTS, PAGES)).toEqual([]);
    expect(wrongFacts([claim({ fact_field: 'service', claimed_value: 'Payroll' })], FACTS, PAGES)).toEqual(
      [],
    );
    // The page it speaks from shows the amount, though the model listed no such fact.
    const withOffer = PAGES.map((page) =>
      page.page === 'pricing' ? { ...page, text: `${page.text} Yearly: ₹499 a month.` } : page,
    );
    expect(wrongFacts([claim()], FACTS, withOffer)).toEqual([]);
  });

  it('read amounts whole: ₹499 is not in ₹1,499 or ₹4,990', () => {
    const pages: KeyPageText[] = [
      { page: 'home', url: 'https://corvana.in/', text: 'From ₹1,499 a month, or ₹4,990 a year. Call 499.' },
      ...PAGES.slice(2),
    ];
    expect(wrongFacts([claim()], FACTS, pages)[0]?.stillOn).toBeNull();
  });

  it('find a founding year only beside a word that makes it one', () => {
    const wrongYear = claim({
      fact_field: 'founding_year',
      claimed_value: '2016',
      quote: 'Founded in 2016.',
      prompt_id: 'q19',
    });
    const pages = (text: string): KeyPageText[] => [
      ...PAGES,
      { page: 'contact', url: 'https://corvana.in/contact', text },
    ];
    expect(wrongFacts([wrongYear], FACTS, pages('Office 2016, Pune'))[0]?.stillOn).toBeNull();
    expect(wrongFacts([wrongYear], FACTS, pages('Serving teams since 2016'))[0]?.stillOn).toEqual({
      page: 'contact',
      url: 'https://corvana.in/contact',
    });
  });
});
