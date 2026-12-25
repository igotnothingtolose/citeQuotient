import { priceOf, type Interval } from '@cq/billing';
import { formatPlanPrice } from '@cq/core';
import type { PlanPriceRow, PlanRow, WorkspaceType } from '../supabase/database';

/**
 * Which plans a screen offers and their prices (step 07 sections 4.1 and 4.3): pure functions of
 * the plans table's rows, so the sign-up form, which runs in the browser, can use them too.
 */

export type Currency = 'INR' | 'USD' | 'GBP';

/** The plans /pricing lists with their prices: the public ones but the trial, which it offers apart. */
export const publicPlans = (plans: readonly PlanRow[]): PlanRow[] =>
  plans.filter((plan) => plan.is_public && plan.kind !== 'trial' && plan.kind !== 'pilot');

/**
 * The plans sign-up offers a new workspace next to the trial, as the prototype does: Agency
 * Starter and Agency Growth for an agency, Free and Brand for a brand. Agency Scale is a deal made
 * with the founders, so it is listed on /pricing only.
 */
export function signupPlans(plans: readonly PlanRow[], type: WorkspaceType): PlanRow[] {
  return plans.filter(
    (plan) =>
      plan.is_public &&
      (plan.kind === 'paid' || (plan.kind === 'free' && plan.self_serve)) &&
      (plan.audience === type || plan.audience === 'any'),
  );
}

/** The trial a new workspace can start, if the plans table offers one. */
export const trialPlan = (plans: readonly PlanRow[]): PlanRow | undefined =>
  plans.find((plan) => plan.kind === 'trial' && plan.self_serve);

/**
 * Where a workspace goes once it has chosen a plan (F8-01): the trial starts with an audit of a domain
 * the person picks, and audits are all the Free plan has; a plan that tracks starts with guided setup.
 */
export function firstPage(
  plan: Pick<PlanRow, 'kind' | 'tracking' | 'projects_limit' | 'audits_limit'>,
): '/audits/new' | '/projects/new' | '' {
  const tracks = plan.tracking && plan.projects_limit !== 0;
  if (plan.audits_limit !== 0 && (plan.kind === 'trial' || !tracks)) return '/audits/new';
  return tracks ? '/projects/new' : '';
}

/**
 * Prices follow the billing country (section 4.1): rupees in India, pounds in the UK once the
 * founders set GBP prices (gap G3), dollars everywhere else.
 */
export function currencyFor(billingCountry: string, plans: readonly PlanRow[] = []): Currency {
  if (billingCountry === 'IN') return 'INR';
  if (
    billingCountry === 'GB' &&
    plans.some((plan) => plan.price_gbp_minor !== null && plan.price_gbp_minor > 0)
  ) {
    return 'GBP';
  }
  return 'USD';
}

export function priceMinor(plan: PlanRow, currency: Currency): number | null {
  if (currency === 'INR') return plan.price_inr_minor;
  if (currency === 'GBP') return plan.price_gbp_minor;
  return plan.price_usd_minor;
}

export interface PlanPrice {
  /** "₹9,999", "$119", "Free" or "Custom". */
  readonly amount: string;
  /** " a month" or " a year" for a paid plan, empty otherwise. */
  readonly per: string;
  /** "+ 18% GST" on rupee prices. */
  readonly tax: string | null;
}

/**
 * A plan's price as the cards show it, before tax (section 4.3). The price of a year is a row of its own
 * among `prices`; a plan without one shows its month.
 */
export function planPrice(
  plan: PlanRow,
  currency: Currency,
  interval: Interval = 'month',
  prices: readonly PlanPriceRow[] = [],
): PlanPrice {
  const month = priceMinor(plan, currency);
  const paid = month !== null && month > 0;
  const year =
    paid && interval === 'year'
      ? priceOf(prices, { plan_id: plan.id, currency, interval, founding: false })
      : null;
  return {
    amount: formatPlanPrice(year ?? month, currency),
    per: !paid ? '' : year === null ? ' a month' : ' a year',
    tax: paid && currency === 'INR' ? '+ 18% GST' : null,
  };
}
