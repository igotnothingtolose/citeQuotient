import {
  collectionFor,
  dayOf,
  formatMoney,
  GST_PERCENT,
  lastDayOf,
  linkOn,
  longDay,
  shortDay,
  stateName,
  taxOn,
  type Currency,
  type Interval,
  type TaxPlace,
} from '@cq/billing';
import { countryName } from '../workspaces/countries';
import type { CheckoutRow, PlanRow, SubscriptionRow } from '../supabase/database';

/**
 * How a plan stands, in words (step 15; F8-09 to F8-14), as the prototype's Plan card says it: what it
 * costs with tax, when it renews or ends, how it is paid, and what comes after this period.
 */

export interface PlanStanding {
  readonly name: string;
  /** "₹9,999.00 a month + 18% GST = ₹11,798.82". */
  readonly price: string;
  readonly founding: string | null;
  readonly pill: { readonly tone: 'up' | 'down' | 'bad'; readonly text: string };
  /** When it renews or ends, and what comes after that. */
  readonly facts: readonly { readonly term: string; readonly words: string }[];
  /** "INR · follows the billing country (India)". */
  readonly currency: string;
  /** How the renewals are paid; null when there are none to pay. */
  readonly method: string | null;
  /** The last day of what is paid for, or of the period the bank is being asked for; null without either. */
  readonly until: string | null;
  /** What the Owner can do about it now. */
  readonly can: {
    readonly change: boolean;
    /**
     * Cancel, and what that does: `at_end` of the period that is paid for; `now` when the renewal was not
     * paid; `if_unpaid` while the bank is still being asked for it.
     */
    readonly cancel: 'at_end' | 'now' | 'if_unpaid' | null;
    readonly keep: boolean;
    /** Another card or mandate for the renewals. */
    readonly method: boolean;
    /** Pay a renewal: one that is late, or one that is paid by a link and is near. */
    readonly renew: boolean;
  };
  /** Why the method has to be approved again, when what it may charge is not what the renewal costs. */
  readonly approve: string | null;
}

export interface StandingInput {
  readonly subscription: SubscriptionRow;
  readonly plans: readonly PlanRow[];
  /** The latest payment pages, newest first. */
  readonly checkouts: readonly CheckoutRow[];
  readonly place: TaxPlace;
  readonly now: Date;
}

/** A period's price with its tax: "₹9,999.00 a month + 18% GST = ₹11,798.82". */
export function priceWords(minor: number, interval: Interval, currency: Currency, place: TaxPlace): string {
  const { total, treatment } = taxOn(minor, place);
  const net = `${formatMoney(minor, currency)} a ${interval}`;
  return treatment === 'export_lut'
    ? `${net} · export of services, no GST`
    : `${net} + ${GST_PERCENT}% GST = ${formatMoney(total, currency)}`;
}

