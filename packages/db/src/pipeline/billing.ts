import {
  chargeWords,
  dayOf,
  foundingUntil,
  periodFrom,
  taxedAs,
  taxOn,
  type CheckoutKind,
  type Collection,
  type Currency,
  type Day,
  type MandateLife,
  type Period,
  type Provider,
  type Taxed,
  type TaxTreatment,
} from '@cq/billing';
import { quotedColumns, type QuotedCheckout } from './checkouts';
import { atomic, iso, type Db } from './db';
import {
  audit,
  changeSubscription,
  endPlan,
  fallBehind,
  giveUpMandate,
  holdPlan,
  isPaying,
  isUnpaid,
  NO_CHANGE_WAITS,
  PAID_UP,
  periodColumns,
  placeOf,
  planDetails,
  rollOver,
  sameTerms,
  termsColumns,
  type Billed,
  type Columns,
  type HeldPlan,
  type PlanTerms,
} from './plan';

/**
 * What a payment does to a plan (step 15 sections 4.2, 4.5 and 4.7; F8-09 to F8-11, F8-13, F8-18). Each of
 * these runs in one transaction that holds the workspace, its subscription and the page, in the order the
 * web app's functions take them: the plan, the ledger, the founding place and the audit log change together
 * or not at all. A payment is told by the provider's id, so hearing of it twice changes nothing.
 *
 * Money that fits nothing is never forced on a plan. The ledger keeps it as paid for nothing (`applied`
 * false) and the caller tells the founders, who give it back.
 */

/** A payment the provider took. */
export interface TakenPayment {
  readonly paymentId: string;
  readonly currency: Currency;
  /** Tax included. */
  readonly amountMinor: number;
  readonly paidAt: Date;
  /** "Visa card ending 4366", "UPI". */
  readonly method: string;
  /** What the provider keeps, in the currency it settles in; null until it says so. */
  readonly fee: { readonly currency: Currency; readonly minor: number; readonly taxMinor: number } | null;
}

/**
 * - `applied`: the workspace has what was paid for;
 * - `known`: nothing changed: the payment is on record already, or there was nothing to apply;
 * - `stray`: money that paid for nothing.
 */
export interface Applied {
  readonly outcome: 'applied' | 'known' | 'stray';
  /** The founding price was promised and is kept, though all of its places had gone by then. */
  readonly beyondFounding?: boolean;
}

const KNOWN: Applied = { outcome: 'known' };
const STRAY: Applied = { outcome: 'stray' };

interface Page extends PlanTerms {
  readonly id: string;
  readonly kind: CheckoutKind;
  readonly currency: Currency;
  readonly requested_by: string | null;
  readonly state: string;
  readonly collection: Collection;
  readonly net_minor: number | null;
  readonly tax_minor: number | null;
  readonly total_minor: number | null;
  readonly tax_treatment: TaxTreatment | null;
  readonly period_start: Date;
  readonly period_end: Date;
  readonly anchor_day: number;
  readonly description: string;
  readonly provider: Provider;
  readonly mandate_id: string | null;
  readonly mandate_state: MandateLife | null;
}

/** A page, held with its workspace and that workspace's plan. */
interface Held extends HeldPlan {
  readonly page: Page;
}

/** Takes hold of a page with its workspace and subscription, so nothing else changes them meanwhile. */
async function hold(tx: Db, pageId: string): Promise<Held | null> {
  const [found] = await tx<{ workspace_id: string }[]>`
    select workspace_id from public.checkouts where id = ${pageId}`;
  const plan = found && (await holdPlan(tx, found.workspace_id));
  if (!plan) return null;
  const [page] = await tx<Page[]>`
    select c.id, c.kind, c.plan_id, p.name as plan_name, c.interval, c.price_minor::float8 as price_minor,
           c.founding, c.currency, c.requested_by, c.state, c.collection, c.net_minor::float8 as net_minor,
           c.tax_minor::float8 as tax_minor, c.total_minor::float8 as total_minor, c.tax_treatment,
           c.period_start, c.period_end, c.anchor_day::int as anchor_day, c.description, c.provider,
           c.mandate_id, c.mandate_state
    from public.checkouts c
    join public.plans p on p.id = c.plan_id
    where c.id = ${pageId}
    for update of c`;
  return page ? { ...plan, page } : null;
}

