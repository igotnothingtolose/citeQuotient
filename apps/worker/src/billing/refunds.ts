import { formatMoney } from '@cq/billing';
import { claimRefunds, delayRefund, noteRefund, refundsOnTheWay, refuseRefund } from '@cq/db/pipeline';
import type { PaymentProvider, Refund } from '@cq/payments';
import { tellFounders, tellOfFailure, type BillingDeps } from './deps';

/*
 * Money that goes back (step 15 section 4.10; F8-17). One of us decides it on /admin; the provider is asked
 * here, seconds later. What it says of a refund is put into our books whoever made it, so what somebody gave
 * back on Razorpay's own site is not given back here again.
 */

const REFUNDS_PER_LOOK = 20;

/** Asks the provider for the refunds that one of us decided on; how many it has taken on. */
export async function sendRefunds(deps: BillingDeps, errors: unknown[]): Promise<number> {
  const { db, provider, now } = deps;
  if (!provider) return 0;
  let sent = 0;
  for (const { id, paymentId, currency, amountMinor } of await claimRefunds(db, REFUNDS_PER_LOOK, now()))
    try {
      const answer = await provider.refund({ reference: id, paymentId, amountMinor });
      if (answer.ok) {
        await takeRefunds(deps, [answer.value]);
        sent += 1;
        continue;
      }
      const waits = answer.kind === 'later' || answer.kind === 'login';
      if (waits) await delayRefund(db, id, answer.error);
      else await refuseRefund(db, id, answer.error, now());
      if (answer.kind !== 'later')
        await tellOfFailure(
          deps,
          `give back ${formatMoney(amountMinor, currency)} of payment ${paymentId}`,
          answer,
        );
    } catch (error) {
      errors.push(error);
    }
  return sent;
}

/** Puts what the provider says of refunds into our books. Money that its customer did not get, we hear of. */
export async function takeRefunds(deps: BillingDeps, refunds: readonly Refund[]): Promise<void> {
  const { db, now } = deps;
  for (const refund of refunds)
    if ((await noteRefund(db, refund, now())) === 'lost')
      await tellFounders(
        deps,
        `refund ${refund.id}`,
        `A refund of payment ${refund.paymentId} did not reach its customer, who is still owed the money: refund ${refund.id}`,
        { payment_id: refund.paymentId, refund_id: refund.id, amount_minor: refund.amountMinor },
      );
}

/** Reads the refunds of a payment, or of a stretch of time. What cannot be read now is thrown. */
export async function readRefunds(
  deps: BillingDeps,
  provider: PaymentProvider,
  of: Parameters<PaymentProvider['listRefunds']>[0],
): Promise<void> {
  const refunds = await provider.listRefunds(of);
  if (refunds.ok) return takeRefunds(deps, refunds.value);
  if (refunds.kind !== 'later') await tellOfFailure(deps, 'list its refunds', refunds);
  throw new Error(`billing: ${refunds.error}`);
}

/** The refunds of the last days, whoever made them, and those that are still on their way to a customer. */
export async function readRefundsOfNight(
  deps: BillingDeps,
  provider: PaymentProvider,
  between: { readonly from: Date; readonly to: Date },
): Promise<void> {
  await readRefunds(deps, provider, between);
  for (const paymentId of await refundsOnTheWay(deps.db)) await readRefunds(deps, provider, paymentId);
}
