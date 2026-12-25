import {
  nextStep,
  taxOn,
  type BillingStep,
  type Currency,
  type Day,
  type Interval,
  type RunningPlan,
} from '@cq/billing';
import type { Mandate } from './checkouts';
import { atomic, HOUR_MS, iso, MINUTE_MS, type Db } from './db';
import {
  audit,
  changeSubscription,
  endPlan,
  fallBehind,
  giveUpMandate,
  holdPlan,
  isPaying,
  pausePlan,
  placeColumns,
  placeFrom,
  planDetails,
  rollOver,
  type Paying,
  type PlaceRow,
} from './plan';

/**
 * What time does to the plans that are paid for (step 15 sections 4.2 and 4.5 to 4.8; F8-11 to F8-14). The
 * rule is `nextStep` in `packages/billing`; this reads the plans for it and takes the steps. A step is taken
 * once: afterwards the plan is no longer one that it is due for.
 */

/** After a renewal's page could not be made, it is asked for again this much later. */
const ASK_AGAIN_MS = HOUR_MS;
/** How often a mandate is looked at while the period it has to pay for has begun. */
const COLLECTING_EVERY_MS = 10 * MINUTE_MS;
/** More steps than any plan can have due at once. */
const MOST_STEPS = 20;

interface PlanRow extends PlaceRow {
  readonly workspace_id: string;
  readonly status: 'active' | 'past_due';
  readonly period_start: Date;
  readonly period_end: Date;
  readonly paid_until: Date;
  readonly ending: boolean;
  readonly past_due_since: Date | null;
  readonly founding_until: Day | null;
  readonly changes: boolean;
  readonly renewal_interval: Interval;
  readonly renewal_price: number;
  readonly mandate_minor: number | null;
  readonly asked: boolean;
}

/** Every plan that is paid for and goes on, or one workspace's. */
const readPlans = (db: Db, workspaceId: string | null, now: Date) => db<PlanRow[]>`
  select s.workspace_id, s.status, s.period_start, s.period_end, s.paid_until,
         s.cancel_at_period_end as ending, s.past_due_since, s.founding_until::text as founding_until,
         s.next_plan_id is not null as changes, coalesce(s.next_interval, s.interval) as renewal_interval,
         -- A mandate that has not paid for this period yet is to charge what this period costs.
         (case when s.paid_until <= s.period_start then s.price_minor
           else coalesce(s.next_price_minor, s.price_minor) end)::float8 as renewal_price,
         (select c.renews_minor::float8 from public.checkouts c
          where c.mandate_id = s.provider_subscription_id and c.mandate_state = 'live') as mandate_minor,
         exists (
           select 1 from public.checkouts c
           where c.workspace_id = s.workspace_id and (
             c.state in ('requested', 'open')
             or (c.kind = 'renewal' and c.state = 'failed'
                 and c.settled_at > ${iso(new Date(now.getTime() - ASK_AGAIN_MS))}))
         ) as asked,
         ${placeColumns(db)}
  from public.subscriptions s
  join public.workspaces w on w.id = s.workspace_id
  left join public.billing_details d on d.workspace_id = s.workspace_id
  left join public.seller_details sd on true
  where s.price_minor is not null and s.status in ('active', 'past_due')
    and ${workspaceId === null ? db`true` : db`s.workspace_id = ${workspaceId}`}
  order by s.period_end, s.workspace_id`;

function runningPlan(row: PlanRow): RunningPlan {
  const place = placeFrom(row);
  return {
    status: row.status,
    period: { start: row.period_start, end: row.period_end },
    paidUntil: row.paid_until,
    ending: row.ending,
    overdueSince: row.past_due_since,
    foundingUntil: row.founding_until,
    changes: row.changes,
    renewalInterval: row.renewal_interval,
    renewalMinor: place && taxOn(row.renewal_price, place).total,
    mandateMinor: row.mandate_minor,
    asked: row.asked,
  };
}

/** The workspaces whose plan has a step due. There are few enough paid plans to read them all. */
export async function plansWithSteps(db: Db, now: Date): Promise<string[]> {
  const rows = await readPlans(db, null, now);
  return rows.filter((row) => nextStep(runningPlan(row), now) !== null).map((row) => row.workspace_id);
}

/** Takes every step that is due for one plan, all or none of them. */
export async function takeSteps(db: Db, workspaceId: string, now: Date): Promise<BillingStep[]> {
  return atomic(db, async (tx) => {
    const taken: BillingStep[] = [];
    for (;;) {
      const held = await holdPlan(tx, workspaceId);
      const [row] = await readPlans(tx, workspaceId, now);
      const step = row ? nextStep(runningPlan(row), now) : null;
      if (!held || !isPaying(held.sub) || !step) return taken;
      if (taken.length === MOST_STEPS)
        throw new Error(`billing: a plan does not come to rest: ${taken.slice(-4).join(', ')}`);
      await take(tx, workspaceId, held.sub, step, now);
      taken.push(step);
    }
  });
}

async function take(
  tx: Db,
  workspaceId: string,
  sub: Paying,
  step: BillingStep,
  now: Date,
): Promise<unknown> {
  switch (step) {
    case 'end':
      return endPlan(tx, workspaceId, sub, now);
    case 'pause':
      return pausePlan(tx, workspaceId, sub, now);
    case 'roll':
      return rollOver(tx, workspaceId, sub, now);
    case 'stop_mandate':
      return giveUpMandate(tx, workspaceId, now);
    case 'overdue':
      return fallBehind(tx, workspaceId, sub, now);
    case 'list_price':
      return setListPrice(tx, workspaceId, sub, now);
    case 'ask': {
      const terms = sub.next ?? sub;
      return tx`
        insert into public.checkouts (workspace_id, kind, plan_id, interval, founding, currency, requested_at)
        values (${workspaceId}, 'renewal', ${terms.plan_id}, ${terms.interval}, ${terms.founding},
                ${sub.currency}, ${iso(now)})`;
    }
  }
}

