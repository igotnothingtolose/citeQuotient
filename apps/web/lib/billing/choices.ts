import {
  allPrices,
  changeWhen,
  collectionFor,
  dayOf,
  FOUNDING_MONTHS,
  FOUNDING_NOTICE_DAYS,
  formatMoney,
  formatPrice,
  GST_PERCENT,
  LINK_AHEAD_DAYS,
  longDay,
  periodWords,
  priceOf,
  quoteCheckout,
  REMINDER_DAYS,
  taxIn,
  taxOn,
  type CheckoutKind,
  type CheckoutQuote,
  type Currency,
  type Interval,
  type PaidPlan,
  type PriceRow,
  type Taxed,
  type TaxPlace,
  type Terms,
} from '@cq/billing';
import type { BillingOfferRow, PlanRow, SubscriptionRow, WorkspaceType } from '../supabase/database';
import { strong, type Words } from './words';

/**
 * The plans a workspace can move to, and what choosing one does (step 15 sections 4.5 to 4.7; F8-11 to
 * F8-13), as the prototype's plan grid and its "Change plan" dialog say it. The amounts come from
 * `quoteCheckout`, which the worker charges by too.
 */

/** The founding places there are, as `founding_places` has rows. */
const PLACES = 25;

export interface Choice {
  readonly planId: string;
  readonly interval: Interval;
  /** The list price before tax: "₹9,999" and " a month". */
  readonly price: string;
  readonly per: string;
  /** "+ 18% GST", for a customer in India. */
  readonly tax: string | null;
  /** Where the workspace may have the founding price, or has it. */
  readonly founding: string | null;
  /**
   * What the button does: `pay` asks for a payment page, `save` keeps the change for the renewal, and
   * `nothing` is a choice that is not open now.
   */
  readonly does: 'pay' | 'save' | 'nothing';
  /** What the page is for, when there is one. */
  readonly kind: Extract<CheckoutKind, 'subscribe' | 'upgrade'> | null;
  readonly button: string;
  readonly title: string;
  readonly text: Words;
  /** How the renewals are paid after that. */
  readonly after: string | null;
}

export interface PlanChoices {
  readonly planId: string;
  readonly name: string;
  readonly blurb: string;
  readonly features: readonly string[];
  readonly month: Choice | null;
  readonly year: Choice | null;
  /** For a plan whose month is above what may be debited without approval: the two ways to pay for it. */
  readonly byLink: { readonly annual: string; readonly monthly: string; readonly why: string } | null;
}

export interface ChoicesInput {
  readonly type: WorkspaceType;
  readonly plans: readonly PlanRow[];
  readonly prices: readonly PriceRow[];
  readonly offer: BillingOfferRow;
  /** The workspace's own plan; a trial, a pilot or a plan that stopped counts as none that is paid for. */
  readonly subscription: SubscriptionRow | null;
  readonly used: { readonly projects: number; readonly prompts: number; readonly daily_prompts: number };
  readonly place: TaxPlace;
  readonly now: Date;
}

/** The plans a workspace can buy for itself. */
export const plansOnSale = (plans: readonly PlanRow[], type: WorkspaceType): PlanRow[] =>
  plans.filter(
    (plan) => plan.kind === 'paid' && plan.self_serve && (plan.audience === type || plan.audience === 'any'),
  );

/** A plan that is paid for and goes on, late or not; null for any other. */
export function paidPlan(subscription: SubscriptionRow | null, plans: readonly PlanRow[]): PaidPlan | null {
  const { status, interval, price_minor, period_start, period_end, paid_until, plan_id } = subscription ?? {};
  if ((status !== 'active' && status !== 'past_due') || !interval || typeof price_minor !== 'number')
    return null;
  if (!period_start || !period_end || !paid_until) return null;
  const start = new Date(period_start);
  return {
    terms: { planId: plan_id!, rank: rankOf(plans, plan_id!), interval, priceMinor: price_minor },
    period: { start, end: new Date(period_end) },
    anchor: Number(dayOf(start).slice(8)),
    paidUntil: new Date(paid_until),
  };
}

const rankOf = (plans: readonly PlanRow[], planId: string): number =>
  plans.find((plan) => plan.id === planId)?.sort ?? 0;
const nameOf = (plans: readonly PlanRow[], planId: string): string =>
  plans.find((plan) => plan.id === planId)?.name ?? planId;

