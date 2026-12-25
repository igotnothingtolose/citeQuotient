import { oneAtATime, throwAny } from '../parts';
import type { BillingDeps } from './deps';
import { stopMandates } from './mandates';
import { lookAtPages, openPages } from './pages';

/*
 * What billing needs next (step 15; F8-09 to F8-14, F8-18). One job looks every few seconds, because an
 * Owner waits for the payment page; all state is in the database, so the next look, on this worker or
 * another, carries on where a restart left off.
 */

export interface BillingSummary {
  /** Payment pages opened. */
  readonly opened: number;
  /** Pages that were paid or approved. */
  readonly used: number;
  /** Mandates the provider has stopped for us. */
  readonly stopped: number;
}

export function billingJob(deps: BillingDeps): () => Promise<BillingSummary> {
  const open = oneAtATime((errors) => openPages(deps, errors));
  const look = oneAtATime((errors) => lookAtPages(deps, errors));
  const stop = oneAtATime((errors) => stopMandates(deps, errors));

  return async () => {
    const errors: unknown[] = [];
    // A page that was paid replaces a mandate, which is stopped in the same look.
    const opened = await open(errors);
    const used = await look(errors);
    const stopped = await stop(errors);
    throwAny(errors, 'several steps of billing failed');
    return { opened, used, stopped };
  };
}