/** What a payment's row in the ledger says it was for. */
interface LedgerLine {
  readonly kind: CheckoutKind;
  readonly terms: PlanTerms;
  readonly description: string;
  readonly period: Period;
  readonly taxed: Taxed;
  readonly applied: boolean;
}

async function writePayment(
  tx: Db,
  { workspaceId, page }: Held,
  payment: TakenPayment,
  line: LedgerLine,
): Promise<void> {
  const { terms, taxed, period } = line;
  await tx`
    insert into public.payments ${tx({
      workspace_id: workspaceId,
      checkout_id: page.id,
      applied: line.applied,
      kind: line.kind,
      plan_id: terms.plan_id,
      interval: terms.interval,
      founding: terms.founding,
      description: line.description,
      ...periodColumns(period),
      currency: payment.currency,
      tax_treatment: taxed.treatment,
      net_minor: taxed.net,
      cgst_minor: taxed.cgst,
      sgst_minor: taxed.sgst,
      igst_minor: taxed.igst,
      total_minor: taxed.total,
      provider: page.provider,
      provider_payment_id: payment.paymentId,
      method_label: payment.method.slice(0, 80),
      fee_currency: payment.fee?.currency ?? null,
      fee_minor: payment.fee?.minor ?? null,
      fee_tax_minor: payment.fee?.taxMinor ?? null,
      paid_at: iso(payment.paidAt),
    })}`;
}

const isKnown = async (tx: Db, paymentId: string): Promise<boolean> =>
  (await tx`select 1 from public.payments where provider_payment_id = ${paymentId}`).length > 0;

/** Which of these payments are not on record yet. */
export async function unknownPayments(db: Db, paymentIds: readonly string[]): Promise<ReadonlySet<string>> {
  if (paymentIds.length === 0) return new Set();
  const rows = await db<{ id: string }[]>`
    select id from unnest(${db.array([...paymentIds])}::text[]) as t (id)
    where not exists (select 1 from public.payments p where p.provider_payment_id = t.id)`;
  return new Set(rows.map((row) => row.id));
}

/**
 * Takes the workspace's founding place with its first payment at that price (section 4.5), and says until
 * which day the price is kept. A place that was held for it and given away since, because the payment took
 * longer than the page was open, is made up for by another; when none is left the price is kept all the same.
 */
async function takeFoundingPlace(
  tx: Db,
  workspaceId: string,
  paidAt: Date,
  now: Date,
): Promise<{ readonly until: Day; readonly beyond: boolean }> {
  await tx`select pg_advisory_xact_lock(hashtextextended('founding_places', 0))`;
  const [place] = await tx<{ place: number; locked_until: Day | null }[]>`
    select place::int as place, locked_until::text as locked_until
    from public.founding_places
    where workspace_id = ${workspaceId}
       or (taken_at is null and (held_until is null or held_until <= ${iso(now)}))
    order by workspace_id = ${workspaceId} desc nulls last, place
    limit 1`;
  if (place?.locked_until) return { until: place.locked_until, beyond: false };
  const until = foundingUntil(dayOf(paidAt));
  if (!place) return { until, beyond: true };
  await tx`
    update public.founding_places
    set workspace_id = ${workspaceId}, taken_at = ${iso(paidAt)}, held_until = null,
        locked_until = ${until}
    where place = ${place.place}`;
  return { until, beyond: false };
}

const methodColumn = (method: string | null): Columns =>
  method === null ? {} : { method_label: method.slice(0, 80) };

/** "Agency Starter, 21 Dec 2026 – 20 Jan 2027". */
const periodDescription = (
  terms: PlanTerms,
  kind: 'subscribe' | 'renewal',
  period: Period,
  currency: Currency,
): string =>
  chargeWords({
    kind,
    planName: terms.plan_name,
    fromName: null,
    period,
    left: null,
    days: null,
    creditMinor: null,
    currency,
  });