/** Each plan on sale by the month and by the year. One without a price in the currency is not offered. */
export function planChoices(input: ChoicesInput): PlanChoices[] {
  const { type, plans, prices, offer, subscription, place } = input;
  const all = allPrices(plans, prices);
  const { currency } = offer;
  const current = paidPlan(subscription, plans);
  // What a period costs this workspace: at the founding price where it may have that.
  const costs = (planId: string, interval: Interval, founding: boolean) => {
    const choice = { plan_id: planId, currency, interval };
    const list = priceOf(all, { ...choice, founding: false });
    const less = founding ? priceOf(all, { ...choice, founding: true }) : null;
    return list === null ? null : { list, less, pays: less ?? list };
  };

  return plansOnSale(plans, type).flatMap((plan): PlanChoices[] => {
    const choiceBy = (interval: Interval): Choice | null => {
      const now = costs(plan.id, interval, offer.founding);
      if (!now) return null;
      const terms = { planId: plan.id, rank: plan.sort, interval };
      // At a renewal the founding price counts only if it is still kept by then.
      const kept = current !== null && (subscription?.founding_until ?? '') > dayOf(current.period.end);
      const later = costs(plan.id, interval, kept) ?? now;
      return {
        planId: plan.id,
        interval,
        price: formatPrice(now.list, currency),
        per: ` a ${interval}`,
        tax: place.country === 'IN' ? `+ ${GST_PERCENT}% GST` : null,
        founding: now.less === null ? null : foundingWords(now.less, interval, offer),
        ...what(input, plan, current, {
          now: { ...terms, priceMinor: now.pays },
          later: { ...terms, priceMinor: later.pays },
          founding: now.less !== null,
        }),
      };
    };
    const [month, year] = [choiceBy('month'), choiceBy('year')];
    if (!month && !year) return [];
    const [monthly, yearly] = [
      costs(plan.id, 'month', offer.founding),
      costs(plan.id, 'year', offer.founding),
    ];
    const total = monthly && taxOn(monthly.pays, place).total;
    return [
      {
        planId: plan.id,
        name: plan.name,
        blurb: plan.blurb,
        features: plan.features,
        month,
        year,
        byLink:
          total && yearly && collectionFor(currency, total) === 'link'
            ? {
                annual: `${formatPrice(yearly.pays, currency)} + GST, two months free, no monthly approvals`,
                monthly: `reminder ${REMINDER_DAYS} days before each renewal`,
                why: `${formatPrice(total, currency)} with GST is above the ₹15,000 auto-debit limit, so a monthly UPI or card mandate would need your approval every month.`,
              }
            : null,
      },
    ];
  });
}

function foundingWords(minor: number, interval: Interval, offer: BillingOfferRow): string {
  const { currency, founding_until: until, founding_left: left } = offer;
  return until
    ? `Your founding price ${foundingPrice(minor, interval, currency)}, kept until ${longDay(until)}`
    : foundingOffer(minor, interval, currency, left);
}

const foundingPrice = (minor: number, interval: Interval, currency: Currency): string =>
  `${formatPrice(minor, currency)}${interval === 'year' ? ' a year' : ''}`;

/** What an agency that is new here reads of it: "Founding price ₹5,999 for 24 months · 16 of 25 places left". */
export const foundingOffer = (minor: number, interval: Interval, currency: Currency, left: number): string =>
  `Founding price ${foundingPrice(minor, interval, currency)} for ${FOUNDING_MONTHS} months · ${left} of ${PLACES} places left`;

type What = Pick<Choice, 'does' | 'kind' | 'button' | 'title' | 'text' | 'after'>;

const notNow = (title: string, text: string, button = 'Not open now'): What => ({
  does: 'nothing',
  kind: null,
  button,
  title,
  text: [text],
  after: null,
});

/** What choosing a plan does, from what the workspace is on. */
function what(
  input: ChoicesInput,
  plan: PlanRow,
  current: PaidPlan | null,
  terms: { readonly now: Terms; readonly later: Terms; readonly founding: boolean },
): What {
  const { plans, offer, subscription, place, now } = input;
  const { currency } = offer;
  const { interval } = terms.now;
  const common = { buys: terms.now, currency, place, now };
  const after = (quote: CheckoutQuote) =>
    [
      renewalWords(quote, interval, currency),
      terms.founding ? `We write to you ${FOUNDING_NOTICE_DAYS} days before the founding price ends.` : null,
    ]
      .filter((part) => part !== null)
      .join(' ');

  if (!current) {
    const quote = quoteCheckout({ ...common, kind: 'subscribe', current });
    if (!quote.ok || !quote.charge) return notNow('Not for sale here.', '');
    return {
      does: 'pay',
      kind: 'subscribe',
      button: 'Continue to payment',
      title: 'Starts today.',
      text: [
        ...sum(quote.charge, currency),
        ` today, for ${periodWords(quote.period)}. New limits apply at once.`,
      ],
      after: after(quote),
    };
  }

  const fromName = nameOf(plans, current.terms.planId);
  const waits = subscription?.next_plan_id
    ? { planId: subscription.next_plan_id, interval: subscription.next_interval }
    : null;
  const renewsOn = longDay(dayOf(current.period.end));
  const when = changeWhen(current.terms, terms.now);
  if (when === 'same') {
    const back = waits && (waits.planId !== plan.id || waits.interval !== interval);
    if (!back) return { ...notNow('', '', 'Current plan'), text: [] };
    return {
      does: 'save',
      kind: null,
      button: `Stay on ${plan.name}`,
      title: `Nothing changes on ${renewsOn}.`,
      text: [`The move to ${nameOf(plans, waits.planId)} is taken back.`],
      after: null,
    };
  }
  if (current.paidUntil > current.period.end)
    return notNow(
      'The next period is paid for already.',
      `The plan can change once that period has begun, on ${renewsOn}.`,
    );
  if (waits && waits.planId === plan.id && waits.interval === interval)
    return notNow(`Already chosen: it starts on ${renewsOn}.`, '', 'Already chosen');

  if (when === 'renewal')
    return {
      does: 'save',
      kind: null,
      button: `Switch to ${plan.name}`,
      title: `${terms.now.rank < current.terms.rank ? 'Downgrades take' : 'This change takes'} effect at renewal on ${renewsOn}.`,
      text: [
        fits(input, plan),
        ` From then it costs `,
        ...sum(taxOn(terms.later.priceMinor, place), currency),
        ` a ${interval}.`,
      ],
      after: null,
    };

  if (current.paidUntil < current.period.end || subscription?.status === 'past_due')
    return notNow(
      'The renewal comes first.',
      `Once ${fromName} is paid for, a bigger plan starts at once and you pay the difference.`,
    );
  const quote = quoteCheckout({ ...common, kind: 'upgrade', current });
  if (!quote.ok)
    return notNow('This plan renews within minutes.', 'The plan can change once the new period has begun.');
  return {
    does: 'pay',
    kind: 'upgrade',
    button: plan.id === current.terms.planId ? 'Switch to paying by the year' : `Switch to ${plan.name}`,
    title: quote.creditMinor === null ? 'Upgrade now, prorated.' : 'A year from today.',
    text: [
      ...upgradeSum(quote, current.terms, terms.now, { fromName, name: plan.name, currency }),
      ...(plan.id === current.terms.planId ? [] : [' New limits apply at once.']),
    ],
    after: after(quote),
  };
}

