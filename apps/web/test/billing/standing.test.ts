import { describe, expect, it } from 'vitest';
import { placeOf } from '../../lib/billing/read';
import { pagePanel, planStanding, taxWords, type StandingInput } from '../../lib/billing/standing';
import { PLANS } from '../workspaces/plan-rows';
import { at, checkoutRow, DAY_18, detailsRow, offerRow, paidRow, unpaidRow } from './rows';

const INDIA = placeOf('IN', { offer: offerRow(), details: detailsRow() });
const ABROAD = placeOf('GB', { offer: offerRow(), details: detailsRow({ state: null }) });

const standing = (over: Partial<StandingInput> = {}) =>
  planStanding({
    subscription: paidRow(),
    plans: PLANS,
    checkouts: [checkoutRow({ state: 'done', requested_at: '2026-11-21T06:00:00.000Z' })],
    place: INDIA,
    now: DAY_18,
    ...over,
  });

const facts = ({ facts }: ReturnType<typeof standing>) => facts.map(({ term, words }) => `${term}: ${words}`);

describe('how a plan stands (step 15 sections 4.2 to 4.8)', () => {
  it('says what it costs with GST, when it renews and how it is paid', () => {
    const plan = standing();
    expect(plan).toMatchObject({
      name: 'Agency Starter',
      price: '₹9,999.00 a month + 18% GST = ₹11,798.82',
      founding: null,
      pill: { tone: 'up', text: 'Active' },
      method: 'Visa card ending 4366',
      can: { change: true, cancel: 'at_end', keep: false, method: true, renew: false },
      approve: null,
    });
    expect(facts(plan)).toEqual(['Renews: 21 Dec 2026']);
    expect(plan.until).toBe('20 Dec 2026');
    expect(plan.currency).toBe('INR · follows the billing country (India)');
  });

  it('says that an export carries no GST (F8-10), and that an exception was made for the currency', () => {
    const plan = standing({
      subscription: paidRow({ currency: 'USD', price_minor: 11_900 }),
      checkouts: [],
      place: ABROAD,
    });
    expect(plan.price).toBe('$119.00 a month · export of services, no GST');
    expect(plan.currency).toBe('USD · follows the billing country (United Kingdom)');
    expect(standing({ subscription: paidRow({ currency: 'USD', price_minor: 11_900 }) }).currency).toBe(
      'USD · set by our team',
    );
  });

  it('names the founding price and its last day (F8-11)', () => {
    const subscription = paidRow({ price_minor: 599_900, founding: true, founding_until: '2028-11-21' });
    expect(standing({ subscription, checkouts: [] })).toMatchObject({
      price: '₹5,999.00 a month + 18% GST = ₹7,078.82',
      founding: 'Founding price, kept until 21 Nov 2028',
    });
  });

  it('once cancelled gives access until the last day, and the way back (F8-13)', () => {
    const plan = standing({ subscription: paidRow({ cancel_at_period_end: true }) });
    expect(plan.pill).toEqual({ tone: 'down', text: 'Cancels 20 Dec' });
    expect(facts(plan)[0]).toBe('Access until: 20 Dec 2026');
    expect(plan.method).toBeNull();
    expect(plan.can).toEqual({ change: false, cancel: null, keep: true, method: false, renew: false });
  });

  it('names the plan that waits for the renewal, and asks to approve its price', () => {
    const plan = standing({
      subscription: paidRow({
        currency: 'USD',
        plan_id: 'growth',
        price_minor: 29_900,
        next_plan_id: 'starter',
        next_interval: 'month',
        next_founding: false,
        next_price_minor: 11_900,
      }),
      checkouts: [checkoutRow({ state: 'done', currency: 'USD', renews_minor: 29_900 })],
      place: ABROAD,
    });
    expect(facts(plan)[1]).toBe('From 21 Dec: Agency Starter, $119.00 a month · export of services, no GST');
    expect(plan.approve).toBe(
      'Your payment method may take $299.00, and the renewal on 21 Dec 2026 costs $119.00. Approve the new amount, or we send you a payment page before the renewal.',
    );
  });

  it('says that the list price follows a founding price', () => {
    const plan = standing({
      subscription: paidRow({
        price_minor: 599_900,
        founding: true,
        founding_until: '2026-12-21',
        next_plan_id: 'starter',
        next_interval: 'month',
        next_founding: false,
        next_price_minor: 999_900,
      }),
    });
    expect(facts(plan)[1]).toBe(
      'From 21 Dec: The list price, ₹9,999.00 a month + 18% GST = ₹11,798.82: your founding price ends then',
    );
  });

  it('is paid by a link above the auto-debit limit, from 7 days before the renewal (F8-12)', () => {
    const subscription = paidRow({
      plan_id: 'growth',
      price_minor: 2_499_900,
      collection: 'link',
      method_label: 'UPI',
    });
    expect(standing({ subscription })).toMatchObject({
      method: 'A payment link for each renewal; the next comes on 14 Dec 2026',
      can: { method: false, renew: false },
      approve: null,
    });
    const now = new Date(at('2026-12-14'));
    expect(standing({ subscription, now }).can.renew).toBe(true);
    // Our own page for it is open already, or it was paid.
    const asked = [checkoutRow({ kind: 'renewal' })];
    expect(standing({ subscription, now, checkouts: asked }).can.renew).toBe(false);
    const paid = { ...subscription, paid_until: at('2027-01-21') };
    const ahead = standing({ subscription: paid, now });
    expect(ahead.can.renew).toBe(false);
    expect(facts(ahead)[0]).toBe('Renews: 21 Jan 2027');
    expect(ahead.until).toBe('20 Jan 2027');
  });

  it('while a renewal is late says since when, and lets the Owner pay it or go (F8-14)', () => {
    const period = { period_start: at('2026-12-21'), period_end: at('2027-01-21') };
    const late = { ...paidRow(), ...period, paid_until: at('2026-12-21') };
    const now = new Date(at('2026-12-23'));
    const overdue = standing({ subscription: { ...late, status: 'past_due' }, now });
    expect(overdue.pill).toEqual({ tone: 'bad', text: 'Payment overdue' });
    expect(facts(overdue)[0]).toBe('Payment due: 21 Dec 2026');
    expect(overdue.can).toEqual({ change: true, cancel: 'now', keep: false, method: false, renew: true });
    // The bank is still being asked.
    expect(standing({ subscription: late, now }).can).toEqual({
      change: true,
      cancel: 'if_unpaid',
      keep: false,
      method: false,
      renew: false,
    });
  });

  it('has nothing to pay or cancel on a free plan or one we agreed together', () => {
    expect(standing({ subscription: unpaidRow('free') })).toMatchObject({
      name: 'Free',
      price: 'Nothing is charged',
      can: { change: true, cancel: null },
    });
    expect(standing({ subscription: unpaidRow('scale') })).toMatchObject({
      name: 'Agency Scale',
      price: 'The price we agreed with you',
      can: { change: false, cancel: null },
    });
  });
});

