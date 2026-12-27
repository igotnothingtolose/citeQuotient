import { CURRENCIES, isMinor, type Currency, type Interval } from '@cq/billing';
import type {
  Answer,
  Between,
  Charge,
  LinkState,
  Mandate,
  MandateState,
  Payment,
  PaymentFailure,
  PaymentLink,
  PaymentPage,
  PaymentProvider,
  PaymentState,
  Refund,
  RefundState,
} from './provider';

/**
 * Razorpay (F8-09, F8-10; FD-09): Subscriptions for the mandates, Payment Links for what is above the limit
 * of an automatic debit, and refunds. Rupees and foreign money are the same requests to the same account.
 * Each call is one request that never throws. Nothing here logs.
 */

export interface RazorpayKeys {
  readonly keyId: string;
  readonly keySecret: string;
}

const API = 'https://api.razorpay.com/v1';
const TIMEOUT_MS = 10_000;
/** The most Razorpay lists on one page, and the most pages we read. */
const PAGE = 100;
const MAX_PAGES = 50;

/** A mandate runs for ten years, then the customer approves a new one. */
const CHARGES: Readonly<Record<Interval, number>> = { month: 120, year: 10 };
const PERIODS: Readonly<Record<Interval, string>> = { month: 'monthly', year: 'yearly' };

type Fields = Readonly<Record<string, unknown>>;
const fields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null ? (value as Fields) : {};
const listOf = (value: unknown): Fields[] => (Array.isArray(value) ? value.map(fields) : []);
const textOf = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const minorOf = (value: unknown): number | null =>
  typeof value === 'number' && isMinor(value) ? value : null;
const timeOf = (value: unknown): Date | null =>
  typeof value === 'number' && value > 0 && value < 1e11 ? new Date(value * 1000) : null;
const currencyOf = (value: unknown): Currency | null => CURRENCIES.find((each) => each === value) ?? null;
/** Razorpay takes whole seconds. */
const seconds = (at: Date): number => Math.floor(at.getTime() / 1000);

const failure = (kind: PaymentFailure['kind'], error: string): PaymentFailure => ({
  ok: false,
  kind,
  error: error.replace(/\s+/g, ' ').trim().slice(0, 300),
});
const UNREADABLE = failure('later', 'Razorpay’s answer could not be read');

const MANDATES: Readonly<Record<string, MandateState>> = {
  created: 'open',
  authenticated: 'approved',
  active: 'active',
  pending: 'failing',
  halted: 'halted',
  // We never pause one; somebody who did so in Razorpay's dashboard stopped its charges.
  paused: 'halted',
  cancelled: 'ended',
  completed: 'ended',
  expired: 'expired',
};

const LINKS: Readonly<Record<string, LinkState>> = {
  created: 'open',
  // We never take part of an amount, so this is one still to be paid.
  partially_paid: 'open',
  paid: 'paid',
  cancelled: 'cancelled',
  expired: 'expired',
};

const PAYMENTS: Readonly<Record<string, PaymentState>> = {
  created: 'authorized',
  authorized: 'authorized',
  captured: 'captured',
  refunded: 'refunded',
  failed: 'failed',
};

const REFUNDS: Readonly<Record<string, RefundState>> = {
  pending: 'pending',
  processed: 'done',
  failed: 'failed',
};

const METHODS: Readonly<Record<string, string>> = {
  upi: 'UPI',
  netbanking: 'Net banking',
  emandate: 'Net banking mandate',
  nach: 'Bank mandate',
  wallet: 'Wallet',
  emi: 'Card, by instalments',
  paylater: 'Pay later',
  bank_transfer: 'Bank transfer',
};

/** "Visa card ending 4366", "UPI". A UPI id is somebody's name often enough, so it is left out. */
function methodOf(payment: Fields): string {
  const method = textOf(payment.method) ?? '';
  if (method !== 'card') return METHODS[method] ?? 'Razorpay';
  const card = fields(payment.card);
  const [last4, network] = [textOf(card.last4), textOf(card.network)];
  const name = network && network !== 'Unknown' ? `${network} card` : 'Card';
  return last4 && /^\d{4}$/.test(last4) ? `${name} ending ${last4}` : name;
}

function readPaymentOf(entity: Fields): Payment | null {
  const [id, state] = [textOf(entity.id), PAYMENTS[textOf(entity.status) ?? '']];
  const [currency, amountMinor] = [currencyOf(entity.currency), minorOf(entity.amount)];
  const createdAt = timeOf(entity.created_at);
  if (!id || !state || !currency || amountMinor === null || !createdAt) return null;
  const [fee, tax] = [minorOf(entity.fee), minorOf(entity.tax)];
  return {
    id,
    state,
    currency,
    amountMinor,
    refundedMinor: minorOf(entity.amount_refunded) ?? 0,
    method: methodOf(entity),
    international: entity.international === true,
    // Razorpay settles in rupees, and tells its fee in them, whatever the customer paid in.
    fee: fee === null ? null : { currency: 'INR', minor: fee, taxMinor: tax ?? 0 },
    createdAt,
  };
}

