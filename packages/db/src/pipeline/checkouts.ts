import {
  providerFor,
  taxIn,
  type CheckoutKind,
  type CheckoutProblem,
  type CheckoutQuote,
  type Currency,
  type Interval,
  type MandateLife,
  type PaidPlan,
  type TaxPlace,
  type Terms,
} from '@cq/billing';
import { iso, MINUTE_MS, type Db } from './db';
import { placeColumns, placeFrom, type PlaceRow } from './plan';

/**
 * Payment pages (step 15 section 4.2; F8-09, F8-10): the web app files what an Owner wants to pay for, the
 * worker opens the provider's page for it, and looks now and then what became of it. What a payment does to
 * a plan is in `billing.ts`.
 */

/** A request whose worker stopped midway is taken again after this. */
export const CHECKOUT_STALE_MS = 2 * MINUTE_MS;
/** How often the provider is asked for one page before the Owner is told that it could not be opened. */
export const CHECKOUT_MAX_ATTEMPTS = 5;

/**
 * How often an open page is looked at: often while somebody is probably on it, then now and then. The
 * provider tells us of a payment within seconds; this is for when its message does not reach us.
 */
const LOOK_SOON_MS = 20_000;
const LOOK_SOON_FOR_MS = 15 * MINUTE_MS;
const LOOK_LATER_MS = 10 * MINUTE_MS;
/** One that is over, or that nobody should pay any more, is closed within this. */
const LOOK_LAST_MS = MINUTE_MS;

export interface ClaimedCheckout {
  readonly id: string;
  readonly workspaceId: string;
  /** This attempt's number, from 1. */
  readonly attempts: number;
}

/** Takes up to `limit` requests that wait for their page, oldest first. */
export async function claimCheckouts(db: Db, now: Date, limit: number): Promise<ClaimedCheckout[]> {
  const rows = await db<{ id: string; workspace_id: string; attempts: number; requested_at: Date }[]>`
    with due as (
      select id from public.checkouts
      where state = 'requested'
        and (claimed_at is null or claimed_at <= ${iso(new Date(now.getTime() - CHECKOUT_STALE_MS))})
      order by requested_at, id
      limit ${limit}
      for update skip locked)
    update public.checkouts c set claimed_at = ${iso(now)}, attempts = c.attempts + 1
    from due where c.id = due.id
    returning c.id, c.workspace_id, c.attempts::int as attempts, c.requested_at`;
  return rows
    .sort((a, b) => a.requested_at.getTime() - b.requested_at.getTime() || a.id.localeCompare(b.id))
    .map((row) => ({ id: row.id, workspaceId: row.workspace_id, attempts: row.attempts }));
}

/** What a page is asked for, with everything its amounts hang on. */
export interface CheckoutAsked {
  readonly id: string;
  readonly workspaceId: string;
  readonly kind: CheckoutKind;
  readonly currency: Currency;
  readonly planName: string;
  /** A person waits for it. The others are ours: a renewal that is paid by a link. */
  readonly byPerson: boolean;
  /** What is bought; null when that no longer fits what the workspace is on. */
  readonly buys: Terms | null;
  /** The plan that is being paid for, if one is, and since when its renewal is late. */
  readonly current: (PaidPlan & { readonly planName: string; readonly overdueSince: Date | null }) | null;
  /** Null while our own details, or the customer's, are missing. */
  readonly place: TaxPlace | null;
}

