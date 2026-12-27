import { plural } from '@cq/audit';
import {
  addDays,
  daysBetween,
  formatMoney,
  FOUNDING_PLACES,
  longDay,
  quoteUpgrade,
  startOfDay,
  taxOn,
  type CheckoutKind,
  type Currency,
  type Day,
  type NoticeKind,
  type Taxed,
  type TaxPlace,
  type Terms,
} from '@cq/billing';
import type { Db } from '@cq/db/pipeline';
import type { Bill, ScenarioState } from './billing-state';
import type { PlanDay } from './plan-days';

/*
 * What a founder goes through with `pnpm billing:scenario` (step 15, testing instructions 2 to 4): the
 * customers, and for each the steps of a plan's life with what is looked at after each. How they are gone
 * through is in `./billing`.
 */

export const SCENARIOS = ['inr', 'usd', 'gbp', 'late'] as const;
export type Scenario = (typeof SCENARIOS)[number];

/** What each goes through, as the command says it before anything is written. */
export const SCENARIO_WORDS: Readonly<Record<Scenario, string>> = {
  inr: 'An agency in India takes Agency Starter, renews, upgrades, pays Agency Growth by a link, downgrades and cancels',
  usd: 'An agency in the US takes Agency Starter in dollars, renews, reaches the end of its founding price, upgrades and cancels',
  gbp: 'An agency in the UK takes Agency Starter in pounds, renews, reaches the end of its founding price, upgrades and cancels',
  late: 'An agency in India takes Agency Starter, and its card is refused at the renewal, up to the deletion of its data',
};

interface Customer {
  /** The name of the founder's workspace that plays it. */
  readonly workspace: string;
  readonly country: 'IN' | 'US' | 'GB';
  readonly currency: Currency;
  readonly legalName: string;
  /** Null in India, where it depends on the state: see `OFFICES`. */
  readonly address: string | null;
  /** From Razorpay's published list; it works in Test Mode alone. */
  readonly card: string;
}

const CARD_OF_INDIA = '4718 6091 0820 4366';
const CARD_FROM_ABROAD = '5104 0155 5555 5558';

export const CUSTOMERS: Readonly<Record<Scenario, Customer>> = {
  inr: {
    workspace: 'Billing scenario INR',
    country: 'IN',
    currency: 'INR',
    legalName: 'Northlight Digital LLP',
    address: null,
    card: CARD_OF_INDIA,
  },
  usd: {
    workspace: 'Billing scenario USD',
    country: 'US',
    currency: 'USD',
    legalName: 'Juniper Lane Agency LLC',
    address: '200 Example Street\nAustin, TX 78701',
    card: CARD_FROM_ABROAD,
  },
  gbp: {
    workspace: 'Billing scenario GBP',
    country: 'GB',
    currency: 'GBP',
    legalName: 'Kettle & Key Agency Ltd',
    address: '12 Wharf Street\nBristol BS1 4RN',
    card: CARD_FROM_ABROAD,
  },
  late: {
    workspace: 'Billing scenario late payment',
    country: 'IN',
    currency: 'INR',
    legalName: 'Northlight Digital LLP',
    address: null,
    card: CARD_OF_INDIA,
  },
};

/** The customer in India has an office in two states, so one of them is not ours, whichever ours is. */
const OFFICES: Readonly<Record<string, { readonly address: string; readonly gstin: string | null }>> = {
  '27': { address: '4 Example Lane\nPune 411045', gstin: '27AAKFN4821M1ZV' },
  '09': { address: '12 Example Road\nLucknow 226010', gstin: '09AAKFN4821M1ZT' },
};
const ANY_OFFICE = { address: '7 Example Street', gstin: null };

export const STARTER = 'starter';
export const GROWTH = 'growth';

