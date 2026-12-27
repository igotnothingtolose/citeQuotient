import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAdminPayments, refundPayment, toAdminPayment } from '../../lib/admin/payments';
import { WORKSPACE_ADMIN_MESSAGES } from '../../lib/admin/workspaces';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { adminPaymentRow, PAYMENT_ID, refundRow } from './rows';

/* What was paid, for the founders, and giving it back (step 15 section 4.10; F8-17). */

const session = vi.hoisted(() => ({ getSessionUser: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/auth/session', () => session);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const { refundAction } = await import('../../app/admin/actions');

let db: FakeDb;
beforeEach(() => {
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  session.getSessionUser.mockResolvedValue({ id: 'u1' });
});

describe('a payment, for the founders', () => {
  it('offers what is left of it, until a refund waits or less than one rupee is left', () => {
    const left = (refunded_minor: number, states: Parameters<typeof refundRow>[0][] = []) =>
      toAdminPayment(adminPaymentRow({ refunded_minor, refunds: states.map(refundRow) })).left;
    expect(left(0)).toBe('11,798.82');
    expect(left(500_000, [{ state: 'done' }])).toBe('6,798.82');
    expect(left(1_179_782)).toBe('1.00');
    expect(left(1_179_783)).toBeNull();
    expect(left(0, [{ state: 'requested' }])).toBeNull();
    // Razorpay took nothing on, so it can be asked again.
    expect(left(0, [{ state: 'refused', error: 'Not enough balance' }])).toBe('11,798.82');
  });

  it.each([
    [{ state: 'requested' }, 'Being asked of Razorpay', false],
    [{ state: 'requested', error: 'No answer' }, 'Waits for Razorpay: No answer', false],
    [{ state: 'sent' }, 'On its way to the customer', false],
    [{ state: 'done' }, 'With the customer’s bank', false],
    [{ state: 'refused', error: 'Not enough balance' }, 'Razorpay refused: Not enough balance', true],
    [{ state: 'returned', error: 'x' }, 'Did not reach the customer, who is still owed it', true],
  ] as const)('says how far a refund is: %o', (refund, standing, wrong) => {
    const [line] = toAdminPayment(adminPaymentRow({ refunds: [refundRow(refund)] })).refunds;
    expect(line).toMatchObject({ amount: '₹5,000.00', standing, wrong });
  });

  it('is read whole or not at all', async () => {
    db.onRpc('admin_payments', { data: [adminPaymentRow({ workspace_name: null })], error: null });
    expect(await fetchAdminPayments(db.client)).toMatchObject([
      { workspace: 'A deleted workspace', stray: false, total: '₹11,798.82' },
    ]);
    db.onRpc('admin_payments', { data: null, error: { code: '42501', message: 'no' } });
    await expect(fetchAdminPayments(db.client)).rejects.toThrow('could not be read (42501)');
  });
});

describe('giving money back', () => {
  const form = (over: Record<string, string> = {}) => {
    const data = new FormData();
    const fields = { payment: PAYMENT_ID, amount: '₹5,000', reason: 'Two days down', ...over };
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return data;
  };

  it('is asked for in minor units, with or without the end of the plan', async () => {
    expect(await refundAction({}, form())).toEqual({ notice: 'Asked for. Razorpay has it within seconds.' });
    await refundAction({}, form({ amount: '11,798.82', end_plan: 'on' }));
    const asked = { p_payment_id: PAYMENT_ID, p_reason: 'Two days down' };
    expect(db.rpcCalls).toEqual([
      { name: 'admin_refund_payment', args: { ...asked, p_amount_minor: 500_000, p_end_plan: false } },
      { name: 'admin_refund_payment', args: { ...asked, p_amount_minor: 1_179_882, p_end_plan: true } },
    ]);
  });

  it('keeps what was typed when the amount is none, and asks for nothing', async () => {
    for (const amount of ['', 'all of it', '-5', '5.005'])
      expect(await refundAction({}, form({ amount })), amount).toEqual({
        error: WORKSPACE_ADMIN_MESSAGES.refundAmount,
        field: 'amount',
        values: { amount, reason: 'Two days down', end_plan: '' },
      });
    expect(
      (await refundPayment(db.client, { paymentId: 'p1', amount: '1', reason: 'x', endPlan: false })).ok,
    ).toBe(false);
    expect(db.rpcCalls).toEqual([]);
  });

  it('says in words why the database refuses it', async () => {
    db.onRpc('admin_refund_payment', { data: null, error: { hint: 'refund_reason', message: 'x' } });
    expect(await refundAction({}, form({ reason: '' }))).toMatchObject({
      error: WORKSPACE_ADMIN_MESSAGES.refundReason,
      field: 'reason',
    });
    session.getSessionUser.mockResolvedValue(null);
    expect(await refundAction({}, form())).toHaveProperty('error');
  });
});