/** One request, as things stand now; null when it was taken back or answered meanwhile. */
export async function readCheckout(db: Db, id: string): Promise<CheckoutAsked | null> {
  const [row] = await db<
    (PlaceRow & {
      workspace_id: string;
      kind: CheckoutKind;
      currency: Currency;
      plan_id: string;
      plan_name: string;
      rank: number;
      interval: Interval;
      founding: boolean;
      list_price: number | null;
      by_person: boolean;
      active: boolean;
      live: boolean;
      by_deal: boolean;
      ending: boolean;
      on_plan: string;
      on_name: string;
      on_rank: number;
      on_interval: Interval;
      on_price: number;
      period_start: Date;
      period_end: Date;
      anchor_day: number;
      paid_until: Date;
      past_due_since: Date | null;
      then_plan: string;
      then_interval: Interval;
      then_founding: boolean;
      then_price: number;
    })[]
  >`
    select c.workspace_id, c.kind, c.currency, c.plan_id, p.name as plan_name, p.sort::int as rank, c.interval,
           c.founding,
           private.plan_price(c.plan_id, c.currency, c.interval, c.founding)::float8 as list_price,
           c.requested_by is not null or c.kind <> 'renewal' as by_person,
           w.status = 'active' as active, ${placeColumns(db)},
           coalesce(s.price_minor is not null and s.status in ('active', 'past_due'), false) as live,
           coalesce(sp.kind = 'custom', false) as by_deal, coalesce(s.cancel_at_period_end, false) as ending,
           s.plan_id as on_plan, sp.name as on_name, sp.sort::int as on_rank, s.interval as on_interval,
           s.price_minor::float8 as on_price, s.period_start, s.period_end, s.anchor_day::int as anchor_day,
           s.paid_until, s.past_due_since, coalesce(s.next_plan_id, s.plan_id) as then_plan,
           coalesce(s.next_interval, s.interval) as then_interval,
           coalesce(s.next_founding, s.founding) as then_founding,
           coalesce(s.next_price_minor, s.price_minor)::float8 as then_price
    from public.checkouts c
    join public.workspaces w on w.id = c.workspace_id
    join public.plans p on p.id = c.plan_id
    left join public.subscriptions s on s.workspace_id = c.workspace_id
    left join public.plans sp on sp.id = s.plan_id
    left join public.billing_details d on d.workspace_id = c.workspace_id
    left join public.seller_details sd on true
    where c.id = ${id} and c.state = 'requested'`;
  if (!row) return null;

  const goesOn = row.live && !row.ending;
  // A renewal, or another card for the renewals, is for whatever the next period is on.
  const asExpected =
    row.plan_id === row.then_plan && row.interval === row.then_interval && row.founding === row.then_founding;
  const priceMinor = {
    subscribe: row.live || row.by_deal ? null : row.list_price,
    upgrade: goesOn ? row.list_price : null,
    renewal: goesOn && asExpected ? row.then_price : null,
    method: goesOn && asExpected ? row.then_price : null,
  }[row.kind];
  return {
    id,
    workspaceId: row.workspace_id,
    kind: row.kind,
    currency: row.currency,
    planName: row.plan_name,
    byPerson: row.by_person,
    buys:
      row.active && priceMinor !== null
        ? { planId: row.plan_id, rank: row.rank, interval: row.interval, priceMinor }
        : null,
    current: row.live
      ? {
          planName: row.on_name,
          terms: {
            planId: row.on_plan,
            rank: row.on_rank,
            interval: row.on_interval,
            priceMinor: row.on_price,
          },
          period: { start: row.period_start, end: row.period_end },
          anchor: row.anchor_day,
          paidUntil: row.paid_until,
          overdueSince: row.past_due_since,
        }
      : null,
    place: placeFrom(row),
  };
}

/** What a page charges and for what, as it was worked out when it was opened. */
export interface QuotedCheckout {
  readonly quote: CheckoutQuote;
  /** The plan's price for one interval, before tax. */
  readonly priceMinor: number;
  readonly currency: Currency;
  /** What the charge is for, as the page and the invoice say it. */
  readonly description: string;
}

/** The columns that hold it. */
export const quotedColumns = ({ quote, priceMinor, currency, description }: QuotedCheckout) => ({
  price_minor: priceMinor,
  collection: quote.collection,
  net_minor: quote.charge?.net ?? null,
  tax_minor: quote.charge && taxIn(quote.charge),
  total_minor: quote.charge?.total ?? null,
  tax_treatment: quote.charge?.treatment ?? null,
  renews_minor: quote.renewsMinor,
  period_start: iso(quote.period.start),
  period_end: iso(quote.period.end),
  anchor_day: quote.anchor,
  description,
  provider: providerFor(currency),
});

export interface ProviderPage {
  readonly mandateId: string | null;
  readonly linkId: string | null;
  readonly url: string;
  readonly expiresAt: Date;
}

/** Stores the page that was opened; false when the request was taken back meanwhile, so it must be closed. */
export async function openCheckout(
  db: Db,
  id: string,
  quoted: QuotedCheckout,
  page: ProviderPage,
  now: Date,
): Promise<boolean> {
  const columns = {
    ...quotedColumns(quoted),
    state: 'open',
    mandate_id: page.mandateId,
    link_id: page.linkId,
    url: page.url,
    expires_at: iso(page.expiresAt),
    opened_at: iso(now),
    // The first look comes after the usual while, not at once.
    checked_at: iso(now),
    claimed_at: null,
    error: null,
  };
  const rows = await db`
    update public.checkouts set ${db(columns)} where id = ${id} and state = 'requested' returning id`;
  return rows.length === 1;
}

/** Leaves a request for the next look, with what stood in the way. */
export async function releaseCheckout(db: Db, id: string, error: string): Promise<void> {
  await db`
    update public.checkouts set claimed_at = null, error = ${error.slice(0, 300)}
    where id = ${id} and state = 'requested'`;
}