/** The founder's workspace for a scenario, and what its charges are worked out on. */
export interface ScenarioRun {
  readonly scenario: Scenario;
  readonly workspaceId: string;
  readonly ownerId: string;
  /** The state that our company is registered in. */
  readonly sellerState: string;
  /** The price of a month before tax, by plan: the founding price and the list price. */
  readonly prices: Readonly<Record<string, { readonly founding: number | null; readonly list: number }>>;
}

/** `ok` and `wrong` are what was looked at; a `note` is for the founder to know. */
export interface Finding {
  readonly is: 'ok' | 'wrong' | 'note';
  readonly text: string;
}
export const found = (right: boolean, text: string): Finding => ({ is: right ? 'ok' : 'wrong', text });
export const note = (text: string): Finding => ({ is: 'note', text });

export interface Step {
  readonly title: string;
  /** Whether it is part of this run: a founding price can only end where there is one. */
  readonly applies?: (state: ScenarioState) => boolean;
  /** What is set up for it by hand, as the workspace's Owner. Doing it again changes nothing. */
  readonly first?: (tx: Db, run: ScenarioRun) => Promise<unknown>;
  /** The day it plays on. */
  readonly day?: PlanDay;
  /** The worker has caught up with that day, so there is something to do. */
  readonly ready?: (state: ScenarioState) => boolean;
  /** What the founder does. Without it the worker does everything. */
  readonly todo?: (state: ScenarioState, run: ScenarioRun, now: Date) => readonly string[];
  /** Stays true from then on, so a step that was done is not done again. */
  readonly done: (state: ScenarioState) => boolean;
  readonly findings: (state: ScenarioState, run: ScenarioRun) => readonly Finding[];
}

// How it stands ---------------------------------------------------------------------------------------

const billsOf = (state: ScenarioState, kind: CheckoutKind): Bill[] =>
  state.bills.filter((bill) => bill.kind === kind);
/** So many payments of a kind came in, and every invoice so far is written and printed. */
const paid =
  (kind: CheckoutKind, times: number) =>
  (state: ScenarioState): boolean =>
    billsOf(state, kind).length >= times && state.bills.every((bill) => bill.printed);
const emailed = (state: ScenarioState, kind: NoticeKind, times = 1): boolean =>
  (state.emails[kind] ?? 0) >= times;
const happened = (state: ScenarioState, action: string): boolean => (state.did[action] ?? 0) > 0;
const chargesNothing = ({ mandates }: ScenarioState): boolean => mandates.live + mandates.ending === 0;
/** The period it is in is the last one that is paid for. */
const inPaidPeriod = ({ plan }: ScenarioState): boolean => plan !== null && plan.paid_until === plan.end;
/** The next period has begun, and the bank is to be asked for its money. */
const isDue = ({ plan }: ScenarioState): boolean => plan !== null && plan.paid_until === plan.start;
const isAsked = ({ page }: ScenarioState): boolean => page?.kind === 'renewal' && page.state === 'open';
const isFounding = (state: ScenarioState): boolean => billsOf(state, 'subscribe')[0]?.founding ?? true;
const dayWords = (day: Day | null | undefined): string => (day ? longDay(day) : 'no day');
/** The last day of the period it is in. */
const lastDay = ({ plan }: ScenarioState): string => dayWords(plan && addDays(plan.end, -1));

// What it costs ---------------------------------------------------------------------------------------

/** Where the customer's office is: in another state than ours at first, and in ours from the upgrade on. */
type Office = 'elsewhere' | 'with_us';
const officeState = (ours: string, office: Office): string =>
  office === 'with_us' ? ours : ours === '27' ? '09' : '27';

const placeOf = ({ scenario, sellerState }: ScenarioRun, office: Office): TaxPlace => {
  const { country } = CUSTOMERS[scenario];
  return { sellerState, country, state: country === 'IN' ? officeState(sellerState, office) : null };
};

