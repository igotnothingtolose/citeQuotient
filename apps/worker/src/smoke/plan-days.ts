import {
  addDays,
  addMonths,
  chargeWords,
  dayOf,
  daysBetween,
  periodFrom,
  startOfDay,
  type Currency,
  type Day,
  type Interval,
} from '@cq/billing';
import { atomic, iso, type Db } from '@cq/db/pipeline';

/*
 * The calendar of a plan that a founder tries out on staging (step 15, testing instructions 2 to 4). The
 * worker and the web app go by the real time, so no month can be made to pass. The plan's own dates are
 * moved back instead, which comes to the same for both. Payments, invoices and the audit log keep the day
 * they were made on.
 */

/** What today is to be for the plan. */
export type PlanDay =
  /** Day `n` of the last period that is paid for. */
  | { readonly is: 'day'; readonly n: number }
  /** It renews in `n` days, or in fewer where the period is shorter than that: 0 is the day it does. */
  | { readonly is: 'renewal'; readonly n: number }
  /** Its renewal was not paid `n` days ago. */
  | { readonly is: 'overdue'; readonly n: number }
  /** Its data is deleted in `n` days. */
  | { readonly is: 'closing'; readonly n: number };

/** The dates of a plan that is paid for, or was. */
export interface PlanDates {
  readonly interval: Interval;
  readonly start: Day;
  readonly end: Day;
  readonly paidUntil: Day;
  /** Since when its renewal is late. */
  readonly overdue: Day | null;
  readonly closes: Day | null;
}

export interface MovedDates {
  /** How many days further back they are. */
  readonly by: number;
  readonly start: Day;
  readonly end: Day;
  /** The day of the month it renews on from now on. */
  readonly anchor: number;
  readonly paidUntil: Day;
}

const MONTHS: Readonly<Record<Interval, number>> = { month: 1, year: 12 };
const dateOf = (day: Day): number => Number(day.slice(8));

/** Which date goes to which day, for today to be the day that is asked for. */
function aim(
  dates: PlanDates,
  { is, n }: PlanDay,
  today: Day,
): { readonly from: Day | null; readonly to: Day } {
  const { interval, start, end, paidUntil, overdue, closes } = dates;
  switch (is) {
    case 'day':
      // The last period of a plan that is paid ahead begins at its renewal.
      return { from: paidUntil > end ? end : start, to: addDays(today, 1 - n) };
    case 'renewal': {
      const furthest = addMonths(today, MONTHS[interval]);
      const day = addDays(today, n);
      return { from: end, to: day < furthest ? day : furthest };
    }
    case 'overdue':
      return { from: overdue, to: addDays(today, -n) };
    case 'closing':
      return { from: closes, to: addDays(today, n) };
  }
}

/**
 * A plan's dates, moved back until today is the day that is asked for; null when that day has come, so
 * nothing is moved twice. Its periods stay as long as the calendar has them, and whatever else happened
 * keeps its distance.
 */
export function moveBack(dates: PlanDates, day: PlanDay, today: Day): MovedDates | null {
  const { interval, start, end, paidUntil } = dates;
  const { from, to } = aim(dates, day, today);
  const by = from === null ? 0 : daysBetween(to, from);
  if (by <= 0) return null;
  const months = MONTHS[interval];
  // Counted from its renewal when that is the date which was asked for, and else from its first day.
  const byRenewal = day.is === 'renewal' || (day.is === 'day' && paidUntil > end);
  const anchor = dateOf(byRenewal ? to : addDays(start, -by));
  const first = byRenewal ? addMonths(to, -months, anchor) : addDays(start, -by);
  const renewal = byRenewal ? to : addMonths(first, months, anchor);
  const paid = paidUntil > end ? addMonths(renewal, months, anchor) : paidUntil === end ? renewal : first;
  return { by, start: first, end: renewal, anchor, paidUntil: paid };
}

