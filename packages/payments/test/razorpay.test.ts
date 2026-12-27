import { describe, expect, it } from 'vitest';
import { razorpay, type MandateRequest } from '../src/index';
import { invoice, link, payment, refund, refusal, subscription } from './answers';

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

/** Razorpay, answering by method and path; whatever has no answer fails the test. */
function answering(answers: Readonly<Record<string, unknown>>) {
  const sent: Sent[] = [];
  const provider = razorpay(
    { keyId: 'rzp_test_AAAAAAAAAAAAAA', keySecret: 'not-a-real-secret' },
    {
      fetch: (input, init) => {
        const url = new URL(input);
        expect(url.origin).toBe('https://api.razorpay.com');
        const method = init?.method ?? 'GET';
        const path = url.pathname.replace('/v1', '');
        sent.push({
          method,
          path,
          query: Object.fromEntries(url.searchParams),
          headers: init?.headers as Record<string, string>,
          body: init?.body ? JSON.parse(init.body as string) : undefined,
        });
        const answer = answers[`${method} ${path}`];
        if (answer === undefined) throw new Error(`no answer for ${method} ${path}`);
        if (answer instanceof Response) return Promise.resolve(answer.clone());
        return Promise.resolve(Response.json(answer));
      },
    },
  );
  return { provider, sent };
}

const status = (code: number, body: unknown) => Response.json(body, { status: code });
const SUB = 'sub_TestAAAAAAAAAA';
const LINK = 'plink_TestEEEEEEEEEE';
const PAY = 'pay_TestGGGGGGGGGG';