/** Whom its invoices are made out to, as the Owner enters it on the billing page. */
export async function saveDetails(tx: Db, run: ScenarioRun, office: Office): Promise<void> {
  const { legalName, address, country } = CUSTOMERS[run.scenario];
  const state = officeState(run.sellerState, office);
  const at = address === null ? (OFFICES[state] ?? ANY_OFFICE) : { address, gstin: null };
  await tx`
    select public.save_billing_details(${run.workspaceId}, ${legalName}, ${at.address},
                                       ${country === 'IN' ? state : null}, ${at.gstin})`;
}

const priceOf = ({ prices }: ScenarioRun, planId: string, founding: boolean): number => {
  const price = prices[planId];
  if (!price) throw new Error(`There is no price for the plan ${planId}.`);
  return founding && price.founding !== null ? price.founding : price.list;
};
const monthly = (run: ScenarioRun, planId: string, founding: boolean): Terms => ({
  planId,
  rank: planId === GROWTH ? 1 : 0,
  interval: 'month',
  priceMinor: priceOf(run, planId, founding),
});

/** "₹5,999.00 + IGST ₹1,079.82 = ₹7,078.82"; an export carries no tax. */
export function sumWords(taxed: Omit<Taxed, 'treatment'>, currency: Currency): string {
  const taxes = (['cgst', 'sgst', 'igst'] as const)
    .filter((tax) => taxed[tax] > 0)
    .map((tax) => ` + ${tax.toUpperCase()} ${formatMoney(taxed[tax], currency)}`);
  const total = formatMoney(taxed.total, currency);
  return taxes.length === 0
    ? `${total}, no tax`
    : `${formatMoney(taxed.net, currency)}${taxes.join('')} = ${total}`;
}

/** Sets a charge and its tax beside what the requirements say they are. */
function charged(run: ScenarioRun, bill: Bill | undefined, planId: string, office: Office): Finding {
  if (!bill) return found(false, 'The payment is not in our books.');
  const { kind, founding, currency, period_start: start, period_end: end, quoted_at: at } = bill;
  const to = monthly(run, planId, founding);
  const net =
    kind === 'upgrade' && at
      ? quoteUpgrade(monthly(run, STARTER, founding), to, { start, end }, at).netMinor
      : to.priceMinor;
  const due = taxOn(net, placeOf(run, office));
  const right =
    bill.plan_id === planId &&
    bill.treatment === due.treatment &&
    (['net', 'cgst', 'sgst', 'igst', 'total'] as const).every((part) => bill[part] === due[part]);
  const words = `${sumWords(bill, currency)}. ${bill.method}, invoice ${bill.invoice ?? 'not written'}.`;
  return found(right, right ? words : `${words} It should be ${sumWords(due, currency)}.`);
}

/** The founding price is for the first 25 agencies, and is kept for 24 months (F8-11). */
function foundingKept({ workspace, plan }: ScenarioState): Finding {
  if (!plan?.founding || !plan.founding_until)
    return note('The founding places are all taken, so it pays the list price.');
  const place = workspace?.founding_place ?? null;
  // The run moves both dates together, so the days between them stay: 24 months, with a 29 February or not.
  const kept = daysBetween(plan.started, plan.founding_until);
  return found(
    place !== null && (kept === 730 || kept === 731),
    `Founding place ${place ?? 'none'} of ${FOUNDING_PLACES}, with the price kept until ${longDay(plan.founding_until)}.`,
  );
}

const toOwner = (state: ScenarioState, kind: NoticeKind, what: string, times = 1): Finding =>
  found(emailed(state, kind, times), `Email to the Owner: ${what}.`);

/** Without Razorpay's messages everything works too, only later, so it has to be looked at. */
export function heard({ messages }: ScenarioState): Finding {
  const { came, left } = messages;
  if (came === 0)
    return found(
      false,
      'None of Razorpay’s messages reached us, so the payments were found by looking. Check the webhook’s address, its secret and its events.',
    );
  return found(
    left === 0,
    `${plural(came, 'message')} of Razorpay’s came, ${left === 0 ? 'and all were acted on' : `and ${left} not acted on`}.`,
  );
}

