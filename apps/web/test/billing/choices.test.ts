import type { Interval } from '@cq/billing';
import { describe, expect, it } from 'vitest';
import { planChoices, type Choice, type ChoicesInput } from '../../lib/billing/choices';
import { placeOf } from '../../lib/billing/read';
import { plain } from '../../lib/billing/words';
import { PLANS } from '../workspaces/plan-rows';
import { DAY_18, detailsRow, offerRow, paidRow, PRICES, unpaidRow } from './rows';

const USED = { projects: 4, prompts: 86, daily_prompts: 0 };

/** Northlight Digital in Maharashtra, on day 18 of 30 of Agency Starter. */
function input(over: Partial<ChoicesInput> = {}): ChoicesInput {
  return {
    type: 'agency',
    plans: PLANS,
    prices: PRICES,
    offer: offerRow(),
    subscription: paidRow(),
    used: USED,
    place: placeOf('IN', { offer: offerRow(), details: detailsRow() }),
    now: DAY_18,
    ...over,
  };
}

function choose(planId: string, interval: Interval, over: Partial<ChoicesInput> = {}): Choice {
  const plan = planChoices(input(over)).find((candidate) => candidate.planId === planId);
  return plan![interval]!;
}

const said = ({ does, kind, button, title, text }: Choice) => ({
  does,
  kind,
  button,
  words: `${title} ${plain(text)}`,
});

const trial = { subscription: unpaidRow('trial') };

describe('a workspace that pays for no plan yet', () => {
  it('sees the plans for its kind at the list price, by the month and by the year', () => {
    const plans = planChoices(input(trial));
    expect(plans.map((plan) => plan.name)).toEqual(['Agency Starter', 'Agency Growth']);
    expect(plans[0]!.month).toMatchObject({ price: '₹9,999', per: ' a month', tax: '+ 18% GST' });
    expect(plans[0]!.year).toMatchObject({ price: '₹99,990', per: ' a year' });
    expect(planChoices(input({ ...trial, type: 'brand' })).map((plan) => plan.name)).toEqual(['Brand']);
  });

  it('is told what is due today with GST, and what each renewal takes by itself (F8-09)', () => {
    expect(said(choose('starter', 'month', trial))).toEqual({
      does: 'pay',
      kind: 'subscribe',
      button: 'Continue to payment',
      words:
        'Starts today. ₹9,999.00 + ₹1,799.82 GST = ₹11,798.82 today, for 8 Dec 2026 – 7 Jan 2027. New limits apply at once.',
    });
    expect(choose('starter', 'month', trial).after).toBe(
      'After that ₹11,798.82 a month, charged by itself with the card, UPI AutoPay or e-mandate you choose on Razorpay’s page. You can cancel any time.',
    );
  });

  it('is offered the founding price while places are left, with its 24 months (F8-11)', () => {
    const founding = { ...trial, offer: offerRow({ founding: true, founding_left: 16 }) };
    const month = choose('starter', 'month', founding);
    expect(month.price).toBe('₹9,999');
    expect(month.founding).toBe('Founding price ₹5,999 for 24 months · 16 of 25 places left');
    expect(plain(month.text)).toContain('₹5,999.00 + ₹1,079.82 GST = ₹7,078.82 today');
    expect(month.after).toContain('We write to you 30 days before the founding price ends.');
    expect(choose('starter', 'year', founding).founding).toBe(
      'Founding price ₹59,990 a year for 24 months · 16 of 25 places left',
    );
  });

  it('has a year of Growth in rupees offered first, and its month by a payment link (F8-12)', () => {
    const [starter, growth] = planChoices(input(trial));
    expect(starter!.byLink).toBeNull();
    expect(growth!.byLink).toEqual({
      annual: '₹2,49,990 + GST, two months free, no monthly approvals',
      monthly: 'reminder 3 days before each renewal',
      why: '₹29,498.82 with GST is above the ₹15,000 auto-debit limit, so a monthly UPI or card mandate would need your approval every month.',
    });
    expect(growth!.month!.after).toBe(
      'Each renewal is paid by a link, which comes 7 days before it, with a reminder 3 days before. Nothing is taken by itself.',
    );
    expect(growth!.year!.after).toContain('which comes 30 days before it');
  });

  it('pays in dollars without tax outside India, by card alone (F8-10)', () => {
    const abroad = {
      ...trial,
      offer: offerRow({ currency: 'USD' }),
      place: placeOf('GB', { offer: offerRow(), details: detailsRow({ state: null }) }),
    };
    const month = choose('growth', 'month', abroad);
    expect(month).toMatchObject({ price: '$299', tax: null });
    expect(plain(month.text)).toBe('$299.00 today, for 8 Dec 2026 – 7 Jan 2027. New limits apply at once.');
    expect(month.after).toBe(
      'After that $299.00 a month, charged by itself with the card you choose on Razorpay’s page. You can cancel any time.',
    );
    expect(planChoices(input(abroad)).every((plan) => plan.byLink === null)).toBe(true);
  });

  it('is not offered a plan without a price in its currency (G3)', () => {
    expect(planChoices(input({ ...trial, offer: offerRow({ currency: 'GBP' }) }))).toEqual([]);
  });

  it('counts again as one that pays for none once its plan was paused or has ended', () => {
    for (const status of ['paused', 'cancelled'] as const)
      expect(choose('starter', 'month', { subscription: paidRow({ status }) })).toMatchObject({
        does: 'pay',
        kind: 'subscribe',
      });
  });
});