/** "₹9,999.00 + ₹1,799.82 GST = ₹11,798.82"; an export has no tax to add. */
function sum(charge: Taxed, currency: Currency): Words {
  const total = strong(formatMoney(charge.total, currency));
  if (charge.treatment === 'export_lut') return [total];
  return [`${formatMoney(charge.net, currency)} + ${formatMoney(taxIn(charge), currency)} GST = `, total];
}

/** The sum of section 4.7: "Day 18 of 30: 12 ÷ 30 × (₹24,999 − ₹9,999) = ₹6,000.00 + ₹1,080.00 GST = …". */
function upgradeSum(
  { charge, left, days, creditMinor, period }: CheckoutQuote,
  from: Terms,
  to: Terms,
  {
    fromName,
    name,
    currency,
  }: { readonly fromName: string; readonly name: string; readonly currency: Currency },
): Words {
  const price = (minor: number) => formatPrice(minor, currency);
  if (!charge) return ['Nothing is left to charge for this period.'];
  const net = strong(formatMoney(charge.net, currency));
  const taxed: Words =
    charge.treatment === 'export_lut'
      ? [net]
      : [
          net,
          ` + ${formatMoney(taxIn(charge), currency)} GST = `,
          strong(formatMoney(charge.total, currency)),
        ];
  if (creditMinor === null)
    return [
      `Day ${days! - left!} of ${days}: ${left} ÷ ${days} × (${price(to.priceMinor)} − ${price(from.priceMinor)}) = `,
      ...taxed,
      ' today.',
    ];
  return [
    `${name} for ${periodWords(period)}: ${price(to.priceMinor)} less ${formatMoney(creditMinor, currency)} for the days left on ${fromName} = `,
    ...taxed,
    ' today.',
  ];
}

/** How the periods after this one are paid (sections 4.3 and 4.6). */
export function renewalWords(
  { renewsMinor, collection }: Pick<CheckoutQuote, 'renewsMinor' | 'collection'>,
  interval: Interval,
  currency: Currency,
): string {
  if (collection === 'link' || renewsMinor === null)
    return `Each renewal is paid by a link, which comes ${LINK_AHEAD_DAYS[interval]} days before it, with a reminder ${REMINDER_DAYS} days before. Nothing is taken by itself.`;
  const by = currency === 'INR' ? 'the card, UPI AutoPay or e-mandate' : 'the card';
  return `After that ${formatMoney(renewsMinor, currency)} a ${interval}, charged by itself with ${by} you choose on Razorpay’s page. You can cancel any time.`;
}

/** What a smaller plan means for what the workspace has now (F8-13). */
function fits({ used, type }: ChoicesInput, plan: PlanRow): string {
  const over = (count: number, limit: number | null) => (limit === null ? 0 : Math.max(0, count - limit));
  const prompts = over(used.prompts, plan.prompts_limit);
  const daily = over(used.daily_prompts, plan.daily_prompts_limit);
  const projects = over(used.projects, plan.projects_limit);
  const parts = [
    prompts > 0
      ? `You track ${used.prompts} prompts; ${plan.name} allows ${plan.prompts_limit}. The lowest-priority ${prompts} will pause, and their history is kept.`
      : null,
    daily > 0 ? `${daily} daily ${daily === 1 ? 'prompt becomes' : 'prompts become'} weekly.` : null,
    projects > 0
      ? `You have ${used.projects} ${type === 'agency' ? 'client projects' : 'projects'}; ${plan.name} allows ${plan.projects_limit}. They stay, and new ones wait until there is room.`
      : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(' ') : 'Your current usage fits the new plan.';
}
