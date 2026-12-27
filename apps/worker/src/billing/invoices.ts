import { invoicePdfObjectKey } from '@cq/adapters';
import { invoicePrintPath } from '@cq/billing';
import {
  claimInvoicePrint,
  INVOICE_PRINTS,
  issueInvoice,
  saveInvoicePrint,
  uninvoicedPayments,
} from '@cq/db/pipeline';
import { tellFounders, type BillingDeps } from './deps';

/*
 * Our tax invoices (step 15 section 4.3; F8-09, F8-10, F8-15): one for each payment, seconds after it, and
 * its PDF, which the PDF service prints from the page that shows it.
 */

const INVOICES_PER_LOOK = 50;
const PRINTS_PER_LOOK = 5;

/** Writes the invoices that payments wait for. What keeps one waiting, we hear of once. */
export async function issueInvoices(deps: BillingDeps, errors: unknown[]): Promise<number> {
  const { db, now } = deps;
  let issued = 0;
  for (const { paymentId, waits } of await uninvoicedPayments(db, now(), INVOICES_PER_LOOK)) {
    if (waits === 'seller') {
      await tellFounders(deps, 'invoice seller', 'Invoices wait for our own details: enter them on /admin');
    } else if (waits === 'lut') {
      await tellFounders(
        deps,
        'invoice lut',
        'Invoices to customers abroad wait for this financial year’s Letter of Undertaking: enter it on /admin',
      );
    } else if (waits === 'buyer') {
      await tellFounders(
        deps,
        `invoice ${paymentId}`,
        `A payment has no invoice, because its workspace has no billing details: ${paymentId} in our books`,
        { payment: paymentId },
      );
    } else {
      try {
        if (await issueInvoice(db, paymentId, now())) issued += 1;
      } catch (error) {
        errors.push(error);
      }
    }
  }
  return issued;
}

/** Prints the invoices without a PDF, one after another: the service prints one page at a time. */
export async function printInvoices(deps: BillingDeps, errors: unknown[]): Promise<number> {
  const { db, files, print, now } = deps;
  if (print === null) return 0;
  let printed = 0;
  for (let count = 0; count < PRINTS_PER_LOOK; count += 1) {
    const job = await claimInvoicePrint(db, now());
    if (job === null) break;
    try {
      const pdf = await print(invoicePrintPath(job.token));
      await files.putFile(invoicePdfObjectKey(job.id), pdf, 'application/pdf');
      if (await saveInvoicePrint(db, job, now())) printed += 1;
    } catch (error) {
      errors.push(error);
      if (job.attempt === INVOICE_PRINTS)
        await tellFounders(
          deps,
          `print ${job.number}`,
          `Invoice ${job.number} could not be printed ${INVOICE_PRINTS} times, so its customer has no PDF of it; it is tried again every hour`,
          { number: job.number },
        );
    }
  }
  return printed;
}