describe('a bigger plan (F8-13, section 4.7)', () => {
  it('starts at once, for the days left at the difference in price', () => {
    expect(said(choose('growth', 'month'))).toEqual({
      does: 'pay',
      kind: 'upgrade',
      button: 'Switch to Agency Growth',
      words:
        'Upgrade now, prorated. Day 18 of 30: 12 ÷ 30 × (₹24,999 − ₹9,999) = ₹6,000.00 + ₹1,080.00 GST = ₹7,080.00 today. New limits apply at once.',
    });
  });

  it('by the year starts its year today, less what the days left had cost', () => {
    expect(said(choose('growth', 'year')).words).toBe(
      'A year from today. Agency Growth for 8 Dec 2026 – 7 Dec 2027: ₹2,49,990 less ₹4,332.90 for the days left on Agency Starter = ₹2,45,657.10 + ₹44,218.28 GST = ₹2,89,875.38 today. New limits apply at once.',
    );
  });

  it('paying the same plan by the year is a year from today too', () => {
    expect(said(choose('starter', 'year'))).toMatchObject({
      does: 'pay',
      kind: 'upgrade',
      button: 'Switch to paying by the year',
    });
  });

  it('waits until the renewal is paid', () => {
    const late = paidRow({ status: 'past_due', paid_until: paidRow().period_start });
    const asking = paidRow({ paid_until: paidRow().period_start });
    for (const subscription of [late, asking])
      expect(said(choose('growth', 'month', { subscription }))).toMatchObject({
        does: 'nothing',
        words:
          'The renewal comes first. Once Agency Starter is paid for, a bigger plan starts at once and you pay the difference.',
      });
  });

  it('is not sold minutes before the renewal', () => {
    const now = new Date(Date.parse(paidRow().period_end!) - 10 * 60_000);
    expect(choose('growth', 'month', { now })).toMatchObject({
      does: 'nothing',
      title: 'This plan renews within minutes.',
    });
  });
});

describe('a smaller plan (F8-13)', () => {
  const growth = paidRow({ plan_id: 'growth', price_minor: 2_499_900 });

  it('waits for the renewal and says which prompts will pause', () => {
    const used = { projects: 7, prompts: 131, daily_prompts: 12 };
    expect(said(choose('starter', 'month', { subscription: growth, used }))).toEqual({
      does: 'save',
      kind: null,
      button: 'Switch to Agency Starter',
      words:
        'Downgrades take effect at renewal on 21 Dec 2026. You track 131 prompts; Agency Starter allows 100. The lowest-priority 31 will pause, and their history is kept. 12 daily prompts become weekly. You have 7 client projects; Agency Starter allows 5. They stay, and new ones wait until there is room. From then it costs ₹9,999.00 + ₹1,799.82 GST = ₹11,798.82 a month.',
    });
  });

  it('says so when everything fits', () => {
    expect(plain(choose('starter', 'month', { subscription: growth }).text)).toMatch(
      /^Your current usage fits the new plan\. From then/,
    );
  });

  it('keeps the founding price only while its 24 months last at that renewal', () => {
    const founding = (until: string) => ({
      subscription: paidRow({
        plan_id: 'growth',
        price_minor: 1_499_900,
        founding: true,
        founding_until: until,
      }),
      offer: offerRow({ founding: true, founding_until: until }),
    });
    expect(plain(choose('starter', 'month', founding('2028-11-21')).text)).toContain('₹5,999.00 + ₹1,079.82');
    expect(plain(choose('starter', 'month', founding('2026-12-21')).text)).toContain('₹9,999.00 + ₹1,799.82');
  });

  it('is what months in place of a year are, with a bigger plan too', () => {
    const yearly = paidRow({ interval: 'year', price_minor: 9_999_000 });
    expect(said(choose('growth', 'month', { subscription: yearly }))).toMatchObject({
      does: 'save',
      words: expect.stringMatching(/^This change takes effect at renewal on 21 Nov 2027\./) as unknown,
    });
  });
});

describe('the plan one is on', () => {
  it('has nothing to choose', () => {
    expect(said(choose('starter', 'month'))).toEqual({
      does: 'nothing',
      kind: null,
      button: 'Current plan',
      words: ' ',
    });
  });

  it('can be stayed on while a smaller one waits, which cannot be chosen twice', () => {
    const subscription = paidRow({
      plan_id: 'growth',
      price_minor: 2_499_900,
      next_plan_id: 'starter',
      next_interval: 'month',
      next_founding: false,
      next_price_minor: 999_900,
    });
    expect(said(choose('growth', 'month', { subscription }))).toEqual({
      does: 'save',
      kind: null,
      button: 'Stay on Agency Growth',
      words: 'Nothing changes on 21 Dec 2026. The move to Agency Starter is taken back.',
    });
    expect(choose('starter', 'month', { subscription })).toMatchObject({
      does: 'nothing',
      button: 'Already chosen',
      title: 'Already chosen: it starts on 21 Dec 2026.',
    });
  });

  it('never offers to take the list price back once the founding price ends', () => {
    const subscription = paidRow({
      price_minor: 599_900,
      founding: true,
      founding_until: '2026-12-21',
      next_plan_id: 'starter',
      next_interval: 'month',
      next_founding: false,
      next_price_minor: 999_900,
    });
    expect(choose('starter', 'month', { subscription })).toMatchObject({
      does: 'nothing',
      button: 'Current plan',
      title: '',
    });
  });

  it('cannot change while the next period is paid for already', () => {
    const subscription = paidRow({ paid_until: '2027-01-20T18:30:00.000Z' });
    for (const [plan, interval] of [
      ['growth', 'month'],
      ['starter', 'year'],
    ] as const)
      expect(choose(plan, interval, { subscription })).toMatchObject({
        does: 'nothing',
        title: 'The next period is paid for already.',
      });
  });
});
