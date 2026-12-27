import type { Currency } from './money';

/**
 * The life of a subscription (F8-18). `subscriptions` is the one record of it, whichever provider takes the
 * money, and every change of its status is one of these moves.
 */

/** Two of the founders' rows in `ops_flags`: payment is open, and what the last nightly comparison found. */
export const PAYMENTS_OPEN_FLAG = 'payments_open';
export const RECONCILED_FLAG = 'billing_reconciled';

export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'paused', 'cancelled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/**
 * - `paid`: a period was paid for;
 * - `failed`: a renewal was not paid;
 * - `waited`: it was still not paid on day 8;
 * - `ended`: the customer cancelled and the period is over, or the account closed.
 */
export const SUBSCRIPTION_EVENTS = ['paid', 'failed', 'waited', 'ended'] as const;
export type SubscriptionEvent = (typeof SUBSCRIPTION_EVENTS)[number];

const MOVES: Readonly<
  Record<SubscriptionStatus, Readonly<Partial<Record<SubscriptionEvent, SubscriptionStatus>>>>
> = {
  trialing: { paid: 'active' },
  active: { paid: 'active', failed: 'past_due', ended: 'cancelled' },
  past_due: { paid: 'active', failed: 'past_due', waited: 'paused', ended: 'cancelled' },
  paused: { paid: 'active', failed: 'paused', ended: 'cancelled' },
  // Coming back is a new first payment.
  cancelled: { paid: 'active' },
};

/** Where an event takes a subscription; null when it means nothing there, so nothing may change. */
export const nextStatus = (from: SubscriptionStatus, event: SubscriptionEvent): SubscriptionStatus | null =>
  MOVES[from][event] ?? null;

/** Whether a workspace tracks and may add things: a payment that is a few days late stops nothing. */
export const isLive = (status: SubscriptionStatus): boolean =>
  status === 'trialing' || status === 'active' || status === 'past_due';

/**
 * Who takes the money: Razorpay for rupees, and Razorpay's international payments, with the same account
 * and the same requests, for dollars and pounds (decision FD-09).
 */
export const PROVIDERS = ['razorpay', 'razorpay_international'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const providerFor = (currency: Currency): Provider =>
  currency === 'INR' ? 'razorpay' : 'razorpay_international';
