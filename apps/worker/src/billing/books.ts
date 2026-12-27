import { documentPdfObjectKey, monthlyBooksObjectKey } from '@cq/adapters';
import { monthName } from '@cq/billing';
import { bookedDocuments, bookedMoney, monthsToBook, saveBooks } from '@cq/db/pipeline';
import { storeZip } from '../export/store';
import { tellFounders, type BillingDeps } from './deps';
import { booksReadme, creditNotesCsv, invoicesCsv, moneyCsv, pdfPath } from './register';

/*
 * The books of each month for our accountant (step 15 section 4.3; F8-15): made in the night after the month
 * ends, and downloaded by the founders on /admin. They are kept for as long as the documents in them.
 */

/** Makes the file of every month that is over and has none yet; how many. */
export async function makeBooks(deps: BillingDeps, errors: unknown[]): Promise<number> {
  let made = 0;
  for (const month of await monthsToBook(deps.db))
    try {
      await makeMonth(deps, month);
      made += 1;
    } catch (error) {
      errors.push(error);
      await tellFounders(
        deps,
        `books ${month}`,
        `The books of ${monthName(month)} could not be made for the accountant; it is tried again every night`,
        { month },
      );
    }
  return made;
}

async function makeMonth({ db, files, now, product }: BillingDeps, month: string): Promise<void> {
  const documents = await bookedDocuments(db, month);
  const money = await bookedMoney(db, month);
  const bytes = await storeZip(files, monthlyBooksObjectKey(month), now(), async (zip) => {
    await zip.compress('README.txt', [booksReadme(month, product.name, now())]);
    await zip.compress('invoices.csv', [invoicesCsv(documents)]);
    await zip.compress('credit-notes.csv', [creditNotesCsv(documents)]);
    await zip.compress('money.csv', [moneyCsv(money)]);
    for (const { id, kind, number } of documents) {
      const pdf = await files.getFile(documentPdfObjectKey(kind, id));
      if (pdf === null) throw new Error(`billing: the PDF of ${number} is not in our storage`);
      await zip.store(pdfPath(number), pdf.body);
    }
  });
  await saveBooks(db, { month, bytes }, now());
}
