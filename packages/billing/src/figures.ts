import type { Interval } from './dates';
import { razorpayFee } from './fees';
import type { Currency } from './money';

/**
 * How the business does, for the founders alone (step 15 sections 4.1 and 4.9; F8-07, F8-16): what an account
 * costs us beside what it pays, and what is left of the revenue. Currencies are put together at the
 * requirements' one rate, so these are figures to steer by. Nobody is ever charged by them, and the books
 * keep each currency apart.
 */

/** "₹93 to the US dollar": the requirements' assumption. */
export const RUPEES_PER_DOLLAR = 93;

/** What one of each is worth in rupees. The requirements name no rate for pounds, which have no prices yet (G3). */
const IN_RUPEES: Readonly<Record<Currency, number | null>> = { INR: 1, USD: RUPEES_PER_DOLLAR, GBP: null };

/** An amount in another currency, about, and not rounded. Null when there is no rate. */
export function converted(minor: number, from: Currency, to: Currency): number | null {
  if (from === to) return minor;
  const [worth, each] = [IN_RUPEES[from], IN_RUPEES[to]];
  return worth === null || each === null ? null : (minor * worth) / each;
}

/** Costs are kept in millionths of a dollar. */
const MICROS_PER_CENT = 10_000;

// What an account costs us -------------------------------------------------------------------------

/** An account's cost is counted over this many days, and held against a month's price. */
export const COST_DAYS = 30;
/** An account is held against its price after a whole week, in which each weekly prompt was asked once. */
export const LEAST_COST_DAYS = 7;
/** Above this share of its price an account's margin is tight, and the console says so. */
export const TIGHT_SHARE = 0.3;

export interface AccountPrice {
  readonly priceMinor: number;
  readonly interval: Interval;
  readonly currency: Currency;
}

/** What a plan costs a month: a twelfth of a year's price. */
export const monthPrice = ({ priceMinor, interval }: AccountPrice): number =>
  interval === 'year' ? Math.round(priceMinor / 12) : priceMinor;

/**
 * What an account costs us as a share of its price: 0.162 is 16.2%. An account that is younger than 30 days
 * has its cost of the days so far held against as many days of its price. Null in its first week, and
 * without a rate for its currency.
 */
export function costShare(costMicros: number, days: number, price: AccountPrice): number | null {
  const cents = converted(monthPrice(price), price.currency, 'USD');
  if (cents === null || days < LEAST_COST_DAYS) return null;
  return ((costMicros / MICROS_PER_CENT) * (COST_DAYS / days)) / cents;
}

// What is left of the revenue ----------------------------------------------------------------------

/** What some days were paid for in one currency, as the database adds it up. */
export interface Income {
  readonly currency: Currency;
  /** Before tax, and less what went back. */
  readonly netMinor: number;
  /** What the provider kept, without the GST in it, in the currency it settles in. */
  readonly feeCurrency: Currency | null;
  readonly feeMinor: number;
  /** What was collected, tax included, in payments whose fee is not known yet. */
  readonly totalWithoutFeeMinor: number;
}

export interface Results {
  /** The revenue in all currencies, in paise and in cents. */
  readonly rupeesMinor: number;
  readonly dollarsMinor: number;
  /** The share of it that was paid in rupees; null without any. */
  readonly inRupees: number | null;
  /** What the provider kept of it, in cents. A fee that is not known yet counts at the list price. */
  readonly feesMinor: number;
  /** The share that is left after the data, the models and the payment fees; null without revenue. */
  readonly margin: number | null;
  /** Revenue in a currency that has no rate, which is in none of these. */
  readonly apart: readonly { readonly currency: Currency; readonly netMinor: number }[];
}

/** What the days brought in, and what is left of it after what they cost us. */
export function resultsOf(income: readonly Income[], costMicros: number): Results {
  const inDollars = (minor: number, currency: Currency) => converted(minor, currency, 'USD');
  let [dollars, rupees, fees] = [0, 0, 0];
  const apart: { currency: Currency; netMinor: number }[] = [];
  for (const { currency, netMinor, feeCurrency, feeMinor, totalWithoutFeeMinor } of income) {
    const net = inDollars(netMinor, currency);
    if (net === null) {
      if (netMinor > 0) apart.push({ currency, netMinor });
      continue;
    }
    dollars += net;
    if (currency === 'INR') rupees += net;
    const expected = razorpayFee(totalWithoutFeeMinor, { international: currency !== 'INR' }).feeMinor;
    fees +=
      (inDollars(expected, currency) ?? 0) + (feeCurrency ? (inDollars(feeMinor, feeCurrency) ?? 0) : 0);
  }
  const left = dollars - costMicros / MICROS_PER_CENT - fees;
  return {
    rupeesMinor: Math.round(dollars * RUPEES_PER_DOLLAR),
    dollarsMinor: Math.round(dollars),
    inRupees: dollars > 0 ? rupees / dollars : null,
    feesMinor: Math.round(fees),
    margin: dollars > 0 ? left / dollars : null,
    apart,
  };
}