describe('mandates, by Razorpay Subscriptions (F8-09)', () => {
  const request: MandateRequest = {
    reference: '6f1c2a3b-0000-4000-8000-000000000001',
    priceId: 'plan_TestBBBBBBBBBB',
    interval: 'month',
    from: null,
    upfront: null,
    expiresAt: new Date('2026-12-25T08:00:00Z'),
  };

  it('makes a recurring price of whole minor units, tax included', async () => {
    const { provider, sent } = answering({ 'POST /plans': { id: 'plan_TestBBBBBBBBBB', entity: 'plan' } });
    expect(
      await provider.createPrice({
        currency: 'INR',
        amountMinor: 1_179_882,
        interval: 'month',
        name: 'Agency Starter, a month',
      }),
    ).toEqual({ ok: true, value: { id: 'plan_TestBBBBBBBBBB' } });
    expect(sent[0]).toMatchObject({
      headers: {
        Authorization: `Basic ${Buffer.from('rzp_test_AAAAAAAAAAAAAA:not-a-real-secret').toString('base64')}`,
      },
      body: {
        period: 'monthly',
        interval: 1,
        item: { name: 'Agency Starter, a month', amount: 1_179_882, currency: 'INR' },
      },
    });
  });

  it('opens a page whose first charge is the plan’s own, with no word from Razorpay to the customer', async () => {
    const { provider, sent } = answering({ 'POST /subscriptions': subscription('created') });
    expect(await provider.openMandate(request)).toEqual({
      ok: true,
      value: { id: SUB, url: 'https://rzp.io/i/TestDDDD' },
    });
    expect(sent[0]!.body).toEqual({
      plan_id: 'plan_TestBBBBBBBBBB',
      total_count: 120,
      quantity: 1,
      customer_notify: false,
      expire_by: 1_798_185_600,
      notes: { checkout: '6f1c2a3b-0000-4000-8000-000000000001' },
    });
  });

  it('charges an amount now and the plan from a later day', async () => {
    const { provider, sent } = answering({ 'POST /subscriptions': subscription('created') });
    await provider.openMandate({
      ...request,
      interval: 'year',
      from: new Date('2027-01-20T18:30:00Z'),
      upfront: { name: 'Upgrade to Agency Growth', currency: 'USD', amountMinor: 12_000 },
    });
    expect(sent[0]!.body).toMatchObject({
      total_count: 10,
      start_at: 1_800_469_800,
      addons: [{ item: { name: 'Upgrade to Agency Growth', amount: 12_000, currency: 'USD' } }],
    });
  });

  it.each([
    ['created', 'open'],
    ['authenticated', 'approved'],
    ['active', 'active'],
    ['pending', 'failing'],
    ['halted', 'halted'],
    ['paused', 'halted'],
    ['cancelled', 'ended'],
    ['completed', 'ended'],
    ['expired', 'expired'],
  ])('reads a subscription that is %s as %s', async (said, state) => {
    const { provider } = answering({
      [`GET /subscriptions/${SUB}`]: subscription(said),
      'GET /invoices': { entity: 'collection', count: 0, items: [] },
    });
    expect(await provider.readMandate(SUB)).toMatchObject({ ok: true, value: { id: SUB, state } });
  });

  it('counts what was paid on it, oldest first, and leaves out what was not', async () => {
    const { provider, sent } = answering({
      [`GET /subscriptions/${SUB}`]: subscription('active'),
      'GET /invoices': {
        entity: 'collection',
        count: 3,
        items: [
          invoice(null),
          invoice('pay_TestSecondAAAA', { paid_at: 1_798_655_500 }),
          invoice('pay_TestFirstAAAAA'),
        ],
      },
    });
    const answer = await provider.readMandate(SUB);
    expect(answer).toEqual({
      ok: true,
      value: {
        id: SUB,
        state: 'active',
        nextChargeAt: new Date(1_798_655_400_000),
        method: null,
        charges: [
          {
            paymentId: 'pay_TestFirstAAAAA',
            currency: 'INR',
            amountMinor: 1_179_882,
            paidAt: new Date(1_796_063_500_000),
          },
          {
            paymentId: 'pay_TestSecondAAAA',
            currency: 'INR',
            amountMinor: 1_179_882,
            paidAt: new Date(1_798_655_500_000),
          },
        ],
      },
    });
    expect(sent.find(({ path }) => path === '/invoices')!.query).toEqual({
      subscription_id: SUB,
      count: '100',
    });
  });

  it.each([
    ['card', 'Card'],
    ['upi', 'UPI'],
    ['emandate', 'Net banking mandate'],
    ['something_new', null],
  ])('names the saved method %s as %s', async (payment_method, method) => {
    const { provider } = answering({
      [`GET /subscriptions/${SUB}`]: subscription('authenticated', { payment_method }),
      'GET /invoices': { items: [] },
    });
    expect(await provider.readMandate(SUB)).toMatchObject({ ok: true, value: { state: 'approved', method } });
  });

  it('ends one at once, also when it had ended by itself', async () => {
    const ended = {
      [`GET /subscriptions/${SUB}`]: subscription('cancelled'),
      'GET /invoices': { items: [] },
    };
    const first = answering({ [`POST /subscriptions/${SUB}/cancel`]: subscription('cancelled'), ...ended });
    expect(await first.provider.endMandate(SUB)).toMatchObject({ ok: true, value: { state: 'ended' } });
    expect(first.sent[0]!.body).toEqual({ cancel_at_cycle_end: false });

    const refused = status(400, refusal('Subscription is not cancellable in cancelled status.'));
    const again = answering({ [`POST /subscriptions/${SUB}/cancel`]: refused, ...ended });
    expect(await again.provider.endMandate(SUB)).toMatchObject({ ok: true, value: { state: 'ended' } });

    const stuck = answering({
      [`POST /subscriptions/${SUB}/cancel`]: refused,
      ...ended,
      [`GET /subscriptions/${SUB}`]: subscription('active'),
    });
    expect(await stuck.provider.endMandate(SUB)).toMatchObject({ ok: false, kind: 'refused' });
  });
});

