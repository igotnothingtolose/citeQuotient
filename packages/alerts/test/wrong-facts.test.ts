import { describe, expect, it } from 'vitest';
import type { Engine, FactField, StoredClaim } from '@cq/core';
import { alertWords, enginesHeard, wrongFactFindings, type ClaimsRead, type SheetLine } from '../src';
import { PLACE, WEEK, checkId } from './world';

/* The wrong-fact rule (F7-04; step 14 section 4.2). */

const line = (id: string, field: FactField, value: string): SheetLine => ({ id, field, value });
const SHEET = [
  line('f1', 'plan', 'Starter plan: ₹799 a month'),
  line('f2', 'plan', 'Growth plan: ₹1,499 a month'),
  line('f3', 'founding_year', '2019'),
  line('f4', 'location', 'Offices in Pune and Bengaluru'),
  line('f5', 'other', 'Free trial: 14 days, no card'),
];

const claim = (
  fact_field: FactField,
  claimed_value: string,
  quote = `Corvana: ${claimed_value}.`,
): StoredClaim => ({
  fact_field,
  claimed_value,
  contradicts: true,
  quote,
});
const STARTER = claim('plan', '₹499 a month', 'Corvana’s Starter plan costs ₹499 a month.');

/** One question's runs on an engine, each with the claims it makes. */
const runs = (
  claims: readonly (readonly StoredClaim[])[],
  at: { readonly prompt?: string; readonly engine?: Engine } = {},
): ClaimsRead[] =>
  claims.map((own, index) => ({
    prompt_id: at.prompt ?? 'p1',
    engine: at.engine ?? 'chatgpt',
    run: index + 1,
    check_id: checkId(at.prompt ?? 'p1', WEEK),
    claims: own,
  }));

const find = (answers: readonly ClaimsRead[], sheet: readonly SheetLine[] = SHEET, client = 'Corvana') =>
  wrongFactFindings({ on: WEEK, week: WEEK, cadence: 'weekly', client, answers, sheet });
const text = (answers: readonly ClaimsRead[], sheet: readonly SheetLine[] = SHEET, client = 'Corvana') =>
  find(answers, sheet, client).map((finding) => alertWords(finding, PLACE).text);

describe('2 of 3 runs (F7-04)', () => {
  it.each([
    [1, 0],
    [2, 1],
    [3, 1],
  ])('a claim in %i of 3 runs gives %i alerts', (count, alerts) => {
    expect(find(runs([1, 2, 3].map((run) => (run <= count ? [STARTER] : []))))).toHaveLength(alerts);
  });

  it('counts runs of one question on one engine, never across them', () => {
    const once = (at: Parameters<typeof runs>[1]) => runs([[STARTER], [], []], at);
    expect(find([...once({ prompt: 'p1' }), ...once({ prompt: 'p2' }), ...once({ prompt: 'p3' })])).toEqual(
      [],
    );
    expect(find([...once({ engine: 'chatgpt' }), ...once({ engine: 'gemini' })])).toEqual([]);
  });

  it('ignores what the facts sheet does not contradict', () => {
    const fine = { ...STARTER, contradicts: false };
    expect(find(runs([[fine], [fine], [fine]]))).toEqual([]);
  });

  it('knows one price in other words, and as a price or as a plan', () => {
    const [finding, ...others] = find(
      runs([[STARTER], [claim('price', 'Rs 499 per month')], [claim('plan', 'Starter: ₹499/month')]]),
    );
    expect(others).toEqual([]);
    expect(finding?.facts).toMatchObject({ runs: 3, of: 3, claim: '₹499 a month' });
    expect(finding?.key).toBe('wrong_fact:chatgpt:price:499');
  });
});

