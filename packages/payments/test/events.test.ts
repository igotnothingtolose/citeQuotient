import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isFromRazorpay, readPaymentEvent } from '../src/index';
import { link, payment, refund, subscription } from './answers';

const SECRET = 'a-webhook-secret-for-tests';
const signed = (body: string) => createHmac('sha256', SECRET).update(body).digest('hex');
const now = new Date('2026-12-25T06:00:00Z');

const message = (event: string, payload: Record<string, unknown>, extra: object = {}) =>
  JSON.stringify({
    entity: 'event',
    account_id: 'acc_TestKKKKKKKKKK',
    event,
    contains: Object.keys(payload),
    payload: Object.fromEntries(Object.entries(payload).map(([name, entity]) => [name, { entity }])),
    created_at: 1_796_063_600,
    ...extra,
  });

describe('Razorpay’s signature', () => {
  it('is the HMAC of the body as it came, with our secret', () => {
    const body = message('subscription.charged', { subscription: subscription('active') });
    expect(isFromRazorpay(SECRET, signed(body), body)).toBe(true);
    expect(isFromRazorpay(SECRET, signed(body), `${body} `)).toBe(false);
    expect(isFromRazorpay('another-secret', signed(body), body)).toBe(false);
    expect(isFromRazorpay(SECRET, undefined, body)).toBe(false);
    expect(isFromRazorpay(SECRET, signed(body).slice(0, 40), body)).toBe(false);
    expect(isFromRazorpay(SECRET, 'z'.repeat(64), body)).toBe(false);
  });
});

describe('what a message is about', () => {
  it('keeps the ids and nothing of the customer or the money', () => {
    const body = message('subscription.charged', {
      subscription: subscription('active'),
      payment: payment(),
    });
    const read = readPaymentEvent('evt_1', body, now);
    expect(read).toEqual({
      id: 'evt_1',
      type: 'subscription.charged',
      at: '2026-11-30T18:33:20.000Z',
      mandateId: 'sub_TestAAAAAAAAAA',
      linkId: null,
      paymentId: 'pay_TestGGGGGGGGGG',
      refundId: null,
    });
  });

  it('reads links and refunds too', () => {
    expect(
      readPaymentEvent('evt_2', message('payment_link.paid', { payment_link: link('paid') }), now),
    ).toMatchObject({ linkId: 'plink_TestEEEEEEEEEE' });
    expect(
      readPaymentEvent('evt_3', message('refund.processed', { refund: refund('processed') }), now),
    ).toMatchObject({ refundId: 'rfnd_TestJJJJJJJJJJ', type: 'refund.processed' });
  });

  it('ignores what we do not follow and what names nothing', () => {
    expect(
      readPaymentEvent('evt_4', message('settlement.processed', { settlement: { id: 'setl_1' } }), now),
    ).toBe('ignored');
    expect(
      readPaymentEvent('evt_5', message('payment.captured', { payment: { id: "x' or 1=1" } }), now),
    ).toBe('ignored');
  });

  it('refuses what it cannot read', () => {
    const body = message('payment.captured', { payment: payment() });
    expect(readPaymentEvent(undefined, body, now)).toBeNull();
    expect(readPaymentEvent('evt:6', body, now)).toBeNull();
    expect(readPaymentEvent('evt_6', 'not json', now)).toBeNull();
    expect(readPaymentEvent('evt_6', '[]', now)).toBeNull();
    expect(readPaymentEvent('evt_6', message('Payment Captured!', { payment: payment() }), now)).toBeNull();
    // Without a time of its own it happened when it came.
    expect(
      readPaymentEvent(
        'evt_6',
        message('payment.captured', { payment: payment() }, { created_at: 'soon' }),
        now,
      ),
    ).toMatchObject({ at: '2026-12-25T06:00:00.000Z' });
  });
});