describe('payment links, for what is above the limit of an automatic debit (F8-12)', () => {
  const request = {
    reference: '6f1c2a3b-0000-4000-8000-000000000002',
    description: 'Agency Growth, 21 Dec 2026 – 20 Jan 2027',
    currency: 'INR' as const,
    amountMinor: 2_949_882,
    expiresAt: new Date('2026-12-29T18:30:00Z'),
    returnUrl: 'https://app.citequotient.com/w/w1/billing',
  };

  it('opens one for the whole amount, which only our own emails tell of', async () => {
    const { provider, sent } = answering({ 'POST /payment_links': link('created') });
    expect(await provider.openLink(request)).toEqual({
      ok: true,
      value: { id: LINK, url: 'https://rzp.io/l/TestFFFF' },
    });
    expect(sent[0]!.body).toEqual({
      amount: 2_949_882,
      currency: 'INR',
      accept_partial: false,
      description: 'Agency Growth, 21 Dec 2026 – 20 Jan 2027',
      reference_id: '6f1c2a3b-0000-4000-8000-000000000002',
      expire_by: 1_798_569_000,
      reminder_enable: false,
      notify: { sms: false, email: false },
      notes: { checkout: '6f1c2a3b-0000-4000-8000-000000000002' },
      callback_url: 'https://app.citequotient.com/w/w1/billing',
      callback_method: 'get',
    });
  });

  it('finds the link it made when the answer to the first try was lost', async () => {
    const refused = status(400, refusal('payment link with given reference_id already exists'));
    const { provider, sent } = answering({
      'POST /payment_links': refused,
      'GET /payment_links': { payment_links: [link('created', { reference_id: request.reference })] },
    });
    expect(await provider.openLink(request)).toMatchObject({ ok: true, value: { id: LINK } });
    expect(sent[1]!.query).toEqual({ reference_id: request.reference });

    const paid = answering({
      'POST /payment_links': refused,
      'GET /payment_links': { payment_links: [link('paid', { reference_id: request.reference })] },
    });
    expect(await paid.provider.openLink(request)).toMatchObject({ ok: false, kind: 'refused' });
  });

  it('reads one, with its payment, and says when it was paid just as we closed it', async () => {
    const charge = {
      paymentId: 'pay_TestLinkAAAAAA',
      currency: 'INR',
      amountMinor: 2_949_882,
      paidAt: new Date(1_796_070_000_000),
    };
    const { provider } = answering({
      [`GET /payment_links/${LINK}`]: link('paid'),
      [`POST /payment_links/${LINK}/cancel`]: status(400, refusal('Payment Link cannot be cancelled')),
    });
    expect(await provider.readLink(LINK)).toEqual({
      ok: true,
      value: { id: LINK, state: 'paid', charges: [charge] },
    });
    expect(await provider.closeLink(LINK)).toMatchObject({ ok: true, value: { state: 'paid' } });
    const open = answering({ [`POST /payment_links/${LINK}/cancel`]: link('cancelled') });
    expect(await open.provider.closeLink(LINK)).toEqual({
      ok: true,
      value: { id: LINK, state: 'cancelled', charges: [] },
    });
  });
});

describe('payments and refunds', () => {
  const read = async (extra: object) => {
    const { provider } = answering({ [`GET /payments/${PAY}`]: payment(extra) });
    const answer = await provider.readPayment(PAY);
    if (!answer.ok) throw new Error(answer.error);
    return answer.value;
  };

  it('reads a payment with Razorpay’s fee, and no more of the card than an invoice shows', async () => {
    const seen = await read({});
    expect(seen).toEqual({
      id: PAY,
      state: 'captured',
      currency: 'INR',
      amountMinor: 1_179_882,
      refundedMinor: 0,
      method: 'Visa card ending 4366',
      international: false,
      fee: { currency: 'INR', minor: 41_628, taxMinor: 6_350 },
      createdAt: new Date(1_796_063_500_000),
    });
    expect(JSON.stringify(seen)).not.toMatch(/example\.com|9000000000|Shah/);
  });

  it('names the other ways to pay, and never a UPI id', async () => {
    expect((await read({ method: 'upi', card: undefined, vpa: 'priya@okhdfc' })).method).toBe('UPI');
    expect((await read({ method: 'emandate', card: undefined })).method).toBe('Net banking mandate');
    expect((await read({ method: 'card', card: { last4: '0092', network: 'Unknown' } })).method).toBe(
      'Card ending 0092',
    );
    expect((await read({ method: 'something_new', card: undefined })).method).toBe('Razorpay');
    expect((await read({ fee: null, tax: null, status: 'authorized' })).fee).toBeNull();
  });

  it('lists what the account took, page by page, without money we do not sell in', async () => {
    const many = Array.from({ length: 100 }, (_, n) =>
      payment({ id: `pay_TestPage${String(n).padStart(6, '0')}` }),
    );
    let page = 0;
    const provider = razorpay(
      { keyId: 'rzp_test_AAAAAAAAAAAAAA', keySecret: 'not-a-real-secret' },
      {
        fetch: (input) => {
          const { searchParams } = new URL(input);
          expect(searchParams.get('skip')).toBe(String(page * 100));
          page += 1;
          const items = page === 1 ? many : [payment({ currency: 'EUR' }), payment({ currency: 'USD' })];
          return Promise.resolve(Response.json({ entity: 'collection', count: items.length, items }));
        },
      },
    );
    const answer = await provider.listPayments(
      new Date('2026-12-24T00:00:00Z'),
      new Date('2026-12-25T00:00:00Z'),
    );
    expect(answer.ok && answer.value).toHaveLength(101);
    expect(page).toBe(2);
  });

  it('refunds once however often it is asked, and lists what was given back, by whomever', async () => {
    const byHand = refund('failed', { id: 'rfnd_TestKKKKKKKKKK', amount: 50_000, receipt: null });
    const { provider, sent } = answering({
      [`POST /payments/${PAY}/refund`]: refund('pending'),
      [`GET /payments/${PAY}/refunds`]: { entity: 'collection', items: [refund('processed'), byHand] },
    });
    const asked = { reference: 'refund-reference-1', paymentId: PAY, amountMinor: 1_179_882 };
    expect(await provider.refund(asked)).toEqual({
      ok: true,
      value: {
        id: 'rfnd_TestJJJJJJJJJJ',
        reference: 'refund-reference-1',
        paymentId: PAY,
        state: 'pending',
        amountMinor: 1_179_882,
        createdAt: new Date(1_796_160_000_000),
      },
    });
    expect(sent[0]).toMatchObject({
      headers: { 'X-Refund-Idempotency': 'refund-reference-1' },
      body: { amount: 1_179_882, speed: 'normal', receipt: 'refund-reference-1' },
    });
    expect(await provider.listRefunds(PAY)).toMatchObject({
      ok: true,
      value: [
        { state: 'done', reference: 'refund-reference-1' },
        { state: 'failed', reference: null, amountMinor: 50_000 },
      ],
    });
  });

  it('lists the refunds of the whole account between two moments', async () => {
    const { provider, sent } = answering({ 'GET /refunds': { items: [refund('processed')] } });
    const between = { from: new Date('2026-12-24T00:00:00Z'), to: new Date('2026-12-25T00:00:00Z') };
    expect(await provider.listRefunds(between)).toMatchObject({ ok: true, value: [{ paymentId: PAY }] });
    expect(sent[0]?.query).toEqual({ from: '1798070400', to: '1798156800', count: '100', skip: '0' });
  });

  it('would rather say nothing about refunds than leave one out', async () => {
    const { provider } = answering({
      [`GET /payments/${PAY}/refunds`]: { items: [refund('processed'), refund('something_new')] },
    });
    expect(await provider.listRefunds(PAY)).toMatchObject({ ok: false, kind: 'later' });
  });
});

