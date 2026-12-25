import {
  applyRenewal,
  claimEndingMandates,
  mandateStopped,
  noteMandate,
  unknownPayments,
  type Mandate,
} from '@cq/db/pipeline';
import type { Mandate as ProviderMandate, PaymentProvider } from '@cq/payments';
import { takenPayment, tellFounders, tellOfFailure, tellOfPayment, type BillingDeps } from './deps';

/*
 * The mandates that pay for renewals (step 15 sections 4.2 and 4.8; F8-09, F8-14): a saved card or UPI
 * AutoPay that the provider charges by itself. What it says of one is always read afresh, whatever made us
 * look.
 */

const MANDATES_PER_LOOK = 20;

/**
 * Approving a mandate that charges nothing yet costs a token of 5 rupees, which Razorpay gives back by
 * itself. Everything we sell costs more.
 */
export const TOKEN_MINOR = 500;

/** What the provider says of a mandate now: the renewals it charged, and whether it still can. */
export async function applyMandate(
  deps: BillingDeps,
  provider: PaymentProvider,
  pageId: string,
  mandate: ProviderMandate,
): Promise<void> {
  const { db, now } = deps;
  const unknown = await unknownPayments(
    db,
    mandate.charges.map((charge) => charge.paymentId),
  );
  for (const charge of mandate.charges) {
    if (!unknown.has(charge.paymentId) || charge.amountMinor <= TOKEN_MINOR) continue;
    const payment = await takenPayment(provider, charge);
    await tellOfPayment(deps, await applyRenewal(db, pageId, payment, now()), payment);
  }
  const { state } = mandate;
  if (state === 'failing' || state === 'halted' || state === 'ended' || state === 'expired')
    await noteMandate(db, pageId, state, now());
}

/** Reads a mandate and acts on what it says; what the provider could not say is thrown, to be asked again. */
export async function followMandate(
  deps: BillingDeps,
  provider: PaymentProvider,
  { pageId, mandateId }: Mandate,
): Promise<void> {
  const read = await provider.readMandate(mandateId);
  if (read.ok) return applyMandate(deps, provider, pageId, read.value);
  if (read.kind === 'later') throw new Error(`billing: ${read.error}`);
  await tellOfFailure(deps, `show the mandate ${mandateId}`, read);
}

/**
 * Has the provider stop the mandates that were replaced, or whose plan is over. One that it cannot stop now
 * is due again in a minute: until it is stopped, somebody may be charged for what they no longer have.
 */
export async function stopMandates(deps: BillingDeps, errors: unknown[]): Promise<number> {
  const { db, provider, now, log } = deps;
  if (!provider) return 0;
  let stopped = 0;
  for (const mandate of await claimEndingMandates(db, now(), MANDATES_PER_LOOK))
    try {
      if (await stopMandate(deps, provider, mandate)) stopped += 1;
    } catch (error) {
      log.warn(`billing: the mandate of the page ${mandate.pageId} could not be stopped`);
      errors.push(error);
    }
  return stopped;
}

async function stopMandate(
  deps: BillingDeps,
  provider: PaymentProvider,
  { pageId, mandateId }: Mandate,
): Promise<boolean> {
  const { db } = deps;
  const ended = await provider.endMandate(mandateId);
  if (ended.ok) {
    // What it charged before it stopped was paid for nothing, and goes back.
    await applyMandate(deps, provider, pageId, ended.value);
    await mandateStopped(db, pageId);
    return true;
  }
  if (ended.kind === 'later') return false;
  await tellOfFailure(deps, `stop the mandate ${mandateId}`, ended);
  // One it does not know belongs to another account of ours: only a founder can stop it there.
  if (ended.kind !== 'gone') return false;
  await tellFounders(
    deps,
    `mandate ${mandateId}`,
    `The mandate ${mandateId} is not one of this Razorpay account: check that it is cancelled where it was made`,
  );
  await mandateStopped(db, pageId);
  return true;
}
