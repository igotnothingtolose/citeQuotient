import { chargeIsLate } from '@cq/billing';
import {
  applyRenewal,
  claimCollecting,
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

/**
 * Reads a mandate and acts on what it says, and gives it back. What the provider could not say is thrown, to
 * be asked again; null when asking again would not help.
 */
export async function followMandate(
  deps: BillingDeps,
  provider: PaymentProvider,
  mandate: Mandate,
): Promise<ProviderMandate | null> {
  const { pageId, mandateId } = mandate;
  const read = await provider.readMandate(mandateId);
  if (read.ok) {
    await applyMandate(deps, provider, pageId, read.value);
    return read.value;
  }
  if (read.kind === 'later') throw new Error(`billing: ${read.error}`);
  if (read.kind === 'gone') await disown(deps, mandate);
  else await tellOfFailure(deps, `show the mandate ${mandateId}`, read);
  return null;
}

/**
 * The account does not know the mandate, so it belongs to another one of ours and only a founder can stop it
 * there. To us it has ended: its renewals are asked for by a page.
 */
async function disown(deps: BillingDeps, { pageId, mandateId }: Mandate): Promise<void> {
  await tellFounders(
    deps,
    `mandate ${mandateId}`,
    `The mandate ${mandateId} is not one of this Razorpay account: check that it is cancelled where it was made`,
  );
  await noteMandate(deps.db, pageId, 'ended', deps.now());
}

/**
 * The mandates whose charge is due and not on record are read now and then, in case the provider's message
 * did not reach us. One that says nothing for two days counts as not paid.
 */
export async function collectDue(deps: BillingDeps, errors: unknown[]): Promise<number> {
  const { db, provider, now, log } = deps;
  if (!provider) return 0;
  let read = 0;
  for (const due of await claimCollecting(db, now(), MANDATES_PER_LOOK))
    try {
      const mandate = await followMandate(deps, provider, due);
      if (mandate && chargeIsLate(due.dueAt, mandate.nextChargeAt, now()))
        await noteMandate(db, due.pageId, 'failing', now());
      read += 1;
    } catch (error) {
      log.warn(`billing: the mandate of the page ${due.pageId} could not be read`);
      errors.push(error);
    }
  return read;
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

async function stopMandate(deps: BillingDeps, provider: PaymentProvider, mandate: Mandate): Promise<boolean> {
  const { pageId, mandateId } = mandate;
  const ended = await provider.endMandate(mandateId);
  if (ended.ok) {
    // What it charged before it stopped was paid for nothing, and goes back.
    await applyMandate(deps, provider, pageId, ended.value);
    await mandateStopped(deps.db, pageId);
    return true;
  }
  if (ended.kind === 'gone') {
    await disown(deps, mandate);
    return true;
  }
  if (ended.kind !== 'later') await tellOfFailure(deps, `stop the mandate ${mandateId}`, ended);
  return false;
}