export function planStanding(input: StandingInput): PlanStanding {
  const { subscription: sub, plans, checkouts, place, now } = input;
  const plan = plans.find((candidate) => candidate.id === sub.plan_id);
  const name = plan?.name ?? sub.plan_id;
  const { currency, interval, price_minor: price, period_start, period_end, paid_until } = sub;
  const inWords = `${currency} · ${follows(currency, place.country)}`;
  const nothing = { change: false, cancel: null, keep: false, method: false, renew: false };

  if (!interval || price === null || !period_start || !period_end || !paid_until) {
    const byDeal = plan?.kind === 'custom';
    return {
      name,
      price: byDeal ? 'The price we agreed with you' : 'Nothing is charged',
      founding: null,
      pill: { tone: 'up', text: 'Active' },
      facts: [],
      currency: inWords,
      method: null,
      until: null,
      can: { ...nothing, change: !byDeal },
      approve: null,
    };
  }

  const end = new Date(period_end);
  const paidUntil = new Date(paid_until);
  // A link can pay for the next period before this one is over.
  const renewsAt = paidUntil > end ? paidUntil : end;
  const lastDay = lastDayOf({ end: renewsAt });
  const ending = sub.cancel_at_period_end;
  const late = sub.status === 'past_due';
  const live = sub.status === 'active' || late;
  // The bank is being asked for the period that has begun.
  const collecting = sub.status === 'active' && paidUntil < end;

  const next = {
    planId: sub.next_plan_id ?? sub.plan_id,
    interval: sub.next_interval ?? interval,
    price: sub.next_price_minor ?? price,
  };
  const renewal = taxOn(next.price, place).total;
  const collection = collectionFor(currency, renewal);
  const approved = checkouts.find(
    (checkout) => checkout.state === 'done' && checkout.renews_minor !== null,
  )?.renews_minor;
  const renews = longDay(dayOf(renewsAt));
  const linkFrom = linkOn({ start: renewsAt, end: renewsAt }, next.interval);
  const goesOn = live && !ending;
  const asked = checkouts.some(
    ({ kind, state }) => kind === 'renewal' && (state === 'requested' || state === 'open'),
  );

  const change =
    sub.next_plan_id === null
      ? null
      : sub.next_plan_id === sub.plan_id && next.interval === interval
        ? `The list price, ${priceWords(next.price, next.interval, currency, place)}: your founding price ends then`
        : `${nameOf(plans, next.planId)}, ${priceWords(next.price, next.interval, currency, place)}`;

  return {
    name,
    price: priceWords(price, interval, currency, place),
    founding:
      sub.founding && sub.founding_until ? `Founding price, kept until ${longDay(sub.founding_until)}` : null,
    pill: pillOf(sub, lastDay),
    facts: [
      ending
        ? { term: 'Access until', words: longDay(lastDay) }
        : late || collecting
          ? { term: 'Payment due', words: longDay(dayOf(paidUntil)) }
          : { term: 'Renews', words: renews },
      ...(change && goesOn ? [{ term: `From ${shortDay(dayOf(end))}`, words: change }] : []),
    ],
    currency: inWords,
    method: !goesOn
      ? null
      : collection === 'link'
        ? `A payment link for each renewal; the next comes on ${longDay(linkFrom)}`
        : (sub.method_label ?? 'The method you chose at Razorpay'),
    until: longDay(lastDay),
    can: {
      change: goesOn,
      cancel: !goesOn ? null : late ? 'now' : collecting ? 'if_unpaid' : 'at_end',
      keep: ending && sub.status === 'active' && renewsAt > now,
      method: goesOn && !late && !collecting && collection === 'auto',
      renew:
        goesOn &&
        !asked &&
        (late || (collection === 'link' && !collecting && paidUntil <= end && dayOf(now) >= linkFrom)),
    },
    approve:
      goesOn &&
      !late &&
      !collecting &&
      collection === 'auto' &&
      approved !== undefined &&
      approved !== renewal
        ? `Your payment method may take ${formatMoney(approved!, currency)}, and the renewal on ${renews} costs ${formatMoney(renewal, currency)}. Approve the new amount, or we send you a payment page before the renewal.`
        : null,
  };
}

const nameOf = (plans: readonly PlanRow[], planId: string): string =>
  plans.find((plan) => plan.id === planId)?.name ?? planId;

/** Support can let a customer pay in another currency than their country's (section 4.10). */
const follows = (currency: Currency, country: string): string =>
  (currency === 'INR') === (country === 'IN')
    ? `follows the billing country (${countryName(country)})`
    : 'set by our team';

function pillOf(sub: SubscriptionRow, lastDay: string): PlanStanding['pill'] {
  if (sub.status === 'paused') return { tone: 'bad', text: 'Paused' };
  if (sub.status === 'cancelled') return { tone: 'down', text: 'Ended' };
  if (sub.status === 'past_due') return { tone: 'bad', text: 'Payment overdue' };
  if (sub.cancel_at_period_end) return { tone: 'down', text: `Cancels ${shortDay(lastDay)}` };
  return { tone: 'up', text: 'Active' };
}

// The payment page that was asked for ---------------------------------------------------------------

const MINUTE_MS = 60_000;
/** How long the page says that a payment came through, or that a page could not be opened. */
const SAY_DONE_MS = 15 * MINUTE_MS;
const SAY_FAILED_MS = 24 * 60 * MINUTE_MS;
/** A page is opened within seconds; after this it is worth saying that it takes longer. */
const SLOW_MS = MINUTE_MS;

export interface PagePanel {
  readonly tone: 'info' | 'acc' | 'warn';
  readonly title: string;
  readonly text: string;
  /** Razorpay's page, while it can be paid, and until when. */
  readonly page: { readonly url: string; readonly until: string; readonly button: string } | null;
  /** How often to look again, in seconds, while something is about to happen. */
  readonly look: number | null;
}

