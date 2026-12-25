import {
  dayOf,
  periodFrom,
  type Currency,
  type Day,
  type Interval,
  type Period,
  type SubscriptionStatus,
} from '@cq/billing';
import { iso, json, type Db } from './db';

/**
 * A workspace's paid plan, held while something changes it (step 15; F8-18). Whatever changes one runs in a
 * transaction that takes hold of the workspace first and its subscription second, in the order the web
 * app's functions do, so a payment, the clock and the Owner never change it at once.
 */

/** A plan's terms, as a subscription and a page both name them. */
export interface PlanTerms {
  readonly plan_id: string;
  readonly plan_name: string;
  readonly interval: Interval;
  readonly price_minor: number;
  readonly founding: boolean;
}

export interface Billed extends PlanTerms {
  readonly status: Exclude<SubscriptionStatus, 'trialing'>;
  readonly currency: Currency;
  readonly founding_until: Day | null;
  readonly period_start: Date;
  readonly period_end: Date;
  readonly anchor_day: number;
  readonly paid_until: Date;
  readonly provider_subscription_id: string | null;
  readonly cancel_at_period_end: boolean;
  /** The change that waits for the renewal. */
  readonly next: PlanTerms | null;
}

/** A workspace and its plan, held until the transaction is over. */
export interface HeldPlan {
  readonly workspaceId: string;
  /** Whether the workspace stays: one that is to be deleted buys nothing. */
  readonly active: boolean;
  /** The plan it is on is one our team agreed with it. */
  readonly byDeal: boolean;
  /** The plan it pays for, or paid for until it stopped; null on a trial, a free plan or a deal. */
  readonly sub: Billed | null;
}

/** Takes hold of a workspace and its subscription; null when the workspace is gone. */
export async function holdPlan(tx: Db, workspaceId: string): Promise<HeldPlan | null> {
  const [workspace] = await tx<{ active: boolean }[]>`
    select status = 'active' as active from public.workspaces where id = ${workspaceId} for update`;
  const [sub] = await tx<
    (Billed & {
      by_deal: boolean;
      billed: boolean;
      next_plan_id: string | null;
      next_plan_name: string;
      next_interval: Interval;
      next_price_minor: number;
      next_founding: boolean;
    })[]
  >`
    select s.plan_id, p.name as plan_name, s.interval, s.price_minor::float8 as price_minor, s.founding,
           s.founding_until::text as founding_until, s.status, s.currency, s.period_start, s.period_end,
           s.anchor_day::int as anchor_day, s.paid_until, s.provider_subscription_id, s.cancel_at_period_end,
           s.price_minor is not null as billed, p.kind = 'custom' as by_deal, s.next_plan_id,
           (select n.name from public.plans n where n.id = s.next_plan_id) as next_plan_name, s.next_interval,
           s.next_price_minor::float8 as next_price_minor, s.next_founding
    from public.subscriptions s
    join public.plans p on p.id = s.plan_id
    where s.workspace_id = ${workspaceId}
    for update of s`;
  if (!workspace) return null;
  return {
    workspaceId,
    active: workspace.active,
    byDeal: sub?.by_deal ?? false,
    sub: sub?.billed
      ? {
          ...sub,
          next:
            sub.next_plan_id === null
              ? null
              : {
                  plan_id: sub.next_plan_id,
                  plan_name: sub.next_plan_name,
                  interval: sub.next_interval,
                  price_minor: sub.next_price_minor,
                  founding: sub.next_founding,
                },
        }
      : null,
  };
}

/** A plan that goes on: a renewal that is a few days late stops nothing. */
export type Paying = Billed & { readonly status: 'active' | 'past_due' };
export const isPaying = (sub: Billed | null): sub is Paying =>
  sub?.status === 'active' || sub?.status === 'past_due';

export const sameTerms = (a: PlanTerms, b: PlanTerms): boolean =>
  a.plan_id === b.plan_id && a.interval === b.interval && a.price_minor === b.price_minor;

