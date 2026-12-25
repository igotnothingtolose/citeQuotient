import { LEAST_CHARGE_MINOR, changeWhen, quoteUpgrade, type Terms } from './change';
import { dayOf, lastDayOf, longDay, periodFrom, periodWords, type Interval, type Period } from './dates';
import { formatMoney, type Currency } from './money';
import { collectionFor, taxOn, type Collection, type TaxPlace, type Taxed } from './tax';

/**
 * What one visit to the payment page is for (step 15 sections 4.2, 4.6 and 4.7). Whatever it is, it is the
 * same thing to the provider: an amount now, or none, and a mandate for a price from a later day, or none.
 *
 * - `subscribe`: the first period of a plan, for a workspace that pays for none.
 * - `upgrade`: a bigger plan, or a year in place of months, from today.
 * - `renewal`: the period after the last one that is paid for: ahead of time by a link, or after a payment
 *   failed.
 * - `method`: nothing now; another card or mandate for the renewals.
 */
export const CHECKOUT_KINDS = ['subscribe', 'upgrade', 'renewal', 'method'] as const;
export type CheckoutKind = (typeof CHECKOUT_KINDS)[number];

/** `requested` until the worker has opened the provider's page for it; `done` once that was used. */
export const CHECKOUT_STATES = ['requested', 'open', 'done', 'expired', 'cancelled', 'failed'] as const;
export type CheckoutState = (typeof CHECKOUT_STATES)[number];

/**
 * Why a page was not opened. `provider`: Razorpay could not. `changed`: the plan changed since it was asked
 * for, or renews within minutes. `waits`: the change is one that waits for the renewal. `by_link`: these
 * renewals are paid by a link each time, so there is no method to set up.
 */
export const CHECKOUT_PROBLEMS = ['provider', 'changed', 'waits', 'by_link'] as const;
export type CheckoutProblem = (typeof CHECKOUT_PROBLEMS)[number];

/** The mandate that a page set up: `ending` is one we have replaced and the provider still has to stop. */
export const MANDATE_LIVES = ['live', 'ending', 'ended'] as const;
export type MandateLife = (typeof MANDATE_LIVES)[number];

/** A plan that is being paid for. */
export interface PaidPlan {
  readonly terms: Terms;
  readonly period: Period;
  /** The day of the month it renews on. */
  readonly anchor: number;
  /** The end of the last period that is paid for. */
  readonly paidUntil: Date;
}

export interface CheckoutInput {
  readonly kind: CheckoutKind;
  /** What is bought. For a renewal or another method, what the next period is on. */
  readonly buys: Terms;
  readonly current: PaidPlan | null;
  readonly currency: Currency;
  readonly place: TaxPlace;
  readonly now: Date;
}

export interface CheckoutQuote {
  readonly ok: true;
  readonly collection: Collection;
  /** What is charged now; null when there is nothing to charge. */
  readonly charge: Taxed | null;
  /** The period it pays for; for another method, the one the workspace is in. */
  readonly period: Period;
  readonly anchor: number;
  /** What each renewal charges by itself, tax included; null when each is paid by a link. */
  readonly renewsMinor: number | null;
  /** When the first of them is; null when the charge now is itself the first. */
  readonly renewsFrom: Date | null;
  /** For an upgrade: the days left in the period, and what they had cost on the old plan. */
  readonly left: number | null;
  readonly days: number | null;
  readonly creditMinor: number | null;
}

/** A mandate cannot be approved once its first charge is due, so nothing is opened this close to it. */
export const LEAST_TIME_MS = 30 * 60_000;

const refused = (problem: CheckoutProblem) => ({ ok: false, problem }) as const;

/** What a page charges, now and at each renewal. The billing page shows it and the worker charges it. */
export function quoteCheckout(
  input: CheckoutInput,
): CheckoutQuote | { readonly ok: false; readonly problem: CheckoutProblem } {
  const { kind, buys, current, currency, place, now } = input;
  const full = taxOn(buys.priceMinor, place);
  const collection = collectionFor(currency, full.total);
  const renewsMinor = collection === 'auto' ? full.total : null;
  const quote = { ok: true, collection, renewsMinor, left: null, days: null, creditMinor: null } as const;

  if (kind === 'subscribe') {
    const today = dayOf(now);
    const period = periodFrom(today, buys.interval);
    return { ...quote, charge: full, period, anchor: Number(today.slice(8)), renewsFrom: null };
  }
  if (!current) return refused('changed');
  const tooLate = (at: Date) => at.getTime() - now.getTime() < LEAST_TIME_MS;

  if (kind === 'renewal') {
    const period = periodFrom(dayOf(current.paidUntil), buys.interval, current.anchor);
    return { ...quote, charge: full, period, anchor: current.anchor, renewsFrom: period.end };
  }
  if (kind === 'method') {
    if (collection === 'link') return refused('by_link');
    if (tooLate(current.paidUntil)) return refused('changed');
    const { period, anchor } = current;
    return { ...quote, charge: null, period, anchor, renewsFrom: current.paidUntil };
  }

  // The difference is worked out on a period that is paid for, and only on that one.
  if (current.paidUntil.getTime() !== current.period.end.getTime()) return refused('changed');
  const when = changeWhen(current.terms, buys);
  if (when !== 'now') return refused(when === 'same' ? 'changed' : 'waits');
  if (tooLate(current.period.end)) return refused('changed');
  const upgrade = quoteUpgrade(current.terms, buys, current.period, now);
  const charge = upgrade.netMinor > 0 ? taxOn(upgrade.netMinor, place) : null;
  return {
    ...quote,
    charge: charge && charge.total >= LEAST_CHARGE_MINOR ? charge : null,
    period: upgrade.period,
    anchor: upgrade.creditMinor === null ? current.anchor : Number(dayOf(now).slice(8)),
    renewsFrom: upgrade.period.end,
    left: upgrade.left,
    days: upgrade.days,
    creditMinor: upgrade.creditMinor,
  };
}

const EVERY: Readonly<Record<Interval, string>> = { month: 'a month', year: 'a year' };

/** What a recurring price is called on the provider's page: "Agency Starter, a month". */
export const priceName = (planName: string, interval: Interval): string => `${planName}, ${EVERY[interval]}`;

/** What a charge is for, as the provider's page and the invoice's line say it. */
export function chargeWords(charge: {
  readonly kind: CheckoutKind;
  readonly planName: string;
  readonly fromName: string | null;
  readonly period: Period;
  readonly left: number | null;
  readonly days: number | null;
  readonly creditMinor: number | null;
  readonly currency: Currency;
}): string {
  const { kind, planName, fromName, period, left, days, creditMinor, currency } = charge;
  if (kind !== 'upgrade') return `${planName}, ${periodWords(period)}`;
  if (creditMinor === null)
    return `Upgrade from ${fromName ?? 'the old plan'} to ${planName}: ${left} of ${days} days, until ${longDay(lastDayOf(period))}`;
  return `${planName}, ${periodWords(period)}, less ${formatMoney(creditMinor, currency)} for the days left on ${fromName ?? 'the old plan'}`;
}
