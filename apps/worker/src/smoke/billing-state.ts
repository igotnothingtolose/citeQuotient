import type {
  CheckoutKind,
  CheckoutState,
  Currency,
  Day,
  NoticeKind,
  SubscriptionStatus,
  TaxTreatment,
} from '@cq/billing';
import { iso, MINUTE_MS, type Db } from '@cq/db/pipeline';

/*
 * How a run of `pnpm billing:scenario` stands (step 15): everything is read from the database, so a run that
 * was stopped goes on where it was. What the run makes of it is in `./billing-steps`.
 */

/** A payment that went to the plan, with its invoice. */
export interface Bill {
  readonly kind: CheckoutKind;
  readonly plan_id: string;
  readonly founding: boolean;
  readonly description: string;
  readonly currency: Currency;
  readonly treatment: TaxTreatment;
  readonly net: number;
  readonly cgst: number;
  readonly sgst: number;
  readonly igst: number;
  readonly total: number;
  readonly method: string;
  readonly period_start: Date;
  readonly period_end: Date;
  /** When its page was opened, for an upgrade is worked out on that day; null once the page is deleted. */
  readonly quoted_at: Date | null;
  readonly invoice: string | null;
  readonly printed: boolean;
}

export interface PlanNow {
  readonly name: string;
  readonly status: SubscriptionStatus;
  readonly founding: boolean;
  readonly founding_until: Day | null;
  readonly started: Day;
  readonly start: Day;
  readonly end: Day;
  readonly paid_until: Day;
  /** It was cancelled, and runs until the end of what is paid for. */
  readonly ending: boolean;
  readonly overdue: Day | null;
  readonly closes: Day | null;
  /** The mandate that pays its renewals. */
  readonly mandate: string | null;
}

export interface PageNow {
  readonly kind: CheckoutKind;
  readonly state: CheckoutState;
  readonly total: number | null;
  readonly currency: Currency;
  /** Why it was not opened. */
  readonly problem: string | null;
}

export interface ScenarioState {
  /** Null once the workspace is deleted. */
  readonly workspace: { readonly founding_place: number | null } | null;
  /** Null until it is paid for the first time. */
  readonly plan: PlanNow | null;
  readonly bills: readonly Bill[];
  /** The payment page that is open or being opened, else the last one. */
  readonly page: PageNow | null;
  /** Mandates of its pages that Razorpay may charge, and those it still has to stop. */
  readonly mandates: { readonly live: number; readonly ending: number };
  /** How many emails about the plan went to its Owner, by kind. */
  readonly emails: Readonly<Partial<Record<NoticeKind, number>>>;
  /** Why one did not go. */
  readonly email_failure: string | null;
  /** How often the audit log has each action. */
  readonly did: Readonly<Partial<Record<string, number>>>;
  /** The size of the copy of its data, once it can be downloaded. */
  readonly copy: number | null;
  /** Razorpay's messages about its pages and mandates, and those not acted on a minute after they came. */
  readonly messages: { readonly came: number; readonly left: number };
}

export async function readScenario(db: Db, workspaceId: string, now: Date): Promise<ScenarioState> {
  const [workspace] = await db<{ founding_place: number | null }[]>`
    select f.place::int as founding_place
    from public.workspaces w left join public.founding_places f on f.workspace_id = w.id
    where w.id = ${workspaceId}`;
  const [plan] = await db<PlanNow[]>`
    select p.name, s.status, s.founding, s.founding_until::text as founding_until,
           private.billing_day(s.started_at)::text as started, private.billing_day(s.period_start)::text as "start",
           private.billing_day(s.period_end)::text as "end", private.billing_day(s.paid_until)::text as paid_until,
           private.billing_day(s.past_due_since)::text as overdue, private.billing_day(s.closes_at)::text as closes,
           s.cancel_at_period_end as ending, s.provider_subscription_id as mandate
    from public.subscriptions s join public.plans p on p.id = s.plan_id
    where s.workspace_id = ${workspaceId} and s.price_minor is not null`;
  // The books stay when the workspace goes.
  const bills = await db<Bill[]>`
    select p.kind, p.plan_id, p.founding, p.description, p.currency, p.tax_treatment as treatment,
           p.net_minor::float8 as net, p.cgst_minor::float8 as cgst, p.sgst_minor::float8 as sgst,
           p.igst_minor::float8 as igst, p.total_minor::float8 as total, p.method_label as method,
           p.period_start, p.period_end, c.opened_at as quoted_at, i.number as invoice,
           coalesce(i.printed_at is not null, false) as printed
    from public.payments p
    left join public.checkouts c on c.id = p.checkout_id
    left join public.invoices i on i.payment_id = p.id
    where p.workspace_id = ${workspaceId} and p.applied
    order by p.paid_at, i.sequence`;
  const [page] = await db<PageNow[]>`
    select c.kind, c.state, c.total_minor::float8 as total, c.currency, coalesce(c.error, c.problem::text) as problem
    from public.checkouts c where c.workspace_id = ${workspaceId}
    order by c.state in ('requested', 'open') desc, c.settled_at desc limit 1`;
  const [mandates] = await db<{ live: number; ending: number }[]>`
    select (count(*) filter (where c.mandate_state = 'live'))::int as live,
           (count(*) filter (where c.mandate_state = 'ending'))::int as ending
    from public.checkouts c where c.workspace_id = ${workspaceId}`;
  const emails = await db<{ kind: NoticeKind; sent: number }[]>`
    select n.kind, count(*)::int as sent from public.billing_notices n
    where n.workspace_id = ${workspaceId} and n.state = 'sent' group by n.kind`;
  const [lost] = await db<{ failure: string }[]>`
    select n.failure from public.billing_notices n
    where n.workspace_id = ${workspaceId} and n.state = 'failed' order by n.due_at desc limit 1`;
  const did = await db<{ action: string; times: number }[]>`
    select a.action, count(*)::int as times from public.audit_log a
    where a.workspace_id = ${workspaceId} group by a.action`;
  const [copy] = await db<{ bytes: number }[]>`
    select e.bytes::float8 as bytes from public.data_exports e
    where e.workspace_id = ${workspaceId} and e.state = 'ready'`;
  const [messages] = await db<{ came: number; left: number }[]>`
    select count(*)::int as came,
           (count(*) filter (where e.handled_at is null
                               and e.received_at < ${iso(new Date(now.getTime() - MINUTE_MS))}))::int as "left"
    from public.webhook_events e
    join public.checkouts c on c.mandate_id = e.mandate_id or c.link_id = e.link_id
    where c.workspace_id = ${workspaceId}`;
  return {
    workspace: workspace ?? null,
    plan: plan ?? null,
    bills: [...bills],
    page: page ?? null,
    mandates: mandates ?? { live: 0, ending: 0 },
    emails: Object.fromEntries(emails.map(({ kind, sent }) => [kind, sent])),
    email_failure: lost?.failure ?? null,
    did: Object.fromEntries(did.map(({ action, times }) => [action, times])),
    copy: copy?.bytes ?? null,
    messages: messages ?? { came: 0, left: 0 },
  };
}

/** Emails that wait for the morning where the workspace is billed go now: their reader is at the keyboard. */
export async function releaseEmails(db: Db, workspaceId: string, now: Date): Promise<void> {
  await db`
    update public.billing_notices set due_at = ${iso(now)}
    where workspace_id = ${workspaceId} and state = 'due' and due_at > ${iso(now)}`;
}