/** The renewal is the first after the 24 months of the founding price (section 4.5, F8-11). */
async function setListPrice(tx: Db, workspaceId: string, sub: Paying, now: Date): Promise<void> {
  const [row] = await tx<{ price: number | null }[]>`
    select private.plan_price(${sub.plan_id}, ${sub.currency}, ${sub.interval}, false)::float8 as price`;
  if (!row?.price) throw new Error(`billing: ${sub.plan_id} has no list price in ${sub.currency}`);
  await changeSubscription(
    tx,
    workspaceId,
    {
      next_plan_id: sub.plan_id,
      next_interval: sub.interval,
      next_founding: false,
      next_price_minor: row.price,
    },
    now,
  );
  await audit(tx, workspaceId, null, 'subscription.founding_ends', {
    ...planDetails(sub),
    on: iso(sub.period_end),
  });
}

/** A mandate that has to pay for a period that has begun. */
export interface CollectingMandate extends Mandate {
  /** When that period began. */
  readonly dueAt: Date;
}

/**
 * Takes up to `limit` mandates whose charge is due and not on record: the provider's message about it may
 * not have reached us, or the bank takes its time.
 */
export async function claimCollecting(db: Db, now: Date, limit: number): Promise<CollectingMandate[]> {
  const rows = await db<{ id: string; mandate_id: string; paid_until: Date }[]>`
    with due as (
      select c.id, s.paid_until
      from public.checkouts c
      join public.subscriptions s on s.provider_subscription_id = c.mandate_id
      where c.mandate_state = 'live' and s.status in ('active', 'past_due') and s.paid_until <= ${iso(now)}
        and (c.checked_at is null or c.checked_at <= ${iso(new Date(now.getTime() - COLLECTING_EVERY_MS))})
      order by c.checked_at nulls first, c.id
      limit ${limit}
      for update of c skip locked)
    update public.checkouts c set checked_at = ${iso(now)}
    from due where c.id = due.id
    returning c.id, c.mandate_id, due.paid_until`;
  return rows.map((row) => ({
    pageId: row.id,
    mandateId: row.mandate_id,
    ending: false,
    dueAt: row.paid_until,
  }));
}

// The nightly comparison with the provider's books (section 4.2) -----------------------------------

/** Every mandate that the provider may charge by itself. */
export async function liveMandates(db: Db): Promise<Mandate[]> {
  const rows = await db<{ id: string; mandate_id: string }[]>`
    select id, mandate_id from public.checkouts where mandate_state = 'live' order by id`;
  return rows.map((row) => ({ pageId: row.id, mandateId: row.mandate_id, ending: false }));
}

/** A payment as the provider has it: the money reached us, though some of it may have gone back. */
export interface ProviderPayment {
  readonly paymentId: string;
  readonly currency: Currency;
  readonly amountMinor: number;
  readonly refundedMinor: number;
  readonly fee: { readonly currency: Currency; readonly minor: number; readonly taxMinor: number } | null;
}

export interface Differences {
  /** The provider has them and our ledger does not. What was given back whole is nobody's money any more. */
  readonly unknown: readonly ProviderPayment[];
  /** Another part of them went back than we have on record. */
  readonly refunds: readonly (ProviderPayment & { readonly oursMinor: number })[];
  /** Our ledger has them and the provider's list does not. */
  readonly missing: readonly string[];
}

/** Sets the provider's payments beside our ledger, and fills in the fees it did not know at first. */
export async function compareLedger(
  db: Db,
  payments: readonly ProviderPayment[],
  { from, to }: { readonly from: Date; readonly to: Date },
): Promise<Differences> {
  const theirs = new Map(payments.map((payment) => [payment.paymentId, payment]));
  const rows = await db<{ id: string; refunded: number; no_fee: boolean }[]>`
    select provider_payment_id as id, refunded_minor::float8 as refunded, fee_minor is null as no_fee
    from public.payments
    where provider_payment_id = any(${db.array([...theirs.keys()])}::text[])
       or (paid_at >= ${iso(from)} and paid_at < ${iso(to)})`;
  const ours = new Map(rows.map((row) => [row.id, row]));
  for (const { paymentId, fee } of payments)
    if (fee && ours.get(paymentId)?.no_fee)
      await db`
        update public.payments
        set fee_currency = ${fee.currency}, fee_minor = ${fee.minor}, fee_tax_minor = ${fee.taxMinor}
        where provider_payment_id = ${paymentId}`;
  return {
    unknown: payments.filter(
      ({ paymentId, amountMinor, refundedMinor }) => !ours.has(paymentId) && refundedMinor < amountMinor,
    ),
    refunds: payments.flatMap((payment) => {
      const row = ours.get(payment.paymentId);
      return row && row.refunded !== payment.refundedMinor ? [{ ...payment, oursMinor: row.refunded }] : [];
    }),
    missing: rows.filter((row) => !theirs.has(row.id)).map((row) => row.id),
  };
}

/** What the last comparison found, for the founders' page. */
export const RECONCILED_FLAG = 'billing_reconciled';
