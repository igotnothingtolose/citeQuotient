import { addDays, dayOf, startOfDay, type CheckoutKind, type Day, type Interval } from '@cq/billing';
import { MemoryRawStore } from '@cq/adapters';
import { createUser, createWorkspace, openPayments, type Tx } from '@cq/db/testing';
import type { PaymentEvent } from '@cq/payments';
import { fakeProvider } from '@cq/payments/fake';
import type { EmailMessage, SendOutcome } from '@cq/emails/transport';
import {
  billingBooksJob,
  billingClockJob,
  billingClosingJob,
  billingExportsJob,
  billingJob,
  billingNoticesJob,
  billingPapersJob,
} from '../src/billing/billing';
import type { BillingDeps } from '../src/billing/deps';
import { followPaymentEvent } from '../src/billing/events';
import { reconcileBilling } from '../src/billing/reconcile';
import { mailer } from '../src/reports/mailer';

/*
 * An agency that may pay and the worker that serves it, with the real database and a payment provider in
 * memory (step 15). The test is the customer, their bank and the clock.
 */

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
const quiet = { info: () => undefined, warn: () => undefined };

/** The first day of the requirements' example: 21 Nov 2026, late in the morning in India. */
export const FIRST_DAY = new Date('2026-11-21T06:00:00Z');
/** Its 18th day of 30. */
export const DAY_18 = new Date('2026-12-08T06:00:00Z');
/** The billing day it renews on. */
export const RENEWAL = startOfDay('2026-12-21');

export interface Checkout {
  readonly id: string;
  readonly kind: string;
  readonly state: string;
  readonly problem: string | null;
  readonly error: string | null;
  readonly collection: string | null;
  readonly total: number | null;
  readonly renews: number | null;
  readonly period_start: Date;
  readonly period_end: Date;
  readonly description: string;
  readonly mandate_id: string | null;
  readonly link_id: string | null;
  readonly mandate_state: string | null;
  readonly url: string | null;
  readonly expires_at: Date;
  readonly attempts: number;
}