/** The columns of a subscription, by name. */
export type Columns = Readonly<Record<string, string | number | boolean | null>>;

export const NO_CHANGE_WAITS: Columns = {
  next_plan_id: null,
  next_interval: null,
  next_founding: null,
  next_price_minor: null,
};
export const PAID_UP: Columns = { status: 'active', past_due_since: null, paused_at: null, closes_at: null };

export const termsColumns = (terms: PlanTerms, until: Day | null): Columns => ({
  plan_id: terms.plan_id,
  interval: terms.interval,
  price_minor: terms.price_minor,
  founding: terms.founding,
  founding_until: terms.founding ? until : null,
});

export const periodColumns = ({ start, end }: Period): Columns => ({
  period_start: iso(start),
  period_end: iso(end),
});

export async function changeSubscription(
  tx: Db,
  workspaceId: string,
  columns: Columns,
  now: Date,
): Promise<void> {
  await tx`
    update public.subscriptions set ${tx({ ...columns, updated_at: iso(now) })}
    where workspace_id = ${workspaceId}`;
}

/** The audit log is told by whoever asked for the page, or by nobody for what happens by itself. */
export async function audit(
  tx: Db,
  workspaceId: string,
  actor: string | null,
  action: string,
  details: Readonly<Record<string, unknown>>,
): Promise<void> {
  await tx`
    insert into public.audit_log (workspace_id, actor_id, action, entity, entity_id, details)
    values (${workspaceId}, ${actor}, ${action}, 'workspace', ${workspaceId}, ${json(tx, details)})`;
}

export const planDetails = (terms: PlanTerms) => ({
  plan: terms.plan_id,
  plan_name: terms.plan_name,
  interval: terms.interval,
});

/**
 * Moves a plan into the period that has begun, on what was chosen for it (F8-13). Whether that period is
 * paid for is told by `paid_until`. One that was cancelled does not go past what is paid for.
 */
export async function rollOver(tx: Db, workspaceId: string, sub: Billed, now: Date): Promise<Billed> {
  let rolled = sub;
  const ends = Math.max(sub.period_end.getTime(), sub.paid_until.getTime());
  while (
    isPaying(rolled) &&
    rolled.period_end <= now &&
    !(rolled.cancel_at_period_end && rolled.period_end.getTime() >= ends)
  ) {
    const terms = rolled.next ?? rolled;
    const period = periodFrom(dayOf(rolled.period_end), terms.interval, rolled.anchor_day);
    rolled = {
      ...rolled,
      plan_id: terms.plan_id,
      plan_name: terms.plan_name,
      interval: terms.interval,
      price_minor: terms.price_minor,
      founding: terms.founding,
      founding_until: terms.founding ? rolled.founding_until : null,
      period_start: period.start,
      period_end: period.end,
      next: null,
    };
  }
  if (rolled === sub) return sub;
  await changeSubscription(
    tx,
    workspaceId,
    {
      ...termsColumns(rolled, rolled.founding_until),
      ...periodColumns({ start: rolled.period_start, end: rolled.period_end }),
      ...NO_CHANGE_WAITS,
    },
    now,
  );
  if (sub.next)
    await audit(tx, workspaceId, null, 'subscription.changed', {
      ...planDetails(rolled),
      from: sub.plan_id,
      from_name: sub.plan_name,
    });
  return rolled;
}

/** Where a workspace's invoices are made out to, and so which tax its renewals carry. */
export async function placeOf(tx: Db, workspaceId: string) {
  const [row] = await tx<{ seller_state: string; country: string; state: string | null }[]>`
    select sd.state as seller_state, w.billing_country as country, d.state
    from public.workspaces w
    join public.billing_details d on d.workspace_id = w.id
    cross join public.seller_details sd
    where w.id = ${workspaceId} and (w.billing_country <> 'IN' or d.state is not null)`;
  return row ? { sellerState: row.seller_state, country: row.country, state: row.state } : null;
}