// The steps -------------------------------------------------------------------------------------------

const payWords = ({ scenario }: ScenarioRun): string =>
  `Pay with the test card ${CUSTOMERS[scenario].card}, any CVV and any month to come. Where the bank asks for a password enter 1234, or press Success.`;

const inDashboard = ({ plan }: ScenarioState, result: string): readonly string[] => [
  `In Razorpay’s Dashboard, in Test Mode, open Subscriptions and there ${plan?.mandate ?? 'the newest one'}.`,
  `Press “Charge this now” and choose “${result}”.`,
];

const SUBSCRIBE: Step = {
  title: 'Subscribe to Agency Starter by the month, with a card',
  todo: (_, run) => [
    'Pick Agency Starter under Monthly and press “Continue to payment”, then the button that leads to Razorpay’s page.',
    payWords(run),
  ],
  done: paid('subscribe', 1),
  findings: (state, run) => [
    charged(run, billsOf(state, 'subscribe')[0], STARTER, 'elsewhere'),
    foundingKept(state),
  ],
};

const RENEW: Step = {
  title: 'The plan renews, and the saved card is charged',
  day: { is: 'renewal', n: 0 },
  ready: isDue,
  todo: (state) => inDashboard(state, 'Charge as Success'),
  done: paid('renewal', 1),
  findings: (state, run) => [charged(run, billsOf(state, 'renewal')[0], STARTER, 'elsewhere')],
};

/** "It is day 10 of 31, so 21 days at the difference in price: ₹6,096.77 + CGST … = …". */
function upgradeWords({ plan }: ScenarioState, run: ScenarioRun, now: Date): string {
  if (!plan) throw new Error('An upgrade needs a plan to start from.');
  const { day, days, left, netMinor } = quoteUpgrade(
    monthly(run, STARTER, plan.founding),
    monthly(run, GROWTH, plan.founding),
    { start: startOfDay(plan.start), end: startOfDay(plan.end) },
    now,
  );
  const sum = sumWords(taxOn(netMinor, placeOf(run, 'with_us')), CUSTOMERS[run.scenario].currency);
  return `It is day ${day} of ${days}, so it asks for ${plural(left, 'day')} at the difference in price: ${sum}.`;
}

const UPGRADE: Step = {
  title: 'Upgrade to Agency Growth on day 10',
  first: (tx, run) => saveDetails(tx, run, 'with_us'),
  day: { is: 'day', n: 10 },
  ready: inPaidPeriod,
  todo: (state, run, now) => [
    ...(CUSTOMERS[run.scenario].country === 'IN'
      ? [
          'The customer has moved to our own state, so from here on its invoices carry CGST and SGST.',
          'Press “Change plan” and pick Agency Growth. “Annual prepay” is chosen for you: pick “Monthly invoice with a payment link” instead.',
        ]
      : ['Press “Change plan” and pick Agency Growth under Monthly.']),
    upgradeWords(state, run, now),
    'Press “Switch to Agency Growth”, then the button that leads to Razorpay’s page.',
    payWords(run),
  ],
  done: (state) => paid('upgrade', 1)(state) && state.mandates.ending === 0,
  findings: (state, run) => [
    charged(run, billsOf(state, 'upgrade')[0], GROWTH, 'with_us'),
    CUSTOMERS[run.scenario].currency === 'INR'
      ? found(chargesNothing(state), 'The old card mandate is stopped. The renewals come by a link.')
      : found(state.mandates.live === 1, 'The old card mandate is stopped, and a new one pays the renewals.'),
  ],
};