describe('one alert for one claim', () => {
  it('counts the questions it is said on, and says when their runs differ', () => {
    const answers = [
      ...runs([[STARTER], [STARTER], [STARTER]], { prompt: 'p1' }),
      ...runs([[STARTER], [], [STARTER]], { prompt: 'p2' }),
    ];
    expect(text(answers)).toEqual([
      'ChatGPT says the starter plan costs ₹499 a month (at least 2 of 3 runs, 2 prompts). Your facts sheet says ₹799.',
    ]);
    expect(find(answers)[0]?.facts.check_id).toBe(checkId('p1', WEEK));
  });

  it('keeps engines, and other claims, apart', () => {
    const answers = [
      ...runs([[STARTER], [STARTER], [STARTER]], { engine: 'chatgpt' }),
      ...runs([[STARTER], [STARTER], []], { engine: 'gemini' }),
      ...runs([[claim('founding_year', '2017')], [claim('founding_year', 'in 2017')], []], { prompt: 'p2' }),
    ];
    expect(find(answers).map((finding) => finding.key)).toEqual([
      'wrong_fact:chatgpt:price:499',
      'wrong_fact:gemini:price:499',
      'wrong_fact:chatgpt:founding_year:2017',
    ]);
  });

  it('puts prices and plan names first, and a founding year and an office last', () => {
    const all = [
      claim('founding_year', '2017'),
      claim('location', 'Delhi'),
      claim('other', '30 days free'),
      claim('service', 'no email sync'),
      STARTER,
    ];
    const sheet = [...SHEET, line('f6', 'service', 'Key features: email sync')];
    expect(find(runs([all, all, all]), sheet).map((finding) => finding.facts.field)).toEqual([
      'plan',
      'other',
      'service',
      'founding_year',
      'location',
    ]);
  });
});

describe('what the sheet bears out', () => {
  const said = (value: string, field: FactField = 'price') => {
    const each = claim(field, value);
    return runs([[each], [each], [each]]);
  };

  it('is no wrong fact: the sheet was corrected since, or the price is another plan’s', () => {
    expect(find(said('₹799'))).toEqual([]);
    expect(find(said('₹1,499.00 a month'))).toEqual([]);
    expect(find(said('founded in 2019', 'founding_year'))).toEqual([]);
    expect(find(said('offices in pune and bengaluru', 'location'))).toEqual([]);
  });

  it('is nothing at all where the sheet has no such line', () => {
    expect(find(said('Delhi', 'location'), [line('f1', 'plan', 'Starter plan: ₹799 a month')])).toEqual([]);
    expect(find(said('₹499'), [line('f3', 'founding_year', '2019')])).toEqual([]);
    expect(find(said('₹499'), [])).toEqual([]);
  });
});

