import type { Interval } from './dates';
import { formatMoney, type Currency } from './money';
import { GST_PERCENT, taxOn, type TaxPlace } from './tax';

/**
 * What the plans cost (step 15 section 4.5; F8-11, F8-20). Every price is a row of the database, before
 * tax, and is never worked out at checkout: rounding a discount there would charge ₹5,999.40 where the
 * offer says ₹5,999. A plan's monthly list price is on its own row of `plans`; `plan_prices` holds its
 * annual and its founding prices.
 */
export interface PriceRow {
  readonly plan_id: string;
  readonly currency: Currency;
  readonly interval: Interval;
  readonly founding: boolean;
  readonly amount_minor: number;
}

/** The monthly list prices, as a row of `plans` holds them. */
export interface PlanPriceColumns {
  readonly id: string;
  readonly price_inr_minor: number | null;
  readonly price_usd_minor: number | null;
  readonly price_gbp_minor: number | null;
}

/** All prices as rows of one kind. A plan without a price in a currency is not sold in it. */
export function allPrices(plans: readonly PlanPriceColumns[], others: readonly PriceRow[]): PriceRow[] {
  const monthly = plans.flatMap((plan) =>
    (
      [
        ['INR', plan.price_inr_minor],
        ['USD', plan.price_usd_minor],
        ['GBP', plan.price_gbp_minor],
      ] as const
    ).flatMap(([currency, amount]): PriceRow[] =>
      amount !== null && amount > 0
        ? [{ plan_id: plan.id, currency, interval: 'month', founding: false, amount_minor: amount }]
        : [],
    ),
  );
  return [...monthly, ...others];
}

export type PriceChoice = Omit<PriceRow, 'amount_minor'>;

/** The price of one choice, or null when it is not for sale. */
export const priceOf = (prices: readonly PriceRow[], choice: PriceChoice): number | null =>
  prices.find(
    (price) =>
      price.plan_id === choice.plan_id &&
      price.currency === choice.currency &&
      price.interval === choice.interval &&
      price.founding === choice.founding,
  )?.amount_minor ?? null;

/** What a year paid at once saves against twelve months: two of them. */
export const annualSaving = (monthlyMinor: number, annualMinor: number): number =>
  monthlyMinor * 12 - annualMinor;

/** A price with its tax, as the billing page and our emails say it: "₹9,999.00 a month + 18% GST = ₹11,798.82". */
export function priceWords(minor: number, interval: Interval, currency: Currency, place: TaxPlace): string {
  const { total, treatment } = taxOn(minor, place);
  const net = `${formatMoney(minor, currency)} a ${interval}`;
  return treatment === 'export_lut'
    ? `${net} · export of services, no GST`
    : `${net} + ${GST_PERCENT}% GST = ${formatMoney(total, currency)}`;
}