/** An agency on its trial that may pay, and the worker that serves it. */
export async function start(tx: Tx, { country = 'IN', clock = FIRST_DAY, keys = true } = {}) {
  const owner = await createUser(tx, 'priya', { confirmed: true });
  const { id: workspaceId } = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'trial');
  await tx`update public.workspaces
           set billing_country = ${country}, plan_ends_at = plan_started_at + interval '14 days'
           where id = ${workspaceId}`;
  await openPayments(tx, workspaceId, clock);

  let now = clock;
  const provider = fakeProvider(() => now);
  const told: { subject: string; message: string }[] = [];
  /** Our storage, and the pages the PDF service was asked for. */
  const store = new MemoryRawStore();
  const printed: string[] = [];
  /** What the PDF service answers; a test can have it fail. */
  const printer = { print: (path: string) => Promise.resolve(new TextEncoder().encode(`%PDF-${path}`)) };
  /** The emails to this Owner that the mail service took, by the key each was sent with. */
  const emails: (EmailMessage & { readonly key: string })[] = [];
  /** What the mail service answers; a test can have it refuse, or be away. */
  const post = { answer: { ok: true, id: null } as SendOutcome };
  /** The boxes whose Slack tokens were given up. */
  const slackGivenUp: string[] = [];
  const deps: BillingDeps = {
    db: tx,
    provider: keys ? provider : null,
    appUrl: 'https://app.example.com',
    files: store,
    print: (path) => {
      printed.push(path);
      return printer.print(path);
    },
    mail: mailer(
      (message, key) => {
        if (post.answer.ok && message.to === owner.email) emails.push({ ...message, key });
        return Promise.resolve(post.answer);
      },
      () => now,
    ),
    giveUpSlack: (tokenBox) => Promise.resolve(slackGivenUp.push(tokenBox) > 0),
    product: { name: 'CiteQuotient' },
    notify: ({ subject, message }) => told.push({ subject, message }),
    now: () => now,
    log: quiet,
  };
  const look = billingJob(deps);
  const tick = billingClockJob(deps);
  const papers = billingPapersJob(deps);
  const notices = billingNoticesJob(deps);
  const closing = billingClosingJob(deps);
  const exports = billingExportsJob(deps);
  const books = billingBooksJob(deps);
  /** The worker's two jobs, one after the other, until neither has anything left to do. */
  const work = async () => {
    for (let round = 0; round < 6; round += 1) {
      const { steps } = await tick();
      const { opened, used, refunded, stopped } = await look();
      if (steps + opened + used + refunded + stopped === 0) return;
      now = new Date(now.getTime() + MINUTE_MS);
    }
    throw new Error('the worker does not come to rest');
  };

  const read = async (id: string) => {
    const [row] = await tx<Checkout[]>`
      select id, kind, state, problem, error, collection, total_minor::float8 as total, renews_minor::float8 as renews,
             period_start, period_end, description, mandate_id, link_id, mandate_state, url, expires_at,
             attempts::int as attempts
      from public.checkouts where id = ${id}`;
    return row!;
  };
  /** Files what the web app would, and lets the worker open its page. */
  const ask = async (
    kind: CheckoutKind,
    plan: string,
    interval: Interval,
    { founding = false, byUs = false } = {},
  ) => {
    const [row] = await tx<{ id: string }[]>`
      insert into public.checkouts (workspace_id, kind, plan_id, interval, founding, currency, requested_by,
                                    requested_at)
      values (${workspaceId}, ${kind}, ${plan}, ${interval}, ${founding}, ${country === 'IN' ? 'INR' : 'USD'},
              ${byUs ? null : owner.id}, ${now})
      returning id`;
    await look();
    return read(row!.id);
  };
  const atProvider = ({ mandate_id, link_id }: Checkout) => mandate_id ?? link_id!;
  /** The customer uses a page, and the worker notices. */
  const pay = async (page: Checkout, method?: string) => {
    const payment = provider.pay(atProvider(page), now, method);
    now = new Date(now.getTime() + MINUTE_MS);
    await look();
    return payment;
  };
  const plan = async () => {
    const [row] = await tx`
      select s.plan_id, s.status, s.interval, s.price_minor::float8 as price, s.founding,
             s.founding_until::text as founding_until, s.period_start, s.period_end, s.paid_until,
             s.collection, s.provider, s.provider_subscription_id as mandate, s.method_label as method,
             s.next_plan_id as next, s.next_price_minor::float8 as next_price, s.past_due_since, s.paused_at,
             s.closes_at, w.plan_id as shown, w.plan_ends_at
      from public.subscriptions s join public.workspaces w on w.id = s.workspace_id
      where s.workspace_id = ${workspaceId}`;
    return row!;
  };
  const payments = async () => [
    ...(await tx<
      {
        id: string;
        applied: boolean;
        kind: string;
        description: string;
        total: number;
        tax: number[];
        method: string;
        fee: number | null;
      }[]
    >`
      select provider_payment_id as id, applied, kind, description, total_minor::float8 as total,
             array[cgst_minor, sgst_minor, igst_minor]::float8[] as tax, method_label as method,
             fee_minor::float8 as fee
      from public.payments where workspace_id = ${workspaceId} order by paid_at, id`),
  ];
  const log = async () =>
    [
      ...(await tx<{ action: string; actor_id: string | null }[]>`
      select action, actor_id from public.audit_log
      where workspace_id = ${workspaceId} and action like 'subscription.%' order by id`),
    ].map(
      ({ action, actor_id }) => `${action.slice('subscription.'.length)}${actor_id ? '' : ' (by itself)'}`,
    );
  const event = (over: Partial<PaymentEvent>): PaymentEvent => ({
    id: `evt_${workspaceId.slice(0, 8)}`,
    type: 'subscription.charged',
    at: now.toISOString(),
    mandateId: null,
    linkId: null,
    paymentId: null,
    refundId: null,
    ...over,
  });

  return {
    owner,
    workspaceId,
    provider,
    told,
    deps,
    /** What is in our storage. */
    files: store.files,
    store,
    printed,
    printer,
    emails,
    post,
    slackGivenUp,
    look,
    /** Writes and prints the invoices of what was paid, and the credit notes of what was given back. */
    papers,
    /** Sends the emails about plans that are due. */
    notices,
    /** Deletes the workspaces whose day has come. */
    closing,
    /** Makes the copies of their data that Owners asked for. */
    exports,
    /** Makes the books of the months that are over. */
    books,
    read,
    ask,
    pay,
    plan,
    payments,
    log,
    event,
    atProvider,
    hear: (over: Partial<PaymentEvent>) => followPaymentEvent(deps, event(over)),
    at: (date: Date) => {
      now = date;
    },
    /** What time does to the plans, once: the job that runs every minute. */
    tick,
    work,
    /** Some time passes, and the worker does its work. */
    later: async (ms: number) => {
      now = new Date(now.getTime() + ms);
      await work();
    },
    /** Lets days pass, with the worker at work a few minutes after each midnight in India. */
    until: async (day: Day, each?: (day: Day) => unknown) => {
      for (let next = addDays(dayOf(now), 1); next <= day; next = addDays(next, 1)) {
        now = new Date(startOfDay(next).getTime() + 5 * MINUTE_MS);
        await work();
        await each?.(next);
      }
    },
    /**
     * Lets days pass as `until` does, and gives what came by email on each: "12-22: Your renewal of …". The
     * worker looks a few minutes after midnight in India, and again at ten in the morning.
     */
    inbox: async (day: Day): Promise<string[]> => {
      const lines: string[] = [];
      for (let next = addDays(dayOf(now), 1); next <= day; next = addDays(next, 1)) {
        for (const minutes of [5, 10 * 60]) {
          now = new Date(startOfDay(next).getTime() + minutes * MINUTE_MS);
          await work();
          const before = emails.length;
          await notices();
          lines.push(...emails.slice(before).map(({ subject }) => `${next.slice(5)}: ${subject}`));
        }
      }
      return lines;
    },
    reconcile: () => reconcileBilling(deps),
    /** The page that is open, if one is. */
    openPage: async () => {
      const [row] = await tx<{ id: string }[]>`
        select id from public.checkouts where workspace_id = ${workspaceId} and state = 'open'`;
      return row ? read(row.id) : null;
    },
    /** A paid plan from the clock's first day, with a live mandate when its price allows one. */
    subscribed: async (plan = 'starter', interval: Interval = 'month', { founding = false } = {}) => {
      now = clock;
      const page = await ask('subscribe', plan, interval, { founding });
      await pay(page);
      return read(page.id);
    },
  };
}
