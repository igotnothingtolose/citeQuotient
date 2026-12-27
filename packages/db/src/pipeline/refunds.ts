import type { Currency } from '@cq/billing';
import { atomic, iso, type Db } from './db';
import { audit, holdPlan, isPaying, takePlanBack } from './plan';

/**
 * Money that goes back (step 15 sections 4.2 and 4.10; F8-17, F8-18). A refund is in our books from the moment
 * the provider has taken it on: then the payment counts as given back, and the plan it paid for ends if one of
 * us said so, together or not at all. One that somebody made on the provider's own site is taken in as well,
 * so nobody gives the same money back here again.
 */

export interface RefundToAsk {
  /** Ours; the provider is given it as its reference. */
  readonly id: string;
  /** The payment, by the provider's id. */
  readonly paymentId: string;
  readonly currency: Currency;
  readonly amountMinor: number;
}

/** Takes the refunds to ask the provider for; one it has not answered comes back later and later. */
export async function claimRefunds(db: Db, limit: number, now: Date): Promise<RefundToAsk[]> {
  const rows = await db<{ id: string; payment_id: string; currency: Currency; amount: number }[]>`
    with due as (
      select r.id
      from public.refunds r
      where r.state = 'requested'
        and (r.asked_at is null
          or r.asked_at <= ${iso(now)}::timestamptz - least(r.attempts, 60) * interval '1 minute')
      order by r.requested_at, r.id
      limit ${limit}
      for update skip locked
    )
    update public.refunds r
    set asked_at = ${iso(now)}, attempts = least(r.attempts + 1, 1000)
    from due, public.payments p
    where r.id = due.id and p.id = r.payment_id
    returning r.id, p.provider_payment_id as payment_id, p.currency, r.amount_minor::float8 as amount`;
  return rows.map(({ id, payment_id, currency, amount }) => ({
    id,
    paymentId: payment_id,
    currency,
    amountMinor: amount,
  }));
}

/** The provider did not answer, so it is asked again; /admin shows why it waits. */
export async function delayRefund(db: Db, id: string, error: string): Promise<void> {
  await db`update public.refunds set error = ${error} where id = ${id} and state = 'requested'`;
}

/** The provider will not do it. Nothing went back, and the books stay as they are. */
export async function refuseRefund(db: Db, id: string, error: string, now: Date): Promise<void> {
  await db`
    update public.refunds set state = 'refused', settled_at = ${iso(now)}, error = ${error}
    where id = ${id} and state = 'requested'`;
}

/** What the provider says of a refund. */
export interface ProviderRefund {
  readonly id: string;
  /** Ours, if it was asked for here. */
  readonly reference: string | null;
  readonly paymentId: string;
  readonly state: 'pending' | 'done' | 'failed';
  readonly amountMinor: number;
  readonly createdAt: Date;
}

/**
 * - `taken`: our books have it from now on;
 * - `lost`: the customer did not get the money. It is still owed to them if it was in our books;
 * - `known`: it told us nothing new, or is about no payment of ours.
 */
export type RefundNews = 'taken' | 'lost' | 'known';

/** The credit note's reason when the provider is all we have it from. */
const MADE_THERE = 'Refunded by our team';
const NOT_DONE = 'Razorpay could not complete it';

/** Puts what the provider says of a refund into our books. */
export async function noteRefund(db: Db, refund: ProviderRefund, now: Date): Promise<RefundNews> {
  const settled = refund.state === 'pending' ? null : iso(now);
  return atomic(db, async (tx) => {
    const [payment] = await tx<{ id: string; workspace_id: string; period_start: Date }[]>`
      select id, workspace_id, period_start from public.payments
      where provider_payment_id = ${refund.paymentId}`;
    if (!payment) return 'known';
    // The workspace first, as whatever changes a plan takes hold of them.
    const plan = await holdPlan(tx, payment.workspace_id);
    await tx`select 1 from public.payments where id = ${payment.id} for update`;
    const [ours] = await tx<{ id: string; state: string; ends_plan: boolean; requested_by: string | null }[]>`
      select id, state, ends_plan, requested_by from public.refunds
      where payment_id = ${payment.id}
        and (provider_refund_id = ${refund.id} or id::text = ${refund.reference})`;

    if (ours?.state === 'sent' && settled !== null) {
      const [state, error] = refund.state === 'done' ? ['done', null] : ['returned', NOT_DONE];
      await tx`
        update public.refunds set state = ${state}, settled_at = ${settled}, error = ${error}
        where id = ${ours.id}`;
      return state === 'done' ? 'known' : 'lost';
    }
    if (ours && ours.state !== 'requested' && ours.state !== 'refused') return 'known';
    if (refund.state === 'failed') {
      if (ours?.state !== 'requested') return 'known';
      await refuseRefund(tx, ours.id, NOT_DONE, now);
      return 'lost';
    }

    const sent = {
      state: settled === null ? 'sent' : 'done',
      provider_refund_id: refund.id,
      sent_at: iso(refund.createdAt),
      settled_at: settled,
      error: null,
    };
    if (ours) await tx`update public.refunds set ${tx(sent)} where id = ${ours.id}`;
    else
      await tx`
        insert into public.refunds ${tx({
          ...sent,
          workspace_id: payment.workspace_id,
          payment_id: payment.id,
          amount_minor: refund.amountMinor,
          reason: MADE_THERE,
          requested_at: iso(refund.createdAt),
        })}`;
    await tx`
      update public.payments set refunded_minor = refunded_minor + ${refund.amountMinor}
      where id = ${payment.id}`;
    const [invoice] = await tx<{ number: string }[]>`
      select number from public.invoices where payment_id = ${payment.id}`;
    const by = ours?.requested_by ?? null;
    await audit(tx, payment.workspace_id, by, 'payment.refunded', invoice ? { invoice: invoice.number } : {});
    if (ours?.ends_plan && plan?.sub && isPaying(plan.sub))
      await takePlanBack(tx, payment.workspace_id, plan.sub, payment.period_start, by, now);
    return 'taken';
  });
}

/** The payments, by the provider's id, with a refund that has not reached the customer's bank yet. */
export async function refundsOnTheWay(db: Db): Promise<string[]> {
  const rows = await db<{ id: string }[]>`
    select distinct p.provider_payment_id as id
    from public.refunds r join public.payments p on p.id = r.payment_id
    where r.state = 'sent'
    order by 1`;
  return rows.map((row) => row.id);
}