const CANCEL: Step = {
  title: 'Cancel the plan and download the data',
  todo: () => [
    'Press “Cancel plan”. It says until when you keep access. Press “Export data” there, and then “Cancel at period end”.',
    'Download the file when it is ready, under “Your data”. It holds metrics, prompts, fixes and reports and no raw answers; this workspace has none of them, so its lists are empty.',
  ],
  done: (state) => happened(state, 'subscription.cancelled') && state.copy !== null,
  findings: (state) => [
    found(state.plan !== null, `Access until ${lastDay(state)}, and nothing more is charged.`),
    found(state.copy !== null, `The copy of its data is ready, ${plural(state.copy ?? 0, 'byte')}.`),
  ],
};

const END: Step = {
  title: 'The last day that is paid for is over',
  day: { is: 'renewal', n: 0 },
  done: (state) => state.plan?.status === 'cancelled' && emailed(state, 'ended') && chargesNothing(state),
  findings: (state) => [
    found(
      Boolean(state.plan?.closes),
      `The plan has ended, and its data is kept until ${dayWords(state.plan?.closes)}.`,
    ),
    toOwner(state, 'ended', 'the plan has ended'),
    found(chargesNothing(state), 'Razorpay has no mandate left to charge.'),
  ],
};

const IN_RUPEES: readonly Step[] = [
  SUBSCRIBE,
  RENEW,
  UPGRADE,
  {
    title: 'A week before Agency Growth renews: its payment link',
    day: { is: 'renewal', n: 7 },
    done: (state) => emailed(state, 'renewal'),
    findings: (state) => [toOwner(state, 'renewal', 'the renewal, with its payment link')],
  },
  {
    title: 'Three days before: the reminder',
    day: { is: 'renewal', n: 3 },
    ready: (state) => emailed(state, 'reminder'),
    todo: (_, run) => ['Open the link in the reminder, or the one on the billing page.', payWords(run)],
    done: paid('renewal', 2),
    findings: (state, run) => [
      toOwner(state, 'reminder', 'the renewal is not paid yet'),
      charged(run, billsOf(state, 'renewal')[1], GROWTH, 'with_us'),
    ],
  },
  {
    title: 'The renewal: choose Agency Starter from the next one on',
    day: { is: 'renewal', n: 0 },
    ready: inPaidPeriod,
    todo: () => [
      'Press “Change plan”, pick Agency Starter under Monthly and press “Switch to Agency Starter”. Nothing is charged: a downgrade waits for the renewal.',
    ],
    done: (state) => happened(state, 'subscription.change_scheduled'),
    findings: (state) => [
      found(
        state.plan?.name === 'Agency Growth',
        `The plan stays ${state.plan?.name ?? 'none'} until ${lastDay(state)}.`,
      ),
    ],
  },
  {
    title: 'A week before that renewal: pay Agency Starter, by UPI AutoPay if you can',
    day: { is: 'renewal', n: 7 },
    ready: (state) => isAsked(state) && emailed(state, 'renewal', 2),
    todo: (_, run) => [
      'Open the page from the new email, or from the billing page. If it offers UPI, pick that and enter success@razorpay: this approves UPI AutoPay for the renewals after it.',
      `If it does not, this account’s Test Mode has no UPI AutoPay. ${payWords(run)}`,
    ],
    done: paid('renewal', 3),
    findings: (state, run) => {
      const bill = billsOf(state, 'renewal')[2];
      return [
        charged(run, bill, STARTER, 'with_us'),
        bill?.method.startsWith('UPI')
          ? found(state.mandates.live === 1, 'UPI AutoPay pays the renewals from now on.')
          : note('It was not paid by UPI, so UPI AutoPay has to be tried with a real payment.'),
      ];
    },
  },
  {
    title: 'That renewal: the smaller plan begins',
    day: { is: 'renewal', n: 0 },
    done: (state) => happened(state, 'subscription.changed'),
    findings: ({ plan }) => [
      found(plan?.name === 'Agency Starter', `The plan is ${plan?.name ?? 'none'} now.`),
    ],
  },
  CANCEL,
  END,
];