/** Answers a request with why there is no page. */
export async function failCheckout(
  db: Db,
  id: string,
  problem: CheckoutProblem,
  error: string | null,
  now: Date,
): Promise<void> {
  await db`
    update public.checkouts
    set state = 'failed', problem = ${problem}, error = ${error?.slice(0, 300) ?? null}, claimed_at = null,
        settled_at = ${iso(now)}
    where id = ${id} and state = 'requested'`;
}

/** A page at the provider that can still be used. */
export interface OpenPage {
  readonly id: string;
  readonly workspaceId: string;
  /** What it is at the provider. */
  readonly at: { readonly kind: 'mandate' | 'link'; readonly id: string };
  /** What it charges; null when it only approves a mandate. */
  readonly totalMinor: number | null;
  readonly openedAt: Date;
  readonly expiresAt: Date;
  /**
   * Nobody should pay it any more: the plan was cancelled, the workspace is to be deleted, or the renewal it
   * asks for is on other terms now or paid for already.
   */
  readonly unwanted: boolean;
}

/** An open page is one of the two; the database holds it to that. */
type PageRow = {
  readonly id: string;
  readonly workspace_id: string;
  readonly total_minor: number | null;
  readonly opened_at: Date;
  readonly expires_at: Date;
  readonly unwanted: boolean;
} & (
  | { readonly mandate_id: string; readonly link_id: null }
  | { readonly mandate_id: null; readonly link_id: string }
);

const pageOf = (row: PageRow): OpenPage => ({
  id: row.id,
  workspaceId: row.workspace_id,
  at: row.link_id === null ? { kind: 'mandate', id: row.mandate_id } : { kind: 'link', id: row.link_id },
  totalMinor: row.total_minor,
  openedAt: row.opened_at,
  expiresAt: row.expires_at,
  unwanted: row.unwanted,
});

const pageColumns = (db: Db) => db`
  c.id, c.workspace_id, c.mandate_id, c.link_id, c.total_minor::float8 as total_minor, c.opened_at,
  c.expires_at, ${unwanted(db)} as unwanted`;

const unwanted = (db: Db) => db`
  exists (
    select 1
    from public.workspaces w
    left join public.subscriptions s on s.workspace_id = w.id
    where w.id = c.workspace_id and (
      w.status <> 'active'
      or (c.kind <> 'subscribe' and coalesce(s.cancel_at_period_end, false))
      or (c.kind in ('renewal', 'method') and (c.plan_id, c.interval, c.price_minor) is distinct from (
        coalesce(s.next_plan_id, s.plan_id), coalesce(s.next_interval, s.interval),
        coalesce(s.next_price_minor, s.price_minor)))
      or (c.kind = 'renewal' and c.period_start is distinct from s.paid_until)))`;

/** Takes up to `limit` open pages that are due for a look. */
export async function claimPages(db: Db, now: Date, limit: number): Promise<OpenPage[]> {
  const before = (ms: number) => iso(new Date(now.getTime() - ms));
  const rows = await db<PageRow[]>`
    with due as (
      select c.id from public.checkouts c
      where c.state = 'open' and (
        c.checked_at is null
        or c.checked_at <= ${before(LOOK_LATER_MS)}
        or (c.checked_at <= ${before(LOOK_SOON_MS)} and c.opened_at > ${before(LOOK_SOON_FOR_MS)})
        or (c.checked_at <= ${before(LOOK_LAST_MS)} and (c.expires_at <= ${iso(now)} or ${unwanted(db)}))
      )
      order by c.checked_at nulls first, c.id
      limit ${limit}
      for update skip locked)
    update public.checkouts c set checked_at = ${iso(now)}
    from due where c.id = due.id
    returning ${pageColumns(db)}`;
  return rows.map(pageOf);
}

/** The page a workspace has open. */
export async function openPageOf(db: Db, workspaceId: string): Promise<OpenPage | null> {
  const [row] = await db<PageRow[]>`
    select ${pageColumns(db)} from public.checkouts c
    where c.workspace_id = ${workspaceId} and c.state = 'open'`;
  return row ? pageOf(row) : null;
}

export interface ProviderIds {
  readonly mandateId: string | null;
  readonly linkId: string | null;
}