/** Whether what a page is for can still be had. */
function stillFits({ active, byDeal, page }: Held, sub: Billed | null, now: Date): boolean {
  if (!active) return false;
  switch (page.kind) {
    case 'subscribe':
      return !isPaying(sub) && !byDeal;
    case 'upgrade':
      return (
        sub?.status === 'active' &&
        now < sub.period_end &&
        sub.paid_until.getTime() === sub.period_end.getTime() &&
        !(page.plan_id === sub.plan_id && page.interval === sub.interval)
      );
    case 'renewal':
      return (
        (isPaying(sub) || sub?.status === 'paused') &&
        sub.paid_until.getTime() === page.period_start.getTime()
      );
    case 'method':
      return isPaying(sub);
  }
}

/** What a page changes on the subscription, and what the audit log says of it. */
interface Change {
  readonly columns: Columns;
  readonly action: string;
  readonly details: Readonly<Record<string, unknown>>;
}

interface Bought {
  readonly paidAt: Date;
  readonly period: Period;
  readonly anchor: number;
  readonly foundingUntil: Day | null;
  /** How the renewals are collected from now on. */
  readonly collected: Columns;
}

function changeOf(page: Page, sub: Billed | null, bought: Bought): Change {
  const { paidAt, period, anchor, foundingUntil: until, collected } = bought;
  const plan = planDetails(page);
  switch (page.kind) {
    case 'subscribe':
      return {
        columns: {
          ...PAID_UP,
          ...termsColumns(page, until),
          currency: page.currency,
          started_at: iso(paidAt),
          ...periodColumns(period),
          anchor_day: anchor,
          paid_until: iso(period.end),
          ...collected,
          provider_customer_id: null,
          cancel_at_period_end: false,
          cancel_reason: null,
          ...NO_CHANGE_WAITS,
        },
        action: 'subscription.started',
        details: { ...plan, founding: page.founding },
      };
    case 'upgrade':
      return {
        columns: {
          ...termsColumns(page, until),
          // A year paid at once starts today; otherwise the period stays as it is.
          ...(sub?.interval === page.interval
            ? {}
            : { ...periodColumns(period), anchor_day: anchor, paid_until: iso(period.end) }),
          ...collected,
          ...NO_CHANGE_WAITS,
        },
        action: 'subscription.upgraded',
        details: { ...plan, from: sub?.plan_id, from_name: sub?.plan_name },
      };
    case 'renewal':
      return {
        columns: {
          ...PAID_UP,
          ...(sub ? renewedTerms(sub, page, period) : {}),
          paid_until: iso(period.end),
          ...collected,
        },
        action: 'subscription.renewed',
        details: { ...plan, until: iso(period.end) },
      };
    case 'method':
      return { columns: collected, action: 'subscription.method_changed', details: {} };
  }
}

/**
 * The period that a renewal paid for is on the terms it was paid at. When the workspace is in that period
 * already, those are its terms now; else they wait for it, unless nothing changes.
 */
function renewedTerms(sub: Billed, page: Page, period: Period): Columns {
  if (sub.paid_until > sub.period_start) {
    if (sameTerms(page, sub)) return NO_CHANGE_WAITS;
    return {
      next_plan_id: page.plan_id,
      next_interval: page.interval,
      next_founding: page.founding,
      next_price_minor: page.price_minor,
    };
  }
  return {
    ...termsColumns(page, sub.founding_until),
    ...periodColumns(period),
    ...(sub.next && sameTerms(sub.next, page) ? NO_CHANGE_WAITS : {}),
  };
}

interface PageUsed {
  /** What was paid on it; null when it only approved a mandate. */
  readonly payment: TakenPayment | null;
  /** What the mandate charges from now on, or what it was paid with. */
  readonly method: string | null;
  /** Whether the mandate it set up can still be charged. */
  readonly mandateLives: boolean;
}

/** A customer used a page: gives the workspace what it was for. */
export async function applyPage(db: Db, pageId: string, used: PageUsed, now: Date): Promise<Applied> {
  return atomic(db, async (tx) => {
    const held = await hold(tx, pageId);
    if (used.payment && (await isKnown(tx, used.payment.paymentId))) return KNOWN;
    // The workspace is gone, and its pages with it.
    if (!held) return used.payment ? STRAY : KNOWN;
    return applyHeld(tx, held, used, now);
  });
}

/**
 * Gives a workspace what it asked for when that costs nothing now and is not paid by a mandate, so there is
 * no page to open: a bigger plan on the last day of a period.
 */
