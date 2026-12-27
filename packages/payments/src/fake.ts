import {
  dayOf,
  isMinor,
  periodFrom,
  razorpayFee,
  startOfDay,
  type Currency,
  type Interval,
} from '@cq/billing';
import type {
  Answer,
  Charge,
  LinkState,
  Mandate,
  MandateRequest,
  MandateState,
  Payment,
  PaymentFailure,
  PaymentLink,
  PaymentProvider,
  RecurringPrice,
  Refund,
} from './provider';

/**
 * A payment provider in memory, for tests: it does what Razorpay's documentation says Razorpay does, and
 * the test is the customer and the bank. It never leaves the process. `now` dates what it does by itself.
 */
export interface FakeProvider extends PaymentProvider {
  /** The customer uses a page: they approve a mandate, with its first payment if it has one, or pay a link. */
  pay(id: string, at: Date, method?: string): string | null;
  /** The bank lets a renewal through. */
  renew(id: string, at: Date): string;
  /** It does not; `halted` once the provider has given up trying. */
  fail(id: string, state?: 'failing' | 'halted'): void;
  /** Nobody used the page in time. */
  expire(id: string): void;
  /** A refund goes through at the bank, or does not. */
  settle(refundId: string, state?: 'done' | 'failed'): void;
  /** Somebody gives money back on the provider's own site. */
  refundThere(paymentId: string, amountMinor: number): string;
  /** Every call is answered with this until it is null again. */
  failure: PaymentFailure | null;
  /** The calls so far, by name, to see what was asked for and how often. */
  readonly calls: { readonly name: keyof PaymentProvider; readonly about: unknown }[];
  /** What was made, by id. */
  readonly prices: ReadonlyMap<string, RecurringPrice>;
  readonly mandates: ReadonlyMap<string, MandateRequest>;
}

interface FakeMandate {
  readonly request: MandateRequest;
  readonly price: RecurringPrice;
  state: MandateState;
  readonly charges: Charge[];
  nextChargeAt: Date | null;
  method: string | null;
}

interface FakeLink {
  readonly reference: string;
  readonly currency: Currency;
  readonly amountMinor: number;
  state: LinkState;
  readonly charges: Charge[];
}

const refused = (error: string): PaymentFailure => ({ ok: false, kind: 'refused', error });
const GONE: PaymentFailure = { ok: false, kind: 'gone', error: 'The id provided does not exist' };

const after = (from: Date, interval: Interval): Date => periodFrom(dayOf(from), interval).end;

