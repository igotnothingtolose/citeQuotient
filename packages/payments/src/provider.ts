import type { Currency, Interval } from '@cq/billing';

/**
 * What we need of a payment provider. A customer pays on a page of the provider's and never types a card
 * number or a UPI id on one of ours. There are two kinds: a link, paid once, and a mandate, which charges a
 * saved method for every renewal and can take a first payment when it is approved.
 *
 * No call throws. What went wrong is in its answer, and trying again is the caller's to decide.
 */

export interface PaymentFailure {
  readonly ok: false;
  /**
   * - `later`: not reached, or busy: worth another try;
   * - `refused`: it will not do this, however often it is asked;
   * - `gone`: it does not know what was asked about;
   * - `login`: it does not accept our keys.
   */
  readonly kind: 'later' | 'refused' | 'gone' | 'login';
  /** The provider's own words, for the founders: they name no key and no customer. */
  readonly error: string;
}

export type Answer<T> = { readonly ok: true; readonly value: T } | PaymentFailure;

/** An amount that a mandate charges again and again. */
export interface RecurringPrice {
  readonly currency: Currency;
  /** Tax included, as the customer's bank shows it. */
  readonly amountMinor: number;
  readonly interval: Interval;
  /** What the customer reads: "Agency Starter, a month". */
  readonly name: string;
}

export interface MandateRequest {
  /** Our own id of the page, so a payment can be traced back to it. */
  readonly reference: string;
  /** The recurring price's id at the provider. */
  readonly priceId: string;
  readonly interval: Interval;
  /**
   * When the recurring price is first charged. Null: at once, so that charge is the payment. A later day:
   * only `upfront` is charged now, or nothing but the approval.
   */
  readonly from: Date | null;
  readonly upfront: {
    readonly name: string;
    readonly currency: Currency;
    readonly amountMinor: number;
  } | null;
  readonly expiresAt: Date;
}

export interface LinkRequest {
  readonly reference: string;
  readonly description: string;
  readonly currency: Currency;
  /** Tax included. */
  readonly amountMinor: number;
  readonly expiresAt: Date;
  /** Where the browser goes afterwards. What it brings back is not believed. */
  readonly returnUrl: string | null;
}

/** A page the customer pays on. */
export interface PaymentPage {
  readonly id: string;
  readonly url: string;
}

/** One payment taken through a mandate or a link. */
export interface Charge {
  readonly paymentId: string;
  readonly currency: Currency;
  readonly amountMinor: number;
  readonly paidAt: Date;
}

/**
 * - `open`: the customer has not approved it;
 * - `approved`: approved, with its first renewal still to come;
 * - `active`: its last charge went through;
 * - `failing`: its last charge did not, and the provider tries again;
 * - `halted`: the provider has given up trying;
 * - `ended`: cancelled, or it ran its course;
 * - `expired`: the page was never used in time.
 */
export const MANDATE_STATES = [
  'open',
  'approved',
  'active',
  'failing',
  'halted',
  'ended',
  'expired',
] as const;
export type MandateState = (typeof MANDATE_STATES)[number];

export interface Mandate {
  readonly id: string;
  readonly state: MandateState;
  /** Everything paid on it, the first payment included, oldest first. */
  readonly charges: readonly Charge[];
  readonly nextChargeAt: Date | null;
  /** What it charges, "Card" or "UPI"; null until it is approved, or when the provider does not say. */
  readonly method: string | null;
}

export type LinkState = 'open' | 'paid' | 'cancelled' | 'expired';

export interface PaymentLink {
  readonly id: string;
  readonly state: LinkState;
  readonly charges: readonly Charge[];
}

export interface ProviderFee {
  readonly currency: Currency;
  /** Tax included. */
  readonly minor: number;
  readonly taxMinor: number;
}

/** `authorized`: the bank holds the money and we have not got it yet. */
export type PaymentState = 'authorized' | 'captured' | 'refunded' | 'failed';

export interface Payment {
  readonly id: string;
  readonly state: PaymentState;
  readonly currency: Currency;
  readonly amountMinor: number;
  readonly refundedMinor: number;
  /** How it was paid, as an invoice says it: "Visa card ending 4366", "UPI". Never a whole number or id. */
  readonly method: string;
  readonly international: boolean;
  /** What the provider keeps, in the currency it settles in; null until it says so. */
  readonly fee: ProviderFee | null;
  readonly createdAt: Date;
}

export type RefundState = 'pending' | 'done' | 'failed';

export interface Refund {
  readonly id: string;
  /** Ours, as it was asked for; null for one that somebody made on the provider's own site. */
  readonly reference: string | null;
  readonly paymentId: string;
  readonly state: RefundState;
  readonly amountMinor: number;
  readonly createdAt: Date;
}

export interface RefundRequest {
  /** Ours: asked for twice, it is refunded once. */
  readonly reference: string;
  readonly paymentId: string;
  readonly amountMinor: number;
}

export interface Between {
  readonly from: Date;
  readonly to: Date;
}

export interface PaymentProvider {
  /** Makes a recurring price; the caller keeps its id, since making it again would make a second one. */
  createPrice(price: RecurringPrice): Promise<Answer<{ readonly id: string }>>;
  openMandate(request: MandateRequest): Promise<Answer<PaymentPage>>;
  readMandate(id: string): Promise<Answer<Mandate>>;
  /** Ends it at once. One that has ended already is as good. */
  endMandate(id: string): Promise<Answer<Mandate>>;
  openLink(request: LinkRequest): Promise<Answer<PaymentPage>>;
  readLink(id: string): Promise<Answer<PaymentLink>>;
  /** Closes a link that is not paid. The answer says when it was paid after all. */
  closeLink(id: string): Promise<Answer<PaymentLink>>;
  readPayment(id: string): Promise<Answer<Payment>>;
  /** Every payment the account took between two moments, for the nightly comparison with ours. */
  listPayments(from: Date, to: Date): Promise<Answer<readonly Payment[]>>;
  refund(request: RefundRequest): Promise<Answer<Refund>>;
  /** Every refund of a payment, or of the whole account between two moments, whoever made it. */
  listRefunds(of: string | Between): Promise<Answer<readonly Refund[]>>;
}