/** What was paid on a mandate: Razorpay makes an invoice of its own for every charge. */
function chargesOf(invoices: readonly Fields[]): Charge[] | null {
  const charges: Charge[] = [];
  for (const invoice of invoices) {
    if (invoice.status !== 'paid') continue;
    const [paymentId, currency] = [textOf(invoice.payment_id), currencyOf(invoice.currency)];
    const [amountMinor, paidAt] = [minorOf(invoice.amount_paid), timeOf(invoice.paid_at)];
    if (!paymentId || !currency || amountMinor === null || !paidAt) return null;
    charges.push({ paymentId, currency, amountMinor, paidAt });
  }
  return charges.sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());
}

function readLinkOf(entity: Fields): PaymentLink | null {
  const [id, state] = [textOf(entity.id), LINKS[textOf(entity.status) ?? '']];
  const currency = currencyOf(entity.currency);
  if (!id || !state || !currency) return null;
  const charges = listOf(entity.payments).flatMap((payment): Charge[] => {
    const [paymentId, amountMinor] = [textOf(payment.payment_id), minorOf(payment.amount)];
    const paidAt = timeOf(payment.created_at);
    return payment.status === 'captured' && paymentId && amountMinor !== null && paidAt
      ? [{ paymentId, currency, amountMinor, paidAt }]
      : [];
  });
  return { id, state, charges };
}

function readRefundOf(entity: Fields): Refund | null {
  const [id, paymentId] = [textOf(entity.id), textOf(entity.payment_id)];
  const [state, amountMinor] = [REFUNDS[textOf(entity.status) ?? ''], minorOf(entity.amount)];
  const createdAt = timeOf(entity.created_at);
  if (!id || !paymentId || !state || amountMinor === null || !createdAt) return null;
  return { id, reference: textOf(entity.receipt), paymentId, state, amountMinor, createdAt };
}

function readPage(entity: Fields): Answer<PaymentPage> {
  const [id, url] = [textOf(entity.id), textOf(entity.short_url)];
  // A page we send people to is on https and nothing else.
  return id && url && /^https:\/\//.test(url) ? { ok: true, value: { id, url } } : UNREADABLE;
}

const readable = <T>(value: T | null): Answer<T> => (value === null ? UNREADABLE : { ok: true, value });

/** What Razorpay says went wrong: its code, the field it is about and its sentence. */
function errorOf(status: number, data: Fields): PaymentFailure {
  const error = fields(data.error);
  const said =
    textOf(error.description) ?? textOf(data.message) ?? textOf(data.error) ?? 'no reason was given';
  const field = textOf(error.field);
  const words = `${status} ${textOf(error.code) ?? ''}${field ? ` (${field})` : ''}: ${said}`;
  if (status === 401) return failure('login', words);
  if (status === 429 || status >= 500 || status === 409) return failure('later', words);
  if (status === 404 || /does not exist/i.test(said)) return failure('gone', words);
  return failure('refused', words);
}