describe('what goes wrong is an answer, never a throw', () => {
  const failed = async (answer: unknown) =>
    answering({ [`GET /payments/${PAY}`]: answer }).provider.readPayment(PAY);

  it.each([
    [401, refusal('The api key provided is invalid'), 'login'],
    [429, refusal('Too many requests'), 'later'],
    [500, refusal('We are facing some trouble', { code: 'SERVER_ERROR' }), 'later'],
    [409, refusal('Another request is in progress'), 'later'],
    [400, refusal('The id provided does not exist'), 'gone'],
    [404, { message: 'no Route matched with those values' }, 'gone'],
    [400, refusal('The amount must be atleast INR 1.00', { field: 'amount' }), 'refused'],
  ])('reads %i as it should', async (code, body, kind) => {
    expect(await failed(status(code, body))).toMatchObject({ ok: false, kind });
  });

  it('says what Razorpay said, with the field it is about', async () => {
    expect(await failed(status(400, refusal('The amount is wrong', { field: 'amount' })))).toEqual({
      ok: false,
      kind: 'refused',
      error: '400 BAD_REQUEST_ERROR (amount): The amount is wrong',
    });
  });

  it('is worth another try when Razorpay was not reached or its answer makes no sense', async () => {
    const down = razorpay(
      { keyId: 'rzp_test_AAAAAAAAAAAAAA', keySecret: 'not-a-real-secret' },
      {
        fetch: () => Promise.reject(new Error('rzp_test_AAAAAAAAAAAAAA:not-a-real-secret could not connect')),
      },
    );
    expect(await down.readPayment(PAY)).toEqual({
      ok: false,
      kind: 'later',
      error: 'Razorpay was not reached',
    });
    for (const nonsense of [
      new Response('<html>', { status: 200 }),
      payment({ status: 'odd' }),
      payment({ amount: 1.5 }),
      payment({ currency: 'EUR' }),
    ])
      expect(await failed(nonsense)).toMatchObject({ ok: false, kind: 'later' });
  });

  it('sends nobody to a page that is not on https', async () => {
    const { provider } = answering({
      'POST /payment_links': link('created', { short_url: 'javascript:alert(1)' }),
    });
    const answer = await provider.openLink({
      reference: 'c2',
      description: 'x',
      currency: 'INR',
      amountMinor: 100,
      expiresAt: new Date(),
      returnUrl: null,
    });
    expect(answer).toMatchObject({ ok: false, kind: 'later' });
  });
});