describe('the sentence', () => {
  const says = (value: StoredClaim, sheet?: readonly SheetLine[], client?: string) =>
    text(runs([[value], [value], [value]]), sheet, client)[0];

  it('names what the price is of', () => {
    expect(
      says(
        claim('price', '£42.99', 'The 12 kg adult food from Brindle costs £42.99.'),
        [line('b1', 'price', '12 kg adult dry food: £38.99'), line('b2', 'price', '2 kg puppy food: £9.99')],
        'Brindle Pet Foods',
      ),
    ).toBe(
      'ChatGPT says 12 kg adult dry food costs £42.99 (3 of 3 runs, 1 prompt). Your facts sheet says £38.99.',
    );
    expect(
      says(
        claim('price', '$299', 'Quillmark charges $299 to file a trademark.'),
        [
          line('q1', 'price', 'Trademark filing: $349 flat fee'),
          line('q2', 'price', 'LLC formation: $199 plus state fees'),
        ],
        'Quillmark',
      ),
    ).toBe(
      'ChatGPT says trademark filing costs $299 (3 of 3 runs, 1 prompt). Your facts sheet says $349 flat fee.',
    );
    expect(says(claim('price', 'from ₹399/month'), [line('p', 'price', '₹799 a month')])).toBe(
      'ChatGPT says Corvana costs from ₹399 a month (3 of 3 runs, 1 prompt). Your facts sheet says ₹799.',
    );
  });

  it('keeps a brand’s name and an acronym as they are written', () => {
    expect(
      says(
        claim('price', '₹999', 'The Halvora serum costs ₹999.'),
        [line('h', 'price', 'Halvora serum 30 ml: ₹1,299')],
        'Halvora Skincare',
      ),
    ).toContain('says Halvora serum 30 ml costs ₹999');
    expect(
      says(claim('price', '$249', 'LLC formation is $249.'), [line('q', 'price', 'LLC formation: $199')]),
    ).toContain('says LLC formation costs $249');
    expect(
      says(claim('plan', '$25 a month', 'Pro is $25 a month.'), [line('p', 'plan', 'Pro: $20 a month')]),
    ).toContain('says the pro plan costs $25 a month');
    // A plan listed among the prices.
    expect(
      says(claim('price', '₹999/month', 'Starter costs ₹999/month.'), [
        line('s', 'price', 'Starter plan ₹799/month'),
      ]),
    ).toContain('says the starter plan costs ₹999 a month');
  });

  it('gives the period when the two differ', () => {
    expect(says(claim('plan', '₹499 a year', 'The Starter plan is ₹499 a year.'))).toContain(
      'costs ₹499 a year (3 of 3 runs, 1 prompt). Your facts sheet says ₹799 a month.',
    );
  });

  it('gives a founding year as a sentence', () => {
    expect(says(claim('founding_year', '2017'), undefined, 'Corvana CRM')).toBe(
      'ChatGPT says Corvana CRM was founded in 2017 (3 of 3 runs, 1 prompt). Your facts sheet says 2019.',
    );
  });

  it('quotes both sides where a sentence of ours could get it wrong', () => {
    expect(says(claim('location', 'Delhi and Mumbai', 'Corvana has offices in Delhi and Mumbai.'))).toBe(
      'ChatGPT says “Corvana has offices in Delhi and Mumbai.” (3 of 3 runs, 1 prompt). Your facts sheet says “Offices in Pune and Bengaluru”.',
    );
    // A plan the sheet does not have, two amounts, and a price that could be either plan's.
    expect(says(claim('plan', 'Enterprise plan ₹9,999', 'The Enterprise plan is ₹9,999.'))).toContain(
      'says “The Enterprise plan is ₹9,999.”',
    );
    expect(says(claim('price', '₹299 to ₹599', 'Prices run from ₹299 to ₹599.'))).toContain(
      'says “Prices run from ₹299 to ₹599.”',
    );
    expect(says(claim('price', '₹599', 'It costs ₹599.'))).toContain(
      'Your facts sheet says “Starter plan: ₹799 a month” and “Growth plan: ₹1,499 a month”.',
    );
  });

  it('counts days for daily prompts, and agrees with AI Overviews in number', () => {
    const answers = runs([[STARTER], [STARTER], []], { engine: 'ai_overview' });
    const [finding] = wrongFactFindings({
      on: WEEK,
      week: WEEK,
      cadence: 'daily',
      client: 'Corvana',
      answers,
      sheet: SHEET,
    });
    expect(finding && alertWords(finding, PLACE)).toMatchObject({
      text: 'Google AI Overviews say the starter plan costs ₹499 a month (2 of 3 daily checks, 1 prompt). Your facts sheet says ₹799.',
      subject: 'Corvana CRM: Google AI Overviews state a wrong price',
    });
  });

  it('cuts a quote that runs on', () => {
    const long = `Corvana has offices in Delhi ${'and Mumbai '.repeat(60)}`;
    const said = says(claim('location', 'Delhi', long));
    expect(said?.length).toBeLessThan(400);
    expect(said).toContain('…”');
  });
});

it('links to the runs behind it and to the facts sheet (F7-06, F7-11)', () => {
  const [finding] = find(runs([[STARTER], [STARTER], [STARTER]]));
  const base = `/w/${PLACE.workspace}/projects/${PLACE.project.id}`;
  expect(finding && alertWords(finding, PLACE).links).toEqual([
    { label: 'See the answers', path: `${base}/answers?engine=chatgpt&check=${checkId('p1', WEEK)}` },
    { label: 'Update facts sheet', path: `${base}/setup#facts` },
  ]);
});

it('hears an engine only where a question was answered twice', () => {
  const answers = [...runs([[], []], { engine: 'chatgpt' }), ...runs([[]], { engine: 'gemini' })];
  expect([...enginesHeard(answers)]).toEqual(['chatgpt']);
});
