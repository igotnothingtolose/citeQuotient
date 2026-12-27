import { beforeEach, describe, expect, it } from 'vitest';
import {
  askForExport,
  askForPage,
  cancelPlan,
  changeAtRenewal,
  keepPlan,
  saveDetails,
  startPayment,
  type TypedDetails,
} from '../../lib/billing/flows';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { at, W } from './rows';

let db: FakeDb;
beforeEach(() => {
  db = fakeDb();
});

const refusal = (hint: string) => ({ data: null, error: { hint, message: 'refused' } });

describe('asking for a payment page (S15-20)', () => {
  it('files what is bought, and never an amount', async () => {
    const outcome = await askForPage(db.client, W, { kind: 'upgrade', planId: 'growth', interval: 'year' });
    expect(outcome).toEqual({ ok: true, notice: 'Opening Razorpay’s page…' });
    expect(db.rpcCalls).toEqual([
      {
        name: 'request_checkout',
        args: { p_workspace_id: W, p_kind: 'upgrade', p_plan_id: 'growth', p_interval: 'year' },
      },
    ]);
  });

  it('lets the database say which plan a renewal or another method is for', async () => {
    for (const kind of ['renewal', 'method'])
      await askForPage(db.client, W, { kind, planId: 'growth', interval: 'year' });
    for (const { args } of db.rpcCalls) expect(args).toMatchObject({ p_plan_id: null, p_interval: null });
  });

  it('asks for nothing that is none of ours', async () => {
    expect(await askForPage(db.client, W, { kind: 'refund', planId: 'starter', interval: 'month' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.unavailable,
    });
    expect(await askForPage(db.client, W, { kind: 'subscribe', planId: 'starter', interval: 'day' })).toEqual(
      {
        ok: false,
        error: WORKSPACE_MESSAGES.planUnavailable,
      },
    );
    expect(db.rpcCalls).toEqual([]);
  });

  it('says why not in words', async () => {
    db.onRpc('request_checkout', refusal('payments_closed'));
    expect(
      await askForPage(db.client, W, { kind: 'subscribe', planId: 'starter', interval: 'month' }),
    ).toEqual({
      ok: false,
      error: 'Payment is not open yet. Your plan and your data stay as they are.',
    });
  });
});

describe('asking for a copy of the data (F8-13)', () => {
  it('files the wish, and says why not when one was just made', async () => {
    expect(await askForExport(db.client, W)).toMatchObject({ ok: true });
    expect(db.rpcCalls).toEqual([{ name: 'request_data_export', args: { p_workspace_id: W } }]);
    db.onRpc('request_data_export', refusal('export_rate'));
    expect(await askForExport(db.client, W)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.exportRate });
  });
});

describe('a change that waits for the renewal (F8-13)', () => {
  it('names the plan and its day', async () => {
    db.on('subscriptions', 'select', {
      data: [{ period_end: at('2026-12-21'), next_plan_id: 'starter' }],
      error: null,
    });
    db.on('plans', 'select', { data: [{ name: 'Agency Starter' }], error: null });
    expect(await changeAtRenewal(db.client, W, { planId: 'starter', interval: 'month' })).toEqual({
      ok: true,
      notice: 'Switching to Agency Starter on 21 Dec 2026.',
    });
    expect(db.rpcCalls[0]).toEqual({
      name: 'change_plan_at_renewal',
      args: { p_workspace_id: W, p_plan_id: 'starter', p_interval: 'month' },
    });
  });

  it('says so when it was taken back', async () => {
    db.on('subscriptions', 'select', {
      data: [{ period_end: at('2026-12-21'), next_plan_id: null }],
      error: null,
    });
    db.on('plans', 'select', { data: [{ name: 'Agency Growth' }], error: null });
    expect(await changeAtRenewal(db.client, W, { planId: 'growth', interval: 'month' })).toEqual({
      ok: true,
      notice: 'You stay on Agency Growth.',
    });
  });

  it('is refused with the reason', async () => {
    db.onRpc('change_plan_at_renewal', refusal('renewal_paid'));
    expect(await changeAtRenewal(db.client, W, { planId: 'starter', interval: 'month' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.renewalPaid,
    });
  });
});

describe('cancelling and coming back (F8-13)', () => {
  it('takes one of the reasons offered, or none', async () => {
    await cancelPlan(db.client, W, 'Too expensive');
    await cancelPlan(db.client, W, '');
    await cancelPlan(db.client, W, 'something typed into the request');
    expect(db.rpcCalls.map(({ args }) => args.p_reason)).toEqual(['Too expensive', null, null]);
  });

  it('keeps the plan, or says that it is over', async () => {
    expect(await keepPlan(db.client, W)).toEqual({
      ok: true,
      notice: 'Your plan continues. Nothing else changes.',
    });
    db.onRpc('keep_subscription', refusal('subscription_not_active'));
    expect(await keepPlan(db.client, W)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.subscriptionNotActive,
    });
  });
});

