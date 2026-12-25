import { dayOf, periodFrom, startOfDay, type Interval } from '@cq/billing';
import type {
  BillingDetailsRow,
  BillingOfferRow,
  CheckoutRow,
  PlanPriceRow,
  SubscriptionRow,
} from '../../lib/supabase/database';

/** Billing rows for the unit tests: Northlight Digital on day 18 of its period (step 15 section 5). */

export const W = '6f1c2a3b-0000-4000-8000-000000000001';
export const DAY_18 = new Date('2026-12-08T06:00:00Z');

/** As packages/db/supabase/migrations/20261225054005_billing_access.sql writes them. */
export const PRICES: PlanPriceRow[] = (
  [
    ['brand', 'INR', 'year', false, 2_999_000],
    ['brand', 'USD', 'year', false, 39_000],
    ['starter', 'INR', 'year', false, 9_999_000],
    ['starter', 'INR', 'month', true, 599_900],
    ['starter', 'INR', 'year', true, 5_999_000],
    ['starter', 'USD', 'year', false, 119_000],
    ['starter', 'USD', 'month', true, 7_140],
    ['starter', 'USD', 'year', true, 71_400],
    ['growth', 'INR', 'year', false, 24_999_000],
    ['growth', 'INR', 'month', true, 1_499_900],
    ['growth', 'INR', 'year', true, 14_999_000],
    ['growth', 'USD', 'year', false, 299_000],
    ['growth', 'USD', 'month', true, 17_940],
    ['growth', 'USD', 'year', true, 179_400],
  ] as const
).map(([plan_id, currency, interval, founding, amount_minor]) => ({
  plan_id,
  currency,
  interval,
  founding,
  amount_minor,
}));

export const offerRow = (over: Partial<BillingOfferRow> = {}): BillingOfferRow => ({
  payments_open: true,
  currency: 'INR',
  seller_state: '09',
  founding: false,
  founding_until: null,
  founding_left: 0,
  ...over,
});

export const detailsRow = (over: Partial<BillingDetailsRow> = {}): BillingDetailsRow => ({
  workspace_id: W,
  legal_name: 'Northlight Digital LLP',
  address: '4 Prabhat Road, Pune 411004',
  state: '27',
  gstin: null,
  gstin_status: null,
  updated_at: '2026-11-21T06:00:00Z',
  ...over,
});

/** A plan that is paid for, from a day on: Agency Starter by the month since 21 November. */
export function paidRow(over: Partial<SubscriptionRow> = {}, day = '2026-11-21'): SubscriptionRow {
  const interval: Interval = over.interval ?? 'month';
  const { start, end } = periodFrom(day, interval);
  return {
    workspace_id: W,
    plan_id: 'starter',
    status: 'active',
    currency: 'INR',
    interval,
    price_minor: 999_900,
    founding: false,
    founding_until: null,
    started_at: start.toISOString(),
    period_start: start.toISOString(),
    period_end: end.toISOString(),
    paid_until: end.toISOString(),
    collection: 'auto',
    method_label: 'Visa card ending 4366',
    cancel_at_period_end: false,
    cancel_reason: null,
    next_plan_id: null,
    next_interval: null,
    next_founding: null,
    next_price_minor: null,
    past_due_since: null,
    paused_at: null,
    closes_at: null,
    updated_at: start.toISOString(),
    ...over,
  };
}

/** A plan that nobody pays for: a trial, a pilot, the Free plan or a deal. */
export const unpaidRow = (planId: string, over: Partial<SubscriptionRow> = {}): SubscriptionRow => ({
  ...paidRow(),
  plan_id: planId,
  status: planId === 'trial' || planId === 'pilot' ? 'trialing' : 'active',
  interval: null,
  price_minor: null,
  period_start: null,
  period_end: null,
  paid_until: null,
  collection: null,
  method_label: null,
  ...over,
});

/** A payment page of Agency Starter's first month, open a minute after it was asked for. */
export function checkoutRow(over: Partial<CheckoutRow> = {}): CheckoutRow {
  const requested = over.requested_at ?? '2026-12-08T05:59:00.000Z';
  const { start, end } = periodFrom(dayOf(new Date(requested)), 'month');
  return {
    id: 'b9f5b2a0-0000-4000-8000-000000000001',
    workspace_id: W,
    kind: 'subscribe',
    plan_id: 'starter',
    interval: 'month',
    founding: false,
    currency: 'INR',
    requested_at: requested,
    state: 'open',
    problem: null,
    price_minor: 999_900,
    collection: 'auto',
    net_minor: 999_900,
    tax_minor: 179_982,
    total_minor: 1_179_882,
    renews_minor: 1_179_882,
    period_start: start.toISOString(),
    period_end: end.toISOString(),
    description: 'Agency Starter, 8 Dec 2026 – 7 Jan 2027',
    url: 'https://rzp.example/i/abc',
    expires_at: '2026-12-08T07:59:00.000Z',
    opened_at: '2026-12-08T05:59:03.000Z',
    settled_at: null,
    ...over,
  };
}

export const at = (day: string): string => startOfDay(day).toISOString();
