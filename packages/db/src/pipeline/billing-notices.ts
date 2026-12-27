import {
  LAST_NOTICE_DAYS,
  noticesDue,
  type Currency,
  type Interval,
  type Notice,
  type NoticePlan,
  type NoticeState,
} from '@cq/billing';
import { afterQuietHours, DEFAULT_QUIET_FROM, workspaceTimeZone } from '@cq/core';
import { HOUR_MS, iso, json, MINUTE_MS, type Db } from './db';
import { placeColumns, placeFrom, type PlaceRow } from './plan';

/**
 * The emails about a plan that is paid for (step 15 sections 4.5 to 4.8; F8-11 to F8-14, SP-33). Which are
 * due is `noticesDue` in `packages/billing`; this reads the workspaces for it and remembers which went. Each
 * is looked at again before it goes, so a payment that came meanwhile takes its reminder back.
 */

interface StateRow extends PlaceRow {
  readonly workspace_id: string;
  readonly workspace_name: string;
  readonly going: boolean;
  readonly deletion_requested_at: Date;
  readonly deletion_scheduled_for: Date;
  readonly billed: boolean;
  readonly plan_name: string;
  readonly status: NoticePlan['status'];
  readonly currency: Currency;
  readonly interval: Interval;
  readonly price: number;
  readonly period_start: Date;
  readonly period_end: Date;
  readonly paid_until: Date;
  readonly ending: boolean;
  readonly past_due_since: Date | null;
  readonly closes_at: Date | null;
  readonly next_name: string;
  readonly next_interval: Interval;
  readonly next_price: number;
  readonly founding_ends: boolean;
  readonly mandate_minor: number | null;
  readonly opening: boolean;
  readonly page_id: string | null;
  readonly page_opened_at: Date;
  readonly page_ours: boolean;
  readonly page_total: number;
  readonly page_renews: number | null;
  readonly page_url: string | null;
}

/** Every workspace that an email can be due for: one that pays or paid for a plan, or that is to be deleted. */
const readStates = (db: Db, workspaceId: string | null) => db<StateRow[]>`
  select w.id as workspace_id, w.name as workspace_name, w.status = 'deletion_scheduled' as going,
         w.deletion_requested_at, w.deletion_scheduled_for, ${placeColumns(db)},
         s.workspace_id is not null as billed, p.name as plan_name, s.status, s.currency, s.interval,
         s.price_minor::float8 as price, s.period_start, s.period_end, s.paid_until,
         s.cancel_at_period_end as ending, s.past_due_since, s.closes_at,
         coalesce(n.name, p.name) as next_name, coalesce(s.next_interval, s.interval) as next_interval,
         coalesce(s.next_price_minor, s.price_minor)::float8 as next_price,
         -- The list price that waits by itself; one the Owner chose with another plan they have seen.
         coalesce(s.founding and s.next_plan_id = s.plan_id and s.next_interval = s.interval, false) as founding_ends,
         (select c.renews_minor::float8 from public.checkouts c
          where c.mandate_id = s.provider_subscription_id and c.mandate_state = 'live') as mandate_minor,
         exists (select 1 from public.checkouts c
                 where c.workspace_id = w.id and c.state = 'requested') as opening,
         r.id as page_id, r.opened_at as page_opened_at, r.requested_by is null as page_ours,
         r.total_minor::float8 as page_total, r.renews_minor::float8 as page_renews, r.url as page_url
  from public.workspaces w
  left join public.subscriptions s on s.workspace_id = w.id and s.price_minor is not null
  left join public.plans p on p.id = s.plan_id
  left join public.plans n on n.id = s.next_plan_id
  left join public.checkouts r on r.workspace_id = w.id and r.kind = 'renewal' and r.state = 'open'
  left join public.billing_details d on d.workspace_id = w.id
  left join public.seller_details sd on true
  where ${
    workspaceId === null
      ? db`(s.workspace_id is not null or w.status = 'deletion_scheduled')`
      : db`w.id = ${workspaceId}`
  }
  order by w.id`;

function noticeState(row: StateRow): NoticeState {
  // Whoever pays has given their details, and we have given ours.
  const place = placeFrom(row);
  return {
    workspace: row.workspace_name,
    deletion: row.going ? { askedAt: row.deletion_requested_at, at: row.deletion_scheduled_for } : null,
    plan:
      row.billed && place
        ? {
            name: row.plan_name,
            status: row.status,
            currency: row.currency,
            place,
            interval: row.interval,
            priceMinor: row.price,
            period: { start: row.period_start, end: row.period_end },
            paidUntil: row.paid_until,
            ending: row.ending,
            overdueSince: row.past_due_since,
            closesAt: row.closes_at,
            next: { name: row.next_name, interval: row.next_interval, priceMinor: row.next_price },
            foundingEnds: row.founding_ends,
            mandateMinor: row.mandate_minor,
            opening: row.opening,
            page:
              row.page_id === null
                ? null
                : {
                    id: row.page_id,
                    openedAt: row.page_opened_at,
                    ours: row.page_ours,
                    totalMinor: row.page_total,
                    renewsMinor: row.page_renews,
                  },
          }
        : null,
  };
}