/** Moves a workspace's plan, with its open payment page and its emails; null when that day has come. */
export async function movePlan(
  db: Db,
  workspaceId: string,
  to: PlanDay,
  now: Date,
): Promise<MovedDates | null> {
  return atomic(db, async (tx) => {
    // In the order that everything else takes them: the workspace, its plan, and then its pages.
    await tx`select 1 from public.workspaces where id = ${workspaceId} for update`;
    const [dates] = await tx<PlanDates[]>`
      select s.interval, private.billing_day(s.period_start)::text as "start",
             private.billing_day(s.period_end)::text as "end",
             private.billing_day(s.paid_until)::text as "paidUntil",
             private.billing_day(s.past_due_since)::text as overdue,
             private.billing_day(s.closes_at)::text as closes
      from public.subscriptions s
      where s.workspace_id = ${workspaceId} and s.price_minor is not null
      for update`;
    if (!dates) throw new Error('This workspace pays for no plan, so it has no dates to move.');
    const moved = moveBack(dates, to, dayOf(now));
    if (!moved) return null;
    const back = tx`make_interval(days => ${moved.by}::int)`;

    await tx`
      update public.subscriptions s
      set period_start = ${iso(startOfDay(moved.start))}, period_end = ${iso(startOfDay(moved.end))},
          paid_until = ${iso(startOfDay(moved.paidUntil))}, anchor_day = ${moved.anchor},
          started_at = s.started_at - ${back}, founding_until = s.founding_until - ${moved.by}::int,
          past_due_since = s.past_due_since - ${back}, paused_at = s.paused_at - ${back},
          closes_at = s.closes_at - ${back}
      where s.workspace_id = ${workspaceId}`;
    await tx`
      update public.founding_places f
      set taken_at = f.taken_at - ${back}, locked_until = f.locked_until - ${moved.by}::int
      where f.workspace_id = ${workspaceId}`;

    const pages = await tx<
      { id: string; interval: Interval; currency: Currency; plan_name: string; renews: boolean }[]
    >`
      select c.id, c.interval, c.currency, p.name as plan_name, c.kind = 'renewal' and c.state = 'open' as renews
      from public.checkouts c join public.plans p on p.id = c.plan_id
      where c.workspace_id = ${workspaceId} and c.state in ('requested', 'open')
      for update of c`;
    for (const { id, interval, currency, plan_name: planName, renews } of pages) {
      await tx`
        update public.checkouts c
        set requested_at = c.requested_at - ${back}, opened_at = c.opened_at - ${back},
            checked_at = c.checked_at - ${back}, expires_at = c.expires_at - ${back}
        where c.id = ${id}`;
      if (!renews) continue;
      // The renewal it asks for begins where what is paid for ends.
      const period = periodFrom(moved.paidUntil, interval, moved.anchor);
      const words = { kind: 'renewal', fromName: null, left: null, days: null, creditMinor: null } as const;
      await tx`
        update public.checkouts
        set period_start = ${iso(period.start)}, period_end = ${iso(period.end)}, anchor_day = ${moved.anchor},
            description = ${chargeWords({ ...words, planName, period, currency })}
        where id = ${id}`;
    }

    // An email is known by its occasion, mostly a day. That moves too, or the next one would pass for one
    // that was sent. In two rounds, because each has to be the only one of its day at every moment.
    await tx`
      update public.billing_notices n
      set about = '~' || n.about, sent_at = n.sent_at - ${back}, claimed_at = n.claimed_at - ${back}
      where n.workspace_id = ${workspaceId} and n.kind <> 'renewal'`;
    await tx`
      update public.billing_notices n
      set about = case when n.kind in ('founding', 'reminder') and substr(n.about, 2) = ${dates.end} then ${moved.end}
                    else (substr(n.about, 2)::date - ${moved.by}::int)::text end
      where n.workspace_id = ${workspaceId} and n.kind <> 'renewal'`;
    return moved;
  });
}
