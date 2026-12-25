import { findPage, finishBillingEvent, noteBillingEvent } from '@cq/db/pipeline';
import type { PaymentEvent } from '@cq/payments';
import type { BillingDeps } from './deps';
import { followMandate } from './mandates';
import { lookAtPage } from './pages';

/*
 * Razorpay's messages (step 15 section 4.2; F8-18). The pingback service checked their signature and passed
 * on the ids. A message is only a nudge: the present state is read from Razorpay, so one that comes twice,
 * late or out of order does no harm (S15-17).
 */

export interface PaymentEventResult {
  /** `known`: acted on before; `nothing`: about nothing of ours. */
  readonly outcome: 'followed' | 'known' | 'nothing';
}

/** Acts on one message. What Razorpay cannot say now is thrown, so the job comes back later. */
export async function followPaymentEvent(
  deps: BillingDeps,
  event: PaymentEvent,
): Promise<PaymentEventResult> {
  const { db, provider, now } = deps;
  if (!provider) throw new Error('billing: Razorpay sent a message, and the worker has no keys to read more');
  if (!(await noteBillingEvent(db, event, now()))) return { outcome: 'known' };
  const page = await findPage(db, event);
  if (page?.open && (await lookAtPage(deps, provider, page.open)) === null)
    throw new Error('billing: Razorpay could not show the payment page');
  if (page?.mandate) await followMandate(deps, provider, page.mandate);
  await finishBillingEvent(db, event.id, now());
  return { outcome: page?.open || page?.mandate ? 'followed' : 'nothing' };
}