export function razorpay(
  keys: RazorpayKeys,
  options: { readonly fetch?: typeof fetch } = {},
): PaymentProvider {
  const authorization = `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64')}`;

  async function call(
    method: 'GET' | 'POST',
    path: string,
    sent: {
      readonly query?: Readonly<Record<string, string>>;
      readonly body?: Fields;
      readonly headers?: Readonly<Record<string, string>>;
    } = {},
  ): Promise<Answer<Fields>> {
    const query = sent.query ? `?${new URLSearchParams(sent.query).toString()}` : '';
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(`${API}${path}${query}`, {
        method,
        headers: {
          Authorization: authorization,
          ...(sent.body ? { 'Content-Type': 'application/json' } : {}),
          ...sent.headers,
        },
        ...(sent.body ? { body: JSON.stringify(sent.body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return failure('later', 'Razorpay was not reached');
    }
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) return errorOf(response.status, fields(data));
    return typeof data === 'object' && data !== null ? { ok: true, value: fields(data) } : UNREADABLE;
  }

  /** An id goes into a path only as Razorpay writes them. */
  const at = (kind: string, id: string) => `/${kind}/${encodeURIComponent(id)}`;

  async function readMandate(id: string): Promise<Answer<Mandate>> {
    const [subscription, invoices] = await Promise.all([
      call('GET', at('subscriptions', id)),
      call('GET', '/invoices', { query: { subscription_id: id, count: String(PAGE) } }),
    ]);
    if (!subscription.ok) return subscription;
    if (!invoices.ok) return invoices;
    const state = MANDATES[textOf(subscription.value.status) ?? ''];
    const charges = chargesOf(listOf(invoices.value.items));
    if (!state || !charges) return UNREADABLE;
    const method = textOf(subscription.value.payment_method);
    return {
      ok: true,
      value: {
        id,
        state,
        charges,
        nextChargeAt: timeOf(subscription.value.charge_at),
        method: method && (method === 'card' ? 'Card' : (METHODS[method] ?? null)),
      },
    };
  }

  const readLink = async (id: string): Promise<Answer<PaymentLink>> => {
    const answer = await call('GET', at('payment_links', id));
    return answer.ok ? readable(readLinkOf(answer.value)) : answer;
  };

  /** A whole list, page by page. `read` gives null for what it cannot read, and undefined to leave it out. */
  async function every<T>(
    path: string,
    between: Between | null,
    read: (item: Fields) => T | null | undefined,
  ): Promise<Answer<readonly T[]>> {
    const list: T[] = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await call('GET', path, {
        query: {
          ...(between ? { from: String(seconds(between.from)), to: String(seconds(between.to)) } : {}),
          count: String(PAGE),
          skip: String(page * PAGE),
        },
      });
      if (!answer.ok) return answer;
      const items = listOf(answer.value.items);
      for (const item of items) {
        const each = read(item);
        if (each === null) return UNREADABLE;
        if (each !== undefined) list.push(each);
      }
      if (items.length < PAGE) return { ok: true, value: list };
    }
    return failure('refused', `more than ${PAGE * MAX_PAGES} at once`);
  }

  return {
    async createPrice({ currency, amountMinor, interval, name }) {
      const answer = await call('POST', '/plans', {
        body: { period: PERIODS[interval], interval: 1, item: { name, amount: amountMinor, currency } },
      });
      if (!answer.ok) return answer;
      const id = textOf(answer.value.id);
      return readable(id === null ? null : { id });
    },

    async openMandate({ reference, priceId, interval, from, upfront, expiresAt }) {
      const answer = await call('POST', '/subscriptions', {
        body: {
          plan_id: priceId,
          total_count: CHARGES[interval],
          quantity: 1,
          // Our own emails say what is charged and when.
          customer_notify: false,
          expire_by: seconds(expiresAt),
          ...(from ? { start_at: seconds(from) } : {}),
          ...(upfront
            ? {
                addons: [
                  { item: { name: upfront.name, amount: upfront.amountMinor, currency: upfront.currency } },
                ],
              }
            : {}),
          notes: { checkout: reference },
        },
      });
      return answer.ok ? readPage(answer.value) : answer;
    },

    readMandate,

    async endMandate(id) {
      const answer = await call('POST', `${at('subscriptions', id)}/cancel`, {
        body: { cancel_at_cycle_end: false },
      });
      if (!answer.ok && answer.kind !== 'refused') return answer;
      const now = await readMandate(id);
      // Refused is as good when it had ended by itself.
      return answer.ok || !now.ok || now.value.state === 'ended' || now.value.state === 'expired'
        ? now
        : answer;
    },

    async openLink({ reference, description, currency, amountMinor, expiresAt, returnUrl }) {
      const answer = await call('POST', '/payment_links', {
        body: {
          amount: amountMinor,
          currency,
          accept_partial: false,
          description,
          reference_id: reference,
          expire_by: seconds(expiresAt),
          reminder_enable: false,
          notify: { sms: false, email: false },
          notes: { checkout: reference },
          ...(returnUrl ? { callback_url: returnUrl, callback_method: 'get' } : {}),
        },
      });
      if (answer.ok) return readPage(answer.value);
      if (answer.kind !== 'refused') return answer;
      // Our reference is unique there: a link whose answer never reached us is still the one to use.
      const made = await call('GET', '/payment_links', { query: { reference_id: reference } });
      const link = made.ok
        ? listOf(made.value.payment_links).find(
            (each) => each.reference_id === reference && each.status === 'created',
          )
        : undefined;
      return link ? readPage(link) : answer;
    },

    readLink,

    async closeLink(id) {
      const answer = await call('POST', `${at('payment_links', id)}/cancel`);
      if (answer.ok) return readable(readLinkOf(answer.value));
      if (answer.kind !== 'refused') return answer;
      const now = await readLink(id);
      return now.ok && now.value.state === 'open' ? answer : now;
    },

    async readPayment(id) {
      const answer = await call('GET', at('payments', id), { query: { 'expand[]': 'card' } });
      return answer.ok ? readable(readPaymentOf(answer.value)) : answer;
    },

    listPayments: (from, to) =>
      // Money in a currency we do not sell in is some other business of the account's.
      every('/payments', { from, to }, (item) =>
        currencyOf(item.currency) === null ? undefined : readPaymentOf(item),
      ),

    async refund({ reference, paymentId, amountMinor }) {
      const answer = await call('POST', `${at('payments', paymentId)}/refund`, {
        body: { amount: amountMinor, speed: 'normal', receipt: reference, notes: { refund: reference } },
        headers: { 'X-Refund-Idempotency': reference },
      });
      return answer.ok ? readable(readRefundOf(answer.value)) : answer;
    },

    listRefunds: (of) =>
      typeof of === 'string'
        ? every(`${at('payments', of)}/refunds`, null, readRefundOf)
        : every('/refunds', of, readRefundOf),
  };
}