/** What one of the provider's ids is to us: a page that is open, or a mandate that a page set up. */
export async function findPage(
  db: Db,
  { mandateId, linkId }: ProviderIds,
): Promise<{ readonly open: OpenPage | null; readonly mandate: Mandate | null } | null> {
  const [row] = await db<(PageRow & { state: string; mandate_state: MandateLife | null })[]>`
    select ${pageColumns(db)}, c.state, c.mandate_state from public.checkouts c
    where c.mandate_id = ${mandateId} or c.link_id = ${linkId}`;
  if (!row) return null;
  const { id, mandate_id, mandate_state } = row;
  return {
    open: row.state === 'open' ? pageOf(row) : null,
    mandate:
      mandate_id && mandate_state && mandate_state !== 'ended'
        ? { pageId: id, mandateId: mandate_id, ending: mandate_state === 'ending' }
        : null,
  };
}

/** A page that was not used, and cannot be any more. */
export async function closeCheckout(
  db: Db,
  id: string,
  state: 'expired' | 'cancelled',
  now: Date,
): Promise<void> {
  await db`
    update public.checkouts set state = ${state}, settled_at = ${iso(now)} where id = ${id} and state = 'open'`;
}

/** A mandate that a customer approved and the provider may still charge. */
export interface Mandate {
  /** The page that set it up. */
  readonly pageId: string;
  readonly mandateId: string;
  /** We have replaced it, or the plan is over: the provider has to be told. */
  readonly ending: boolean;
}

/** Takes up to `limit` mandates that the provider has to stop. One that it did not is due again in a minute. */
export async function claimEndingMandates(db: Db, now: Date, limit: number): Promise<Mandate[]> {
  const rows = await db<{ id: string; mandate_id: string }[]>`
    with due as (
      select id from public.checkouts
      where mandate_state = 'ending'
        and (claimed_at is null or claimed_at <= ${iso(new Date(now.getTime() - LOOK_LAST_MS))})
      order by claimed_at nulls first, id
      limit ${limit}
      for update skip locked)
    update public.checkouts c set claimed_at = ${iso(now)}
    from due where c.id = due.id
    returning c.id, c.mandate_id`;
  return rows.map((row) => ({ pageId: row.id, mandateId: row.mandate_id, ending: true }));
}

/** The provider charges it no more. */
export async function mandateStopped(db: Db, pageId: string): Promise<void> {
  await db`
    update public.checkouts set mandate_state = 'ended', claimed_at = null
    where id = ${pageId} and mandate_state = 'ending'`;
}

/** A price that a mandate charges again and again, tax included. */
export interface RecurringTerms {
  readonly planId: string;
  readonly currency: Currency;
  readonly interval: Interval;
  readonly amountMinor: number;
}

/** The provider's id of a recurring price that we made before. */
export async function recurringPriceId(db: Db, terms: RecurringTerms): Promise<string | null> {
  const [row] = await db<{ provider_price_id: string }[]>`
    select provider_price_id from public.provider_prices
    where plan_id = ${terms.planId} and currency = ${terms.currency} and interval = ${terms.interval}
      and amount_minor = ${terms.amountMinor}`;
  return row?.provider_price_id ?? null;
}

/** Keeps the id of one that was just made, and gives back the one to use: another may have been first. */
export async function keepRecurringPrice(db: Db, terms: RecurringTerms, id: string): Promise<string> {
  await db`
    insert into public.provider_prices (plan_id, currency, interval, amount_minor, provider_price_id)
    values (${terms.planId}, ${terms.currency}, ${terms.interval}, ${terms.amountMinor}, ${id})
    on conflict do nothing`;
  return (await recurringPriceId(db, terms)) ?? id;
}

/** Forgets one that the provider does not know, as after a change of account. */
export async function forgetRecurringPrice(db: Db, id: string): Promise<void> {
  await db`delete from public.provider_prices where provider_price_id = ${id}`;
}

/** What the provider told us: which of its things changed. */
export interface BillingEvent extends ProviderIds {
  readonly id: string;
  readonly type: string;
  readonly at: string;
  readonly paymentId: string | null;
  readonly refundId: string | null;
}

/** Notes a message of the provider's, which may send it more than once; false when it was acted on before. */
export async function noteBillingEvent(db: Db, event: BillingEvent, now: Date): Promise<boolean> {
  const [row] = await db<{ handled: boolean }[]>`
    insert into public.webhook_events as e (
      id, type, occurred_at, mandate_id, link_id, payment_id, refund_id, received_at
    )
    values (${event.id}, ${event.type}, ${event.at}, ${event.mandateId}, ${event.linkId}, ${event.paymentId},
            ${event.refundId}, ${iso(now)})
    on conflict (id) do update set id = e.id
    returning e.handled_at is not null as handled`;
  return row?.handled === false;
}

export async function finishBillingEvent(db: Db, id: string, now: Date): Promise<void> {
  await db`
    update public.webhook_events set handled_at = ${iso(now)} where id = ${id} and handled_at is null`;
}