export function fakeProvider(now: () => Date = () => new Date()): FakeProvider {
  const prices = new Map<string, RecurringPrice>();
  const mandates = new Map<string, FakeMandate>();
  const links = new Map<string, FakeLink>();
  const payments = new Map<string, Payment>();
  const refunds = new Map<string, Refund>();
  const calls: { name: keyof PaymentProvider; about: unknown }[] = [];
  let made = 0;
  const next = (kind: string) => `${kind}_Fake${String((made += 1)).padStart(10, '0')}`;

  const asked = async <T>(
    name: keyof PaymentProvider,
    about: unknown,
    answer: () => Answer<T>,
  ): Promise<Answer<T>> => {
    calls.push({ name, about });
    await Promise.resolve();
    return provider.failure ?? answer();
  };
  const found = <T>(value: T | undefined): Answer<T> => (value === undefined ? GONE : { ok: true, value });

  function take(currency: Currency, amountMinor: number, at: Date, method: string): Charge {
    const id = next('pay');
    const international = currency !== 'INR';
    // Fees are told in rupees; 85 to the dollar will do for a test.
    const fee = razorpayFee(international ? amountMinor * 85 : amountMinor, { international });
    payments.set(id, {
      id,
      state: 'captured',
      currency,
      amountMinor,
      refundedMinor: 0,
      method,
      international,
      fee: { currency: 'INR', minor: fee.feeMinor + fee.gstMinor, taxMinor: fee.gstMinor },
      createdAt: at,
    });
    return { paymentId: id, currency, amountMinor, paidAt: at };
  }

  function giveBack(paymentId: string, amountMinor: number, reference: string | null): Answer<Refund> {
    const payment = payments.get(paymentId);
    if (!payment) return GONE;
    if (amountMinor > payment.amountMinor - payment.refundedMinor)
      return refused('The total refund amount is greater than the refund payment amount');
    const refund: Refund = {
      id: next('rfnd'),
      reference,
      paymentId,
      state: 'pending',
      amountMinor,
      createdAt: now(),
    };
    refunds.set(refund.id, refund);
    const refundedMinor = payment.refundedMinor + amountMinor;
    const state = refundedMinor === payment.amountMinor ? 'refunded' : 'captured';
    payments.set(paymentId, { ...payment, refundedMinor, state });
    return { ok: true, value: refund };
  }

  const mandateOf = (id: string): Mandate | undefined => {
    const mandate = mandates.get(id);
    return (
      mandate && {
        id,
        state: mandate.state,
        charges: [...mandate.charges],
        nextChargeAt: mandate.nextChargeAt,
        method: mandate.method,
      }
    );
  };
  const linkOf = (id: string): PaymentLink | undefined => {
    const link = links.get(id);
    return link && { id, state: link.state, charges: [...link.charges] };
  };
  const live = (id: string): FakeMandate => {
    const mandate = mandates.get(id);
    if (!mandate) throw new Error(`no mandate ${id}`);
    return mandate;
  };

  const provider: FakeProvider = {
    failure: null,
    calls,
    prices,
    get mandates() {
      return new Map([...mandates].map(([id, { request }]) => [id, request]));
    },

    createPrice: (price) =>
      asked('createPrice', price, () => {
        if (!isMinor(price.amountMinor) || price.amountMinor < 100) return refused('the amount is too small');
        const id = next('plan');
        prices.set(id, price);
        return { ok: true, value: { id } };
      }),

    openMandate: (request) =>
      asked('openMandate', request, () => {
        const price = prices.get(request.priceId);
        if (!price) return GONE;
        if (request.from === null && request.upfront) return refused('an upfront amount needs a later start');
        const id = next('sub');
        mandates.set(id, {
          request,
          price,
          state: 'open',
          charges: [],
          nextChargeAt: null,
          method: null,
        });
        return { ok: true, value: { id, url: `https://rzp.example/i/${id}` } };
      }),

    readMandate: (id) => asked('readMandate', id, () => found(mandateOf(id))),

    endMandate: (id) =>
      asked('endMandate', id, () => {
        const mandate = mandates.get(id);
        if (mandate && mandate.state !== 'expired') {
          mandate.state = 'ended';
          mandate.nextChargeAt = null;
        }
        return found(mandateOf(id));
      }),

    openLink: (request) =>
      asked('openLink', request, () => {
        const again = [...links].find(([, link]) => link.reference === request.reference);
        if (again)
          return again[1].state === 'open'
            ? { ok: true, value: { id: again[0], url: `https://rzp.example/l/${again[0]}` } }
            : refused('payment link with given reference_id already exists');
        const id = next('plink');
        const { reference, currency, amountMinor } = request;
        links.set(id, { reference, currency, amountMinor, state: 'open', charges: [] });
        return { ok: true, value: { id, url: `https://rzp.example/l/${id}` } };
      }),

    readLink: (id) => asked('readLink', id, () => found(linkOf(id))),

    closeLink: (id) =>
      asked('closeLink', id, () => {
        const link = links.get(id);
        if (link?.state === 'open') link.state = 'cancelled';
        return found(linkOf(id));
      }),

    readPayment: (id) => asked('readPayment', id, () => found(payments.get(id))),

    listPayments: (from, to) =>
      asked('listPayments', { from, to }, () => ({
        ok: true,
        value: [...payments.values()].filter(({ createdAt }) => createdAt >= from && createdAt <= to),
      })),

    refund: (request) =>
      asked('refund', request, () => {
        const { reference, paymentId, amountMinor } = request;
        const again = [...refunds.values()].find((refund) => refund.reference === reference);
        return again ? { ok: true, value: again } : giveBack(paymentId, amountMinor, reference);
      }),

    listRefunds: (of) =>
      asked('listRefunds', of, () => ({
        ok: true,
        value: [...refunds.values()].filter(({ paymentId, createdAt }) =>
          typeof of === 'string' ? paymentId === of : createdAt >= of.from && createdAt <= of.to,
        ),
      })),

    pay(id, at, method = 'Visa card ending 4366') {
      const link = links.get(id);
      if (link) {
        if (link.state !== 'open') throw new Error(`the link ${id} is ${link.state}`);
        const charge = take(link.currency, link.amountMinor, at, method);
        link.charges.push(charge);
        link.state = 'paid';
        return charge.paymentId;
      }
      const mandate = live(id);
      if (mandate.state !== 'open') throw new Error(`the mandate ${id} is ${mandate.state}`);
      const { from, upfront } = mandate.request;
      const { price } = mandate;
      const first = from === null ? price : upfront;
      mandate.state = from === null ? 'active' : 'approved';
      mandate.nextChargeAt = from ?? after(at, price.interval);
      mandate.method = method.includes('card') ? 'Card' : method;
      if (!first) return null;
      const charge = take(first.currency, first.amountMinor, at, method);
      mandate.charges.push(charge);
      return charge.paymentId;
    },

    renew(id, at) {
      const mandate = live(id);
      if (mandate.state === 'ended' || mandate.state === 'open' || mandate.state === 'expired')
        throw new Error(`the mandate ${id} is ${mandate.state}`);
      const { currency, amountMinor, interval } = mandate.price;
      const charge = take(currency, amountMinor, at, 'Visa card ending 4366');
      mandate.charges.push(charge);
      mandate.state = 'active';
      mandate.nextChargeAt = after(mandate.nextChargeAt ?? startOfDay(dayOf(at)), interval);
      return charge.paymentId;
    },

    fail(id, state = 'failing') {
      live(id).state = state;
    },

    expire(id) {
      const link = links.get(id);
      if (link) link.state = 'expired';
      else live(id).state = 'expired';
    },

    settle(refundId, state = 'done') {
      const refund = refunds.get(refundId);
      if (!refund) throw new Error(`no refund ${refundId}`);
      refunds.set(refundId, { ...refund, state });
    },

    refundThere(paymentId, amountMinor) {
      const given = giveBack(paymentId, amountMinor, null);
      if (!given.ok) throw new Error(given.error);
      return given.value.id;
    },
  };
  return provider;
}
