import { DAY_MS, formatMoney } from '@cq/billing';
import { compareLedger, liveMandates, RECONCILED_FLAG, writeFlag } from '@cq/db/pipeline';
import { throwAny } from '../parts';
import { tellFounders, tellOfFailure, type BillingDeps } from './deps';
import { followMandate, TOKEN_MINOR } from './mandates';
import { readRefundsOfNight } from './refunds';

/*
 * The nightly comparison with Razorpay's books (step 15 section 4.2; F8-18): what it says of every mandate
 * that lives, and of every payment and refund of the last days, set beside ours. What we had missed is put
 * right where that is plain, as a renewal that was charged or money that was given back there; for the rest
 * the founders are told.
 */

/** Long enough that a night on which it could not be compared is made up for by the next. */
const LOOK_BACK_DAYS = 4;
/** What was paid just now may still be on its way to us. */
const ON_ITS_WAY_MS = 3_600_000;

export interface Reconciled {
  readonly mandates: number;
  readonly payments: number;
  /** What the founders were told of. */
  readonly differences: number;
}

export async function reconcileBilling(deps: BillingDeps): Promise<Reconciled | null> {
  const { db, provider, now, log } = deps;
  if (!provider) return null;
  const errors: unknown[] = [];

  const mandates = await liveMandates(db);
  for (const mandate of mandates)
    try {
      await followMandate(deps, provider, mandate);
    } catch (error) {
      errors.push(error);
    }

  const to = new Date(now().getTime() - ON_ITS_WAY_MS);
  const from = new Date(to.getTime() - LOOK_BACK_DAYS * DAY_MS);
  try {
    await readRefundsOfNight(deps, provider, { from, to: now() });
  } catch (error) {
    errors.push(error);
  }
  const listed = await provider.listPayments(from, to);
  if (!listed.ok) {
    if (listed.kind !== 'later') await tellOfFailure(deps, 'list its payments', listed);
    throwAny([...errors, new Error(`billing: ${listed.error}`)], 'the nightly comparison was not finished');
    return null;
  }
  // The token for approving a mandate goes back by itself, and a payment that failed is no money.
  const payments = listed.value
    .filter(
      ({ state, amountMinor }) => (state === 'captured' || state === 'refunded') && amountMinor > TOKEN_MINOR,
    )
    .map(({ id, ...payment }) => ({ ...payment, paymentId: id }));
  // A payment that was begun before the first day we listed may have been taken after it.
  const { unknown, refunds, missing } = await compareLedger(db, payments, {
    from: new Date(from.getTime() + DAY_MS),
    to,
  });

  for (const { paymentId, amountMinor, currency } of unknown)
    await tellFounders(
      deps,
      paymentId,
      `Razorpay took ${formatMoney(amountMinor, currency)} in payment ${paymentId}, and our books do not have it: look it up there by its note`,
      { payment_id: paymentId, amount_minor: amountMinor, currency },
    );
  for (const { paymentId, refundedMinor, oursMinor, currency } of refunds)
    await tellFounders(
      deps,
      `refund ${paymentId}`,
      `Razorpay gave back ${formatMoney(refundedMinor, currency)} of payment ${paymentId}, and our books say ${formatMoney(oursMinor, currency)}`,
      { payment_id: paymentId, refunded_minor: refundedMinor, ours_minor: oursMinor, currency },
    );
  let lost = 0;
  for (const paymentId of missing) {
    const read = await provider.readPayment(paymentId);
    if (read.ok || read.kind === 'later') continue;
    lost += 1;
    await tellFounders(
      deps,
      `missing ${paymentId}`,
      `Our books have payment ${paymentId}, and Razorpay does not know it: ${read.error}`,
      { payment_id: paymentId },
    );
  }

  throwAny(errors, 'several mandates or refunds could not be read');
  const result = {
    mandates: mandates.length,
    payments: payments.length,
    differences: unknown.length + refunds.length + lost,
  };
  await writeFlag(db, RECONCILED_FLAG, { ...result }, now());
  log.info(`billing: compared with Razorpay: ${JSON.stringify(result)}`);
  return result;
}
