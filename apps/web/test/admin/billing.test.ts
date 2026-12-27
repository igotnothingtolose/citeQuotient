import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchBillingAccounts, fetchBillingSettings, toBillingAccounts } from '../../lib/admin/billing';
import { WORKSPACE_ADMIN_MESSAGES } from '../../lib/admin/workspaces';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { accountRow, SELLER, WORKSPACE_ID } from './rows';

/* What has to be in before anybody can pay, and how workspaces pay (step 15 sections 4.3 and 4.10). */

const session = vi.hoisted(() => ({ getSessionUser: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/auth/session', () => session);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const { currencyAction, gstinStatusAction, letterAction, paymentsOpenAction, sellerAction } =
  await import('../../app/admin/actions');

let db: FakeDb;
beforeEach(() => {
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  session.getSessionUser.mockResolvedValue({ id: 'u1' });
});

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const refuse = (rpc: string, hint: string) => db.onRpc(rpc, { data: null, error: { hint, message: 'x' } });

describe('the billing settings', () => {
  const NOW = new Date('2026-12-27T09:00:00Z');
  const letters = (...years: string[]) =>
    db.on('seller_luts', 'select', {
      data: years.map((financial_year) => ({ financial_year, arn: 'AD0904260012345' })),
      error: null,
    });
  const at = (now: Date) => fetchBillingSettings(db.client, now);

  it('ask for this financial year’s letter, and for the next one a month ahead', async () => {
    expect(await at(NOW)).toMatchObject({
      letterMissing: '2026-27 is missing, so customers abroad cannot pay.',
      nextLetter: '2026-27',
    });
    letters('2026-27');
    expect(await at(NOW)).toMatchObject({ letterMissing: null, nextLetter: '2027-28' });
    expect(await at(new Date('2027-02-28T12:00:00Z'))).toMatchObject({ letterMissing: null });
    expect(await at(new Date('2027-03-02T12:00:00Z'))).toMatchObject({
      letterMissing: '2027-28 is needed from 1 Apr 2027, or customers abroad cannot pay.',
    });
    // The financial year begins at midnight in India.
    expect(await at(new Date('2027-03-31T18:30:00Z'))).toMatchObject({
      letterMissing: '2027-28 is missing, so customers abroad cannot pay.',
      nextLetter: '2027-28',
    });
    letters('2027-28', '2026-27');
    expect(await at(new Date('2027-03-02T12:00:00Z'))).toMatchObject({ letterMissing: null });
  });

  it('say what the nightly comparison found, and when it did not run', async () => {
    const compared = async (value: Record<string, unknown>, updated_at: string) => {
      db.on('ops_flags', 'select', {
        data: [{ key: 'billing_reconciled', value, updated_at }],
        error: null,
      });
      return (await at(NOW)).compared;
    };
    const night = '2026-12-26T21:30:00Z';
    expect(await compared({ mandates: 12, payments: 1, differences: 0 }, night)).toEqual({
      words: '26 Dec 2026, 21:30 UTC: 12 mandates and 1 payment, all as in our books.',
      wrong: false,
    });
    expect(await compared({ mandates: 1, payments: 0, differences: 2 }, night)).toEqual({
      words: '26 Dec 2026, 21:30 UTC: 1 mandate and 0 payments, with 2 differences: see the alerts.',
      wrong: true,
    });
    expect(await compared({ mandates: 1, payments: 0, differences: 0 }, '2026-12-25T21:30:00Z')).toEqual({
      words: 'Not since 25 Dec 2026, 21:30 UTC: 1 mandate and 0 payments. Look at the worker’s log.',
      wrong: true,
    });
  });

  it('are read whole or not at all', async () => {
    db.on('seller_details', 'select', { data: null, error: { code: '42501', message: 'no' } });
    await expect(at(NOW)).rejects.toThrow('could not be read (42501)');
  });
});

describe('opening payment', () => {
  it('is a switch, and says what has to come first', async () => {
    expect(await paymentsOpenAction({}, form({ on: 'on' }))).toEqual({ notice: 'Payment is open.' });
    expect(await paymentsOpenAction({}, form({ on: '' }))).toEqual({ notice: 'Payment is closed.' });
    expect(db.rpcCalls.map(({ args }) => args)).toEqual([{ p_on: true }, { p_on: false }]);
    refuse('set_payments_open', 'seller_missing');
    expect(await paymentsOpenAction({}, form({ on: 'on' }))).toEqual({
      error: WORKSPACE_ADMIN_MESSAGES.sellerMissing,
    });
  });
});

describe('our own company', () => {
  const typed = {
    legal_name: SELLER.legal_name,
    address: SELLER.address,
    gstin: '09 aamca7316r1zw',
    sac: ' 998314 ',
    email: SELLER.email,
  };

  it('is saved with its GSTIN as the portal writes it', async () => {
    expect(await sellerAction({}, form(typed))).toEqual({ notice: 'Saved. The next invoices carry it.' });
    expect(db.rpcCalls).toEqual([
      {
        name: 'save_seller_details',
        args: {
          p_legal_name: SELLER.legal_name,
          p_address: SELLER.address,
          p_gstin: SELLER.gstin,
          p_sac: SELLER.sac,
          p_email: SELLER.email,
        },
      },
    ]);
  });

  it('keeps what was typed when a character of the GSTIN is wrong, and saves nothing', async () => {
    // The prototype's own example, whose last character does not fit the others.
    const wrong = { ...typed, gstin: '09AAMCA7316R1ZP' };
    expect(await sellerAction({}, form(wrong))).toEqual({
      error: 'One of its characters is mistyped: they don’t fit together.',
      field: 'gstin',
      values: wrong,
    });
    expect(db.rpcCalls).toEqual([]);
    refuse('save_seller_details', 'seller_invalid');
    expect(await sellerAction({}, form(typed))).toMatchObject({
      error: WORKSPACE_ADMIN_MESSAGES.sellerInvalid,
    });
  });

  it('has a letter for each financial year', async () => {
    const letter = { year: ' 2026-27', arn: 'AD09 0426 0012345' };
    expect(await letterAction({}, form(letter))).toEqual({ notice: 'Saved.' });
    expect(db.rpcCalls).toEqual([
      { name: 'save_seller_lut', args: { p_financial_year: '2026-27', p_arn: 'AD0904260012345' } },
    ]);
    refuse('save_seller_lut', 'lut_invalid');
    expect(await letterAction({}, form(letter))).toEqual({
      error: WORKSPACE_ADMIN_MESSAGES.lutInvalid,
      field: 'lut',
      values: letter,
    });
  });
});

describe('how workspaces pay', () => {
  it('is sorted into what to look up, what was looked up, the exceptions and who may have one', () => {
    const accounts = toBillingAccounts([
      accountRow(),
      accountRow({ workspace_id: 'active', gstin_status: 'active', priced: true }),
      accountRow({ workspace_id: 'abroad', billing_country: 'GB', gstin: null, gstin_status: null }),
      accountRow({ workspace_id: 'dollars', currency: 'USD', gstin: null, gstin_status: null }),
      accountRow({ workspace_id: 'planless', currency: null, gstin: null, gstin_status: null }),
    ]);
    const ids = (lines: readonly { readonly workspaceId: string }[]) =>
      lines.map(({ workspaceId }) => workspaceId);
    expect(ids(accounts.toLookUp)).toEqual([WORKSPACE_ID]);
    expect(ids(accounts.lookedUp)).toEqual(['active']);
    expect(accounts.exceptions).toMatchObject([{ workspaceId: 'dollars', currency: 'USD', usual: 'INR' }]);
    expect(ids(accounts.choices)).toEqual([WORKSPACE_ID, 'abroad']);
  });

  it('is read whole or not at all', async () => {
    db.onRpc('admin_billing_accounts', { data: null, error: { code: '42501', message: 'no' } });
    await expect(fetchBillingAccounts(db.client)).rejects.toThrow('could not be read (42501)');
  });

  it('takes down what the portal says of the number that was looked up', async () => {
    const asked = { workspace: WORKSPACE_ID, gstin: '27AAKFN4821M1ZV', status: 'inactive' };
    expect(await gstinStatusAction({}, form(asked))).toEqual({ notice: 'Saved.' });
    expect(db.rpcCalls).toEqual([
      {
        name: 'admin_set_gstin_status',
        args: { p_workspace_id: WORKSPACE_ID, p_gstin: '27AAKFN4821M1ZV', p_status: 'inactive' },
      },
    ]);
    expect(await gstinStatusAction({}, form({ ...asked, status: 'fine' }))).toHaveProperty('error');
    expect(db.rpcCalls).toHaveLength(1);
    refuse('admin_set_gstin_status', 'gstin_changed');
    expect(await gstinStatusAction({}, form(asked))).toEqual({
      error: WORKSPACE_ADMIN_MESSAGES.gstinChanged,
    });
  });

  it('sets another currency, and marks what stands in the way', async () => {
    const asked = { workspace: WORKSPACE_ID, currency: 'USD' };
    expect(await currencyAction({}, form(asked))).toEqual({ notice: 'Its plans cost USD from now on.' });
    expect(db.rpcCalls).toEqual([
      { name: 'admin_set_currency', args: { p_workspace_id: WORKSPACE_ID, p_currency: 'USD' } },
    ]);
    expect(await currencyAction({}, form({ ...asked, workspace: '' }))).toMatchObject({
      error: WORKSPACE_ADMIN_MESSAGES.workspace,
      field: 'workspace',
    });
    expect(await currencyAction({}, form({ ...asked, currency: 'EUR' }))).toMatchObject({
      error: WORKSPACE_ADMIN_MESSAGES.currency,
      field: 'currency',
    });
    for (const [hint, error, field] of [
      ['currency_in_use', WORKSPACE_ADMIN_MESSAGES.currencyInUse, 'workspace'],
      ['currency_without_plan', WORKSPACE_ADMIN_MESSAGES.currencyWithoutPlan, 'workspace'],
      ['currency_unpriced', WORKSPACE_ADMIN_MESSAGES.currency, 'currency'],
    ] as const) {
      refuse('admin_set_currency', hint);
      expect(await currencyAction({}, form(asked)), hint).toEqual({ error, field, values: asked });
    }
  });
});