export async function applyWithoutPage(
  db: Db,
  pageId: string,
  quoted: QuotedCheckout,
  now: Date,
): Promise<Applied> {
  return atomic(db, async (tx) => {
    // The workspace first, as everywhere: the page alone would be held against the web app's functions.
    if ((await hold(tx, pageId))?.page.state !== 'requested') return KNOWN;
    await tx`update public.checkouts set ${tx(quotedColumns(quoted))} where id = ${pageId}`;
    const held = await hold(tx, pageId);
    if (!held) return KNOWN;
    const page = { ...held.page, state: 'open' };
    return applyHeld(tx, { ...held, page }, { payment: null, method: null, mandateLives: false }, now);
  });
}

async function applyHeld(tx: Db, held: Held, used: PageUsed, now: Date): Promise<Applied> {
  const { workspaceId, page } = held;
  const { payment } = used;
  const asAsked =
    (payment?.amountMinor ?? null) === page.total_minor &&
    (payment === null || payment.currency === page.currency);
  const sub = held.sub && (await rollOver(tx, workspaceId, held.sub, now));
  const lives = used.mandateLives && page.mandate_id !== null;
  const taxed =
    page.net_minor === null || page.tax_minor === null || page.tax_treatment === null
      ? null
      : taxedAs(page.tax_treatment, page.net_minor, page.tax_minor);

  if (page.state !== 'open' || !asAsked || !stillFits(held, sub, now)) {
    if (payment && asAsked && taxed)
      await writePayment(tx, held, payment, {
        kind: page.kind,
        terms: page,
        description: page.description,
        period: { start: page.period_start, end: page.period_end },
        taxed,
        applied: false,
      });
    if (page.state === 'open')
      await tx`
        update public.checkouts
        set state = 'failed', problem = 'changed', settled_at = ${iso(now)}, claimed_at = null,
            mandate_state = ${lives ? 'ending' : null}
        where id = ${page.id}`;
    return payment ? STRAY : KNOWN;
  }

  const paidAt = payment?.paidAt ?? now;
  const starts = page.kind === 'subscribe';
  // A first period starts on the day it was paid for, which may be the day after the page was opened.
  const period = starts
    ? periodFrom(dayOf(paidAt), page.interval)
    : { start: page.period_start, end: page.period_end };
  const anchor = starts ? Number(dayOf(paidAt).slice(8)) : page.anchor_day;
  const description = starts ? periodDescription(page, 'subscribe', period, page.currency) : page.description;
  const place =
    page.founding && (starts || page.kind === 'upgrade')
      ? await takeFoundingPlace(tx, workspaceId, paidAt, now)
      : null;
  const { columns, action, details } = changeOf(page, sub, {
    paidAt,
    period,
    anchor,
    foundingUntil: place?.until ?? sub?.founding_until ?? null,
    collected: {
      collection: page.collection,
      provider: page.provider,
      provider_subscription_id: lives ? page.mandate_id : null,
      ...methodColumn(payment?.method ?? used.method),
    },
  });
  if (starts)
    await tx`
      insert into public.subscriptions ${tx({ workspace_id: workspaceId, ...columns })}
      on conflict (workspace_id) do update set ${tx({ ...columns, updated_at: iso(now) })}`;
  else await changeSubscription(tx, workspaceId, columns, now);
  await audit(tx, workspaceId, page.requested_by, action, details);

  if (payment && taxed)
    await writePayment(tx, held, payment, {
      kind: page.kind,
      terms: page,
      description,
      period,
      taxed,
      applied: true,
    });
  const mandate: MandateLife | null = page.mandate_id === null ? null : lives ? 'live' : 'ended';
  await tx`
    update public.checkouts
    set state = 'done', settled_at = ${iso(now)}, mandate_state = ${mandate}, claimed_at = null, description = ${description},
        ${tx({ ...periodColumns(period), anchor_day: anchor })}
    where id = ${page.id}`;
  // The renewals are this page's from now on.
  await tx`
    update public.checkouts set mandate_state = 'ending', claimed_at = null
    where workspace_id = ${workspaceId} and id <> ${page.id} and mandate_state = 'live'`;
  return place?.beyond ? { outcome: 'applied', beyondFounding: true } : { outcome: 'applied' };
}