describe('billing details (F8-09, F8-17)', () => {
  const india = { id: W, billingCountry: 'IN' };
  const typed: TypedDetails = {
    legalName: ' Northlight  Digital LLP ',
    address: '4 Prabhat Road\nPune 411004 ',
    state: '27',
    gstin: '',
  };
  // The prototype's GSTIN has a wrong check character; this is the same number with the right one.
  const GSTIN = '27AAKFN4821M1ZV';

  it('stores them tidied, with the GSTIN as the portal writes it', async () => {
    const outcome = await saveDetails(db.client, india, { ...typed, gstin: ' 27aakfn4821m1zv ' });
    expect(outcome).toEqual({ ok: true, notice: 'Billing details saved. The next invoice uses them.' });
    expect(db.rpcCalls[0]!.args).toEqual({
      p_workspace_id: W,
      p_legal_name: 'Northlight Digital LLP',
      p_address: '4 Prabhat Road\nPune 411004',
      p_state: '27',
      p_gstin: GSTIN,
    });
  });

  it('refuses a GSTIN that cannot be right, and one of another state', async () => {
    const wrong = async (gstin: string, state = '27') => {
      const outcome = await saveDetails(db.client, india, { ...typed, gstin, state });
      return outcome.ok ? null : outcome.error;
    };
    expect(await wrong('27AAKFN4821M1Z')).toBe(
      'Doesn’t match the 15-character GSTIN format. Without a valid GSTIN, invoices are issued business-to-consumer. Fix it, or leave the GSTIN empty.',
    );
    expect(await wrong('27AAKFN4821M1ZQ')).toContain('One of its characters is mistyped');
    expect(await wrong(GSTIN, '09')).toBe(
      'This GSTIN is registered in Maharashtra. Choose that state, or enter the GSTIN of your registration in Uttar Pradesh.',
    );
    expect(db.rpcCalls).toEqual([]);
  });

  it('needs a name and an address, and in India a state', async () => {
    for (const missing of [{ legalName: ' ' }, { address: '' }, { state: '' }, { state: '99' }])
      expect((await saveDetails(db.client, india, { ...typed, ...missing })).ok).toBe(false);
    expect(db.rpcCalls).toEqual([]);
  });

  it('asks for neither abroad', async () => {
    await saveDetails(db.client, { id: W, billingCountry: 'GB' }, { ...typed, state: '27', gstin: GSTIN });
    expect(db.rpcCalls[0]!.args).toMatchObject({ p_state: null, p_gstin: null });
  });
});

describe('sign-up’s payment (F8-09)', () => {
  const typed: TypedDetails = {
    legalName: 'Northlight Digital LLP',
    address: '4 Prabhat Road, Pune 411004',
    state: '27',
    gstin: '',
  };
  const buys = { kind: 'subscribe', planId: 'starter', interval: 'month' };

  it('saves whom the invoice is for, and then asks for the page', async () => {
    expect(await startPayment(db.client, { id: W, billingCountry: 'IN' }, typed, buys)).toMatchObject({
      ok: true,
    });
    expect(db.rpcCalls.map(({ name }) => name)).toEqual(['save_billing_details', 'request_checkout']);
  });

  it('asks for no page while the details are wrong', async () => {
    const outcome = await startPayment(
      db.client,
      { id: W, billingCountry: 'IN' },
      { ...typed, state: '' },
      buys,
    );
    expect(outcome).toEqual({ ok: false, error: WORKSPACE_MESSAGES.billingState });
    db.onRpc('save_billing_details', refusal('not_owner'));
    expect((await startPayment(db.client, { id: W, billingCountry: 'IN' }, typed, buys)).ok).toBe(false);
    expect(db.rpcCalls.map(({ name }) => name)).toEqual(['save_billing_details']);
  });
});