/** Has the founding price end with the period that is paid for, as if it had been kept for 24 months. */
const endFounding = (tx: Db, { workspaceId }: ScenarioRun) => tx`
  with ends as (
    update public.subscriptions s set founding_until = private.billing_day(s.period_end)
    where s.workspace_id = ${workspaceId} and s.founding
    returning s.founding_until)
  update public.founding_places f set locked_until = ends.founding_until
  from ends where f.workspace_id = ${workspaceId}`;

const ABROAD: readonly Step[] = [
  SUBSCRIBE,
  RENEW,
  {
    title: 'A month before the 24 months of the founding price are over: the notice',
    applies: isFounding,
    first: endFounding,
    day: { is: 'renewal', n: 30 },
    done: (state) => emailed(state, 'founding'),
    findings: (state) => [toOwner(state, 'founding', 'the founding price ends')],
  },
  {
    title: 'Three days before: the first renewal at the list price',
    applies: isFounding,
    day: { is: 'renewal', n: 3 },
    ready: (state) => isAsked(state) && emailed(state, 'renewal'),
    todo: (_, run) => [
      'The card was approved for the old price, so this renewal is paid on a page. Open it from the email, or from the billing page.',
      payWords(run),
    ],
    done: (state) => paid('renewal', 2)(state) && state.mandates.ending === 0,
    findings: (state, run) => {
      const bill = billsOf(state, 'renewal')[1];
      return [
        charged(run, bill, STARTER, 'elsewhere'),
        found(bill?.founding === false, 'That is the list price.'),
      ];
    },
  },
  UPGRADE,
  CANCEL,
  END,
];

const overdue = (n: number, times: number): Step => ({
  title: `Day ${n}: email ${times} of 3`,
  day: { is: 'overdue', n },
  done: (state) => emailed(state, 'overdue', times),
  findings: (state) => [toOwner(state, 'overdue', `the renewal is not paid, ${times} of 3`, times)],
});

const LATE: readonly Step[] = [
  SUBSCRIBE,
  {
    title: 'The plan renews, and the bank refuses the card',
    day: { is: 'renewal', n: 0 },
    ready: isDue,
    todo: (state) => inDashboard(state, 'Charge as Failure'),
    done: (state) => happened(state, 'subscription.payment_failed'),
    findings: (state) => [
      found(state.plan?.status === 'past_due', 'The payment is overdue, and tracking goes on for a week.'),
      heard(state),
    ],
  },
  overdue(1, 1),
  overdue(3, 2),
  overdue(7, 3),
  {
    title: 'Day 8: tracking pauses',
    day: { is: 'overdue', n: 8 },
    done: (state) => state.plan?.status === 'paused' && emailed(state, 'paused') && chargesNothing(state),
    findings: (state) => [
      found(
        Boolean(state.plan?.closes),
        `Tracking is paused, and the data is kept until ${dayWords(state.plan?.closes)}.`,
      ),
      toOwner(state, 'paused', 'tracking is paused'),
      found(chargesNothing(state), 'Razorpay has no mandate left to charge.'),
    ],
  },
  {
    title: 'A week before the data is deleted: the last email',
    day: { is: 'closing', n: 7 },
    done: (state) => emailed(state, 'closing'),
    findings: (state) => [toOwner(state, 'closing', 'the data is deleted in a week')],
  },
  {
    title: '30 days after the pause: the workspace is deleted',
    day: { is: 'closing', n: 0 },
    done: ({ workspace }) => workspace === null,
    findings: ({ bills }) => [
      found(true, 'The workspace is gone, with everything in it.'),
      found(
        bills.length === 1 && bills.every((bill) => bill.printed),
        'Its payment and its invoice stay in our books.',
      ),
    ],
  },
];

export const STEPS: Readonly<Record<Scenario, readonly Step[]>> = {
  inr: IN_RUPEES,
  usd: ABROAD,
  gbp: ABROAD,
  late: LATE,
};