/**
 * Files what is due now, each occasion once: to go at once by day, and at 9:00 where the workspace is billed
 * when that is at night there. The last word before a deletion that did not arrive is due again every week,
 * because nothing is deleted without it.
 */
export async function fileBillingNotices(db: Db, now: Date): Promise<number> {
  const due = (await readStates(db, null)).flatMap((row) =>
    noticesDue(noticeState(row), now).map((notice) => ({
      workspace_id: row.workspace_id,
      ...notice,
      due_at: iso(afterQuietHours(now, DEFAULT_QUIET_FROM, workspaceTimeZone(row.country, 'IN'))),
    })),
  );
  if (due.length === 0) return 0;
  const filed = await db`
    insert into public.billing_notices as n (workspace_id, kind, about, due_at)
    select f.workspace_id, f.kind, f.about, f.due_at
    from jsonb_to_recordset(${json(db, due)})
      as f (workspace_id uuid, kind public.billing_notice_kind, about text, due_at timestamptz)
    join public.workspaces w on w.id = f.workspace_id
    on conflict (workspace_id, kind, about) do update
    set state = 'due', due_at = excluded.due_at, attempts = 0, claimed_at = null, failure = null
    where n.kind = 'closing' and n.state = 'failed'
      and n.due_at <= ${iso(new Date(now.getTime() - LAST_NOTICE_DAYS * 24 * HOUR_MS))}
    returning n.id`;
  return filed.length;
}

/** One whose worker stopped midway, or that the mail service could not take, is tried again after this. */
const NOTICE_STALE_MS = 10 * MINUTE_MS;

export interface BillingNoticeToSend extends Notice {
  readonly id: string;
  readonly workspaceId: string;
  readonly state: NoticeState;
  /** The Owner's address. */
  readonly to: string | null;
  /** Our own address for billing, as the invoices name it. */
  readonly replyTo: string | null;
  /** The address of the payment page that is open for the renewal. */
  readonly pageUrl: string | null;
}

/** Takes the next email to send; one that is not due any more is taken off instead. */
export async function claimBillingNotice(db: Db, now: Date): Promise<BillingNoticeToSend | null> {
  for (;;) {
    const [taken] = await db<(Notice & { id: string; workspace_id: string })[]>`
      with next as (
        select n.id from public.billing_notices n
        where n.state = 'due' and n.due_at <= ${iso(now)}
          and (n.claimed_at is null or n.claimed_at <= ${iso(new Date(now.getTime() - NOTICE_STALE_MS))})
        order by n.due_at, n.kind, n.id
        limit 1
        for update skip locked)
      update public.billing_notices n
      set claimed_at = ${iso(now)}, attempts = least(n.attempts + 1, 1000)
      from next where n.id = next.id
      returning n.id, n.workspace_id, n.kind, n.about`;
    if (!taken) return null;
    const { id, workspace_id: workspaceId, kind, about } = taken;
    const [row] = await readStates(db, workspaceId);
    const state = row && noticeState(row);
    if (state && noticesDue(state, now).some((due) => due.kind === kind && due.about === about)) {
      const [mail] = await db<{ to: string | null; reply_to: string | null }[]>`
        select (select u.email from public.members m join auth.users u on u.id = m.user_id
                where m.workspace_id = ${workspaceId} and m.role = 'owner' and m.status = 'active'
                order by m.created_at limit 1) as to,
               (select sd.email from public.seller_details sd) as reply_to`;
      return {
        id,
        workspaceId,
        kind,
        about,
        state,
        to: mail?.to ?? null,
        replyTo: mail?.reply_to ?? null,
        pageUrl: row.page_url,
      };
    }
    await db`delete from public.billing_notices n where n.id = ${id} and n.state = 'due'`;
  }
}

/** The mail service has it. */
export async function noteBillingNoticeSent(db: Db, id: string, now: Date): Promise<void> {
  await db`
    update public.billing_notices n set state = 'sent', sent_at = ${iso(now)}, claimed_at = null
    where n.id = ${id} and n.state = 'due'`;
}

/** It did not arrive: it was refused, or it came back. The workspace it is about, the first time. */
export async function loseBillingNotice(db: Db, id: string, failure: string): Promise<string | null> {
  const [row] = await db<{ workspace_id: string }[]>`
    update public.billing_notices n
    set state = 'failed', failure = ${failure.slice(0, 300)}, sent_at = null, claimed_at = null
    where n.id = ${id} and n.state <> 'failed'
    returning n.workspace_id`;
  return row?.workspace_id ?? null;
}
