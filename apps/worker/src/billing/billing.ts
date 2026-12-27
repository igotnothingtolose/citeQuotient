import { makeExports } from '../export/export';
import { oneAtATime, throwAny } from '../parts';
import { makeBooks } from './books';
import type { BillingDeps } from './deps';
import { stepPlans } from './clock';
import { closeWorkspaces, sweepTasks } from './closing';
import { issueDocuments, printDocuments } from './invoices';
import { collectDue, stopMandates } from './mandates';
import { sendNotices } from './notices';
import { lookAtPages, openPages } from './pages';
import { sendRefunds } from './refunds';

/*
 * What billing needs next (step 15; F8-09 to F8-15, F8-18). One job looks every few seconds, because an
 * Owner waits for the payment page, one writes and prints the invoices and credit notes, one looks every
 * minute for what time does to the plans, one for the emails about them, one for the copies of their data
 * that Owners ask for, one now and then for workspaces whose time is over, and one every night for a month
 * whose books are to be made. All state is in the database, so the next look, on this worker or another,
 * carries on where a restart left off.
 */

export interface BillingSummary {
  /** Payment pages opened. */
  readonly opened: number;
  /** Pages that were paid or approved. */
  readonly used: number;
  /** Refunds the provider has taken on. */
  readonly refunded: number;
  /** Mandates the provider has stopped for us. */
  readonly stopped: number;
}

export function billingJob(deps: BillingDeps): () => Promise<BillingSummary> {
  const open = oneAtATime((errors) => openPages(deps, errors));
  const look = oneAtATime((errors) => lookAtPages(deps, errors));
  const refund = oneAtATime((errors) => sendRefunds(deps, errors));
  const stop = oneAtATime((errors) => stopMandates(deps, errors));

  return async () => {
    const errors: unknown[] = [];
    // A page that was paid replaces a mandate, and a refund may end a plan: it is stopped in the same look.
    const opened = await open(errors);
    const used = await look(errors);
    const refunded = await refund(errors);
    const stopped = await stop(errors);
    throwAny(errors, 'several steps of billing failed');
    return { opened, used, refunded, stopped };
  };
}

export interface ClockSummary {
  /** Steps that plans took: a period that began, a renewal that is asked for or was not paid, an end. */
  readonly steps: number;
  /** Mandates that were read because their charge is due. */
  readonly read: number;
}

export function billingClockJob(deps: BillingDeps): () => Promise<ClockSummary> {
  const step = oneAtATime((errors) => stepPlans(deps, errors));
  const collect = oneAtATime((errors) => collectDue(deps, errors));

  return async () => {
    const errors: unknown[] = [];
    // What the bank did first: a renewal that was paid just now is not late.
    const read = await collect(errors);
    const steps = await step(errors);
    throwAny(errors, 'several plans could not be stepped on');
    return { steps, read };
  };
}

export interface PapersSummary {
  /** Invoices and credit notes written. */
  readonly issued: number;
  /** Those whose PDF is stored. */
  readonly printed: number;
}

export function billingPapersJob(deps: BillingDeps): () => Promise<PapersSummary> {
  const issue = oneAtATime((errors) => issueDocuments(deps, errors));
  const print = oneAtATime((errors) => printDocuments(deps, errors));

  return async () => {
    const errors: unknown[] = [];
    const issued = await issue(errors);
    const printed = await print(errors);
    throwAny(errors, 'several invoices were not written or printed');
    return { issued, printed };
  };
}

export interface NoticesSummary {
  /** Emails about a plan that went to its Owner. */
  readonly sent: number;
}

export function billingNoticesJob(deps: BillingDeps): () => Promise<NoticesSummary> {
  const send = oneAtATime((errors) => sendNotices(deps, errors));

  return async () => {
    const errors: unknown[] = [];
    const sent = await send(errors);
    throwAny(errors, 'several emails about plans were not sent');
    return { sent };
  };
}

export interface ClosingSummary {
  /** Workspaces that were deleted. */
  readonly closed: number;
  /** Tasks of deleted workspaces that were looked at. */
  readonly swept: number;
}

export function billingClosingJob(deps: BillingDeps): () => Promise<ClosingSummary> {
  const close = oneAtATime((errors) => closeWorkspaces(deps, errors));
  const sweep = oneAtATime(() => sweepTasks(deps));

  return async () => {
    const errors: unknown[] = [];
    const closed = await close(errors);
    const swept = await sweep(errors);
    throwAny(errors, 'several workspaces could not be deleted');
    return { closed, swept };
  };
}

export interface ExportsSummary {
  /** Copies of a workspace's data that its Owner can download now. */
  readonly made: number;
}

export function billingExportsJob(deps: BillingDeps): () => Promise<ExportsSummary> {
  const make = oneAtATime((errors) => makeExports(deps, errors));

  return async () => {
    const errors: unknown[] = [];
    const made = await make(errors);
    throwAny(errors, 'several copies of data could not be made');
    return { made };
  };
}

export interface BooksSummary {
  /** Months whose books our accountant can have now. */
  readonly made: number;
}

export function billingBooksJob(deps: BillingDeps): () => Promise<BooksSummary> {
  const make = oneAtATime((errors) => makeBooks(deps, errors));

  return async () => {
    const errors: unknown[] = [];
    const made = await make(errors);
    throwAny(errors, 'the books of several months could not be made');
    return { made };
  };
}