const PROBLEMS: Readonly<Record<NonNullable<CheckoutRow['problem']>, string>> = {
  provider: 'Razorpay did not answer as it should. Try again in a few minutes, or write to us.',
  changed: 'The plan changed since, or renews within minutes. See where it stands and choose again.',
  waits: 'That change waits for the renewal, so there is nothing to pay now.',
  by_link: 'These renewals are paid by a link each time, so there is no payment method to set up.',
};

/** What the billing page says of the payment page that was asked for last; null when nothing is open. */
export function pagePanel(
  checkouts: readonly CheckoutRow[],
  plans: readonly PlanRow[],
  now: Date,
): PagePanel | null {
  const waiting = checkouts.find(({ state }) => state === 'requested' || state === 'open');
  if (waiting) return waitingPanel(waiting, now);
  const [last] = checkouts;
  const since = last?.settled_at ? now.getTime() - Date.parse(last.settled_at) : Infinity;
  if (last?.state === 'failed' && last.problem && since < SAY_FAILED_MS)
    return {
      tone: 'warn',
      title: 'The payment page was not opened. Nothing was charged.',
      text: PROBLEMS[last.problem],
      page: null,
      look: null,
    };
  if (last?.state === 'done' && since < SAY_DONE_MS)
    return { tone: 'acc', ...doneWords(last, nameOf(plans, last.plan_id)), page: null, look: null };
  return null;
}

function waitingPanel(checkout: CheckoutRow, now: Date): PagePanel {
  const { url, expires_at, kind, total_minor, renews_minor, currency, description } = checkout;
  if (checkout.state === 'requested' || !url || !expires_at) {
    const slow = now.getTime() - Date.parse(checkout.requested_at) > SLOW_MS;
    return {
      tone: 'info',
      title: 'Opening Razorpay’s page…',
      text: slow
        ? 'This takes longer than usual. We keep trying, and nothing is charged meanwhile.'
        : 'This takes a few seconds.',
      page: null,
      look: slow ? 10 : 2,
    };
  }
  const now_ = total_minor === null ? null : formatMoney(total_minor, currency);
  const later =
    renews_minor === null ? null : `${formatMoney(renews_minor, currency)} a ${checkout.interval}`;
  return {
    tone: 'info',
    title:
      kind === 'renewal'
        ? 'The renewal is ready to pay.'
        : kind === 'method'
          ? 'Razorpay’s page for the new payment method is ready.'
          : 'Razorpay’s page is ready.',
    text: now_
      ? `${description}: ${now_}${later ? `, then ${later}` : ''}. Your card or UPI details never pass through us.`
      : `Nothing is charged now${later ? `; the renewals are ${later}` : ''}. Your card or UPI details never pass through us.`,
    page: { url, until: expires_at, button: now_ ? `Pay ${now_}` : 'Continue to Razorpay' },
    // Somebody who asked for it is probably on it; a renewal's link may lie there for days.
    look: now.getTime() - Date.parse(checkout.requested_at) < 60 * MINUTE_MS ? 5 : null,
  };
}

function doneWords(
  { kind, total_minor, currency }: CheckoutRow,
  name: string,
): Pick<PagePanel, 'title' | 'text'> {
  const paid = total_minor === null ? '' : `${formatMoney(total_minor, currency)} received. `;
  if (kind === 'method')
    return { title: 'Payment method updated.', text: 'The next renewal is charged to it.' };
  if (kind === 'renewal') return { title: 'The renewal is paid.', text: `${paid}${name} goes on.` };
  return {
    title: kind === 'upgrade' ? `Upgraded to ${name}.` : `You’re on ${name}.`,
    text: `${paid}New limits are live.`,
  };
}

// What an invoice says of the tax -------------------------------------------------------------------

/** The tax on a workspace's invoices: "IGST 18%: place of supply Maharashtra, we’re in Uttar Pradesh". */
export function taxWords(country: string, state: string | null, sellerState: string | null): string {
  if (country !== 'IN') return 'No GST: supply meant for export under LUT';
  if (!state) return `GST ${GST_PERCENT}%, split by your state`;
  if (!sellerState) return `GST ${GST_PERCENT}%`;
  return state === sellerState
    ? `CGST ${GST_PERCENT / 2}% + SGST ${GST_PERCENT / 2}%: same state as us`
    : `IGST ${GST_PERCENT}%: place of supply ${stateName(state)}, we’re in ${stateName(sellerState)}`;
}
