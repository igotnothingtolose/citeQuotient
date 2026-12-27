import { describe, expect, it } from 'vitest';
import { fakeProvider } from '../src/fake';

// The stand-in the worker's tests use: it keeps to what Razorpay documents.

const at = new Date('2026-12-21T06:00:00Z');
const renewal = new Date('2027-01-20T18:30:00Z');

async function starter(from: Date | null, upfrontMinor: number | null) {
  const provider = fakeProvider();
  const price = await provider.createPrice({
    currency: 'INR',
    amountMinor: 1_179_882,
    interval: 'month',
    name: 'Agency Starter, a month',
  });
  if (!price.ok) throw new Error(price.error);
  const page = await provider.openMandate({
    reference: 'c1',
    priceId: price.value.id,
    interval: 'month',
    from,
    upfront: upfrontMinor === null ? null : { name: 'Upgrade', currency: 'INR', amountMinor: upfrontMinor },
    expiresAt: renewal,
  });
  if (!page.ok) throw new Error(page.error);
  const { id } = page.value;
  const read = async () => {
    const answer = await provider.readMandate(id);
    if (!answer.ok) throw new Error(answer.error);
    return answer.value;
  };
  return { provider, id, read };
}

describe('the provider that tests use', () => {
  it('charges the price at once without a later start, and each renewal after it', async () => {
    const { provider, id, read } = await starter(null, null);
    expect(await read()).toMatchObject({ state: 'open', charges: [] });
    provider.pay(id, at);
    expect(await read()).toMatchObject({
      state: 'active',
      charges: [{ amountMinor: 1_179_882 }],
      nextChargeAt: renewal,
      method: 'Card',
    });
    provider.renew(id, renewal);
    expect((await read()).charges).toHaveLength(2);
  });

  it('charges only the upfront amount when the price starts later, or nothing but the approval', async () => {
    const upgrade = await starter(renewal, 590_000);
    upgrade.provider.pay(upgrade.id, at);
    expect(await upgrade.read()).toMatchObject({
      state: 'approved',
      charges: [{ amountMinor: 590_000 }],
      nextChargeAt: renewal,
    });
    const method = await starter(renewal, null);
    expect(method.provider.pay(method.id, at)).toBeNull();
    expect(await method.read()).toMatchObject({ state: 'approved', charges: [] });
  });

  it('makes a link once for a reference, and refunds once for one', async () => {
    const provider = fakeProvider(() => at);
    const request = {
      reference: 'c2',
      description: 'Agency Growth',
      currency: 'INR' as const,
      amountMinor: 2_949_882,
      expiresAt: renewal,
      returnUrl: null,
    };
    const [first, second] = [await provider.openLink(request), await provider.openLink(request)];
    expect(second).toEqual(first);
    if (!first.ok) throw new Error(first.error);
    const paymentId = provider.pay(first.value.id, at, 'Net banking')!;
    expect(await provider.closeLink(first.value.id)).toMatchObject({ ok: true, value: { state: 'paid' } });
    const refund = { reference: 'refund-0001', paymentId, amountMinor: 2_949_882 };
    expect(await provider.refund(refund)).toEqual(await provider.refund(refund));
    expect(await provider.readPayment(paymentId)).toMatchObject({
      ok: true,
      value: { state: 'refunded', refundedMinor: 2_949_882, method: 'Net banking' },
    });
    expect(await provider.refund({ ...refund, reference: 'refund-0002' })).toMatchObject({ kind: 'refused' });
    const made = { ok: true, value: [{ reference: 'refund-0001', state: 'pending', createdAt: at }] };
    expect(await provider.listRefunds(paymentId)).toMatchObject(made);
    expect(await provider.listRefunds({ from: at, to: at })).toMatchObject(made);
    expect(await provider.listRefunds({ from: renewal, to: renewal })).toEqual({ ok: true, value: [] });
  });
});
