import { documentPdfObjectKey } from '@cq/adapters';
import { documentTitle, invoicePrintPath } from '@cq/billing';
import {
  claimDocumentPrint,
  DOCUMENT_PRINTS,
  issueCreditNote,
  issueInvoice,
  saveDocumentPrint,
  uncreditedRefunds,
  uninvoicedPayments,
} from '@cq/db/pipeline';
import { tellFounders, type BillingDeps } from './deps';

/*
 * Our tax invoices (step 15 section 4.3; F8-09, F8-10, F8-15): one for each payment, seconds after it, and
 * its PDF, which the PDF service prints from the page that shows it. A refund gets a credit note likewise.
 */

const DOCUMENTS_PER_LOOK = 50;
const PRINTS_PER_LOOK = 5;

/** Writes the invoices that payments wait for, then the credit notes of refunds; how many. */
export async function issueDocuments(deps: BillingDeps, errors: unknown[]): Promise<number> {
  const invoices = await issueInvoices(deps, errors);
  return invoices + (await issueCreditNotes(deps, errors));
}

async function issueCreditNotes({ db, now }: BillingDeps, errors: unknown[]): Promise<number> {
  let issued = 0;
  for (const refundId of await uncreditedRefunds(db, DOCUMENTS_PER_LOOK))
    try {
      if (await issueCreditNote(db, refundId, now())) issued += 1;
    } catch (error) {
      errors.push(error);
    }
  return issued;
}

/** What keeps an invoice waiting, we hear of once. */
async function issueInvoices(deps: BillingDeps, errors: unknown[]): Promise<number> {
  const { db, now } = deps;
  let issued = 0;
  for (const { paymentId, waits } of await uninvoicedPayments(db, now(), DOCUMENTS_PER_LOOK)) {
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

/** Prints what has no PDF yet, one after another: the service prints one page at a time. */
export async function printDocuments(deps: BillingDeps, errors: unknown[]): Promise<number> {
  const { db, files, print, now } = deps;
  if (print === null) return 0;
  let printed = 0;
  for (let count = 0; count < PRINTS_PER_LOOK; count += 1) {
    const job =
      (await claimDocumentPrint(db, 'invoice', now())) ??
      (await claimDocumentPrint(db, 'credit_note', now()));
    if (job === null) break;
    try {
      const pdf = await print(invoicePrintPath(job.token));
      await files.putFile(documentPdfObjectKey(job.kind, job.id), pdf, 'application/pdf');
      if (await saveDocumentPrint(db, job, now())) printed += 1;
    } catch (error) {
      errors.push(error);
      if (job.attempt === DOCUMENT_PRINTS)
        await tellFounders(
          deps,
          `print ${job.number}`,
          `${documentTitle(job.number)} could not be printed ${DOCUMENT_PRINTS} times, so its customer has no PDF of it; it is tried again every hour`,
          { number: job.number },
        );
    }
  }
  return printed;
}