/**
 * The provider charged a mandate by itself: the period after the last one that is paid for is paid. `pageId`
 * is the page that set the mandate up.
 */
export async function applyRenewal(
  db: Db,
  pageId: string,
  payment: TakenPayment,
  now: Date,
): Promise<Applied> {
  return atomic(db, async (tx) => {
    const held = await hold(tx, pageId);
    if (await isKnown(tx, payment.paymentId)) return KNOWN;
    if (!held) return STRAY;
    const { workspaceId, page } = held;
    const sub = held.sub && (await rollOver(tx, workspaceId, held.sub, now));
    const place = await placeOf(tx, workspaceId);
    const taxedFor = (terms: PlanTerms): Taxed | null => {
      const taxed = place && taxOn(terms.price_minor, place);
      return taxed?.total === payment.amountMinor && payment.currency === page.currency ? taxed : null;
    };

    // A plan that was cancelled still pays for the period it is in, and for none after it.
    const ours =
      (isPaying(sub) || sub?.status === 'paused') &&
      !(sub.cancel_at_period_end && sub.paid_until >= sub.period_end) &&
      page.mandate_state === 'live' &&
      sub.provider_subscription_id === page.mandate_id;
    // A charge that comes before its period has begun is for what the plan becomes then.
    const terms = ours ? (sub.paid_until > sub.period_start ? (sub.next ?? sub) : sub) : null;
    const taxed = terms && taxedFor(terms);
    if (!sub || !terms || !taxed) {
      const own = taxedFor(page);
      if (own)
        await writePayment(tx, held, payment, {
          kind: 'renewal',
          terms: page,
          description: `${page.plan_name}: a charge that was not due`,
          period: { start: page.period_start, end: page.period_end },
          taxed: own,
          applied: false,
        });
      return STRAY;
    }

    const period = periodFrom(dayOf(sub.paid_until), terms.interval, sub.anchor_day);
    await writePayment(tx, held, payment, {
      kind: 'renewal',
      terms,
      description: periodDescription(terms, 'renewal', period, payment.currency),
      period,
      taxed,
      applied: true,
    });
    await changeSubscription(
      tx,
      workspaceId,
      { ...PAID_UP, paid_until: iso(period.end), ...methodColumn(payment.method) },
      now,
    );
    await audit(tx, workspaceId, null, 'subscription.renewed', {
      ...planDetails(terms),
      until: iso(period.end),
    });
    return { outcome: 'applied' };
  });
}

/**
 * What the provider says of a mandate that a page set up.
 * - `failing`: the renewal was not paid and the provider tries again. The days of section 4.8 count from now.
 * - `halted`: it has given up. That mandate is of no use any more, so the renewal is asked for by a page.
 * - `ended` and `expired`: the customer or their bank took it back, so the next renewal is asked for too.
 *
 * True when that changed something.
 */
export async function noteMandate(
  db: Db,
  pageId: string,
  state: 'failing' | 'halted' | 'ended' | 'expired',
  now: Date,
): Promise<boolean> {
  return atomic(db, async (tx) => {
    const held = await hold(tx, pageId);
    if (!held || held.page.mandate_state === null || held.page.mandate_state === 'ended') return false;
    const { workspaceId, page } = held;
    const sub = held.sub && (await rollOver(tx, workspaceId, held.sub, now));
    const isIts = isPaying(sub) && sub.provider_subscription_id === page.mandate_id;
    if (state === 'ended' || state === 'expired') {
      await tx`
        update public.checkouts set mandate_state = 'ended', claimed_at = null where id = ${pageId}`;
      if (isIts) await changeSubscription(tx, workspaceId, { provider_subscription_id: null }, now);
      return true;
    }
    if (!isIts || !isUnpaid(sub)) return false;
    // Cancelled while the bank was being asked: it is not asked again.
    if (sub.cancel_at_period_end) {
      await endPlan(tx, workspaceId, sub, now);
      return true;
    }
    const wasPaidUp = sub.status === 'active';
    if (wasPaidUp) await fallBehind(tx, workspaceId, sub, now);
    if (state === 'halted') await giveUpMandate(tx, workspaceId, now);
    return wasPaidUp || state === 'halted';
  });
}