describe('the payment page that was asked for (S15-20)', () => {
  const panel = (over: Parameters<typeof checkoutRow>[0] = {}, now = DAY_18) =>
    pagePanel([checkoutRow(over)], PLANS, now);

  it('is waited for, and leads to Razorpay once it is open', () => {
    expect(panel({ state: 'requested', url: null, expires_at: null })).toMatchObject({
      title: 'Opening Razorpay’s page…',
      page: null,
      look: 2,
    });
    expect(panel()).toMatchObject({
      title: 'Razorpay’s page is ready.',
      text: 'Agency Starter, 8 Dec 2026 – 7 Jan 2027: ₹11,798.82, then ₹11,798.82 a month. Your card or UPI details never pass through us.',
      page: { url: 'https://rzp.example/i/abc', button: 'Pay ₹11,798.82' },
      look: 5,
    });
  });

  it('says when opening it takes long', () => {
    const slow = panel(
      { state: 'requested', url: null, expires_at: null },
      new Date(DAY_18.getTime() + 60_000),
    );
    expect(slow).toMatchObject({
      look: 10,
      text: expect.stringContaining('longer than usual') as unknown,
    });
  });

  it('charges nothing for another payment method', () => {
    expect(panel({ kind: 'method', net_minor: null, tax_minor: null, total_minor: null })).toMatchObject({
      text: 'Nothing is charged now; the renewals are ₹11,798.82 a month. Your card or UPI details never pass through us.',
      page: { button: 'Continue to Razorpay' },
    });
  });

  it('shows a renewal’s link for as long as it lies there, without looking all the time', () => {
    expect(
      panel({ kind: 'renewal', renews_minor: null, requested_at: '2026-12-05T06:00:00.000Z' }),
    ).toMatchObject({ title: 'The renewal is ready to pay.', look: null });
  });

  it('says for a while that a payment came through', () => {
    const done = { state: 'done', settled_at: '2026-12-08T05:59:50.000Z' } as const;
    expect(panel(done)).toMatchObject({
      tone: 'acc',
      title: 'You’re on Agency Starter.',
      text: '₹11,798.82 received. New limits are live.',
    });
    expect(panel({ ...done, kind: 'upgrade', plan_id: 'growth' })!.title).toBe('Upgraded to Agency Growth.');
    expect(panel({ ...done, kind: 'renewal' })!.text).toBe('₹11,798.82 received. Agency Starter goes on.');
    expect(panel({ ...done, kind: 'method', total_minor: null })!.title).toBe('Payment method updated.');
    expect(panel(done, new Date(DAY_18.getTime() + 20 * 60_000))).toBeNull();
  });

  it('says why one was not opened, for a day', () => {
    const failed = { state: 'failed', problem: 'provider', settled_at: '2026-12-08T05:59:50.000Z' } as const;
    expect(panel(failed)).toMatchObject({
      tone: 'warn',
      title: 'The payment page was not opened. Nothing was charged.',
      page: null,
    });
    expect(panel(failed, new Date(DAY_18.getTime() + 25 * 3_600_000))).toBeNull();
  });

  it('says nothing of one that was never used, or that another took the place of', () => {
    for (const state of ['expired', 'cancelled'] as const)
      expect(panel({ state, settled_at: '2026-12-08T05:59:50.000Z' })).toBeNull();
    expect(pagePanel([], PLANS, DAY_18)).toBeNull();
  });
});

describe('the tax on a workspace’s invoices (F8-09, F8-10)', () => {
  it('follows the two states, and is none abroad', () => {
    expect(taxWords('IN', '27', '09')).toBe('IGST 18%: place of supply Maharashtra, we’re in Uttar Pradesh');
    expect(taxWords('IN', '09', '09')).toBe('CGST 9% + SGST 9%: same state as us');
    expect(taxWords('GB', null, '09')).toBe('No GST: supply meant for export under LUT');
    expect(taxWords('IN', null, '09')).toBe('GST 18%, split by your state');
  });
});
