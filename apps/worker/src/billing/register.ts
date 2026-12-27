import { dayOf, documentFileName, GST_PERCENT, longDay, monthName, placeOfSupply } from '@cq/billing';
import type { CsvCell } from '@cq/core';
import type { BookedDocument, BookedMoney } from '@cq/db/pipeline';
import { csvFile } from '../export/contents';

/*
 * What the books of a month say, file by file (step 15 section 4.3; F8-15): a register of the invoices and
 * one of the credit notes, as our accountant files them, and the money that Razorpay took and gave back.
 * Pure functions.
 */

const COUNTRIES = new Intl.DisplayNames(['en-GB'], { type: 'region' });

/** Where a document's PDF is in the file: "pdf/Invoice INV-2026-27-0142.pdf". */
export const pdfPath = (number: string): string => `pdf/${documentFileName(number)}`;

/** As spreadsheets and accounting software read an amount: 11798.82. */
const amount = (minor: number): number => minor / 100;

/** What an invoice and its credit note both name. */
const COMMON = [
  'Type',
  'Customer',
  'GSTIN',
  'Country',
  'Place of supply',
  'LUT',
  'SAC',
  'Description',
  'Currency',
  'Taxable value',
  'GST rate',
  'CGST',
  'SGST',
  'IGST',
  'Total',
];

function common(document: BookedDocument): CsvCell[] {
  const { buyer_name: legalName, buyer_state: state, buyer_gstin: gstin } = document;
  const country = COUNTRIES.of(document.buyer_country) ?? document.buyer_country;
  const isExport = document.tax_treatment === 'export_lut';
  return [
    isExport ? 'Export under LUT' : gstin ? 'B2B' : 'B2C',
    legalName,
    gstin,
    country,
    placeOfSupply({ buyer: { legalName, address: '', country, state, gstin } }),
    document.lut_arn,
    document.sac,
    document.description,
    document.currency,
    amount(document.net_minor),
    isExport ? 0 : GST_PERCENT,
    amount(document.cgst_minor),
    amount(document.sgst_minor),
    amount(document.igst_minor),
    amount(document.total_minor),
  ];
}

export const invoicesCsv = (documents: readonly BookedDocument[]): string =>
  csvFile(
    ['Invoice', 'Date', ...COMMON, 'Paid on', 'Paid by', 'Razorpay payment', 'PDF'],
    documents
      .filter(({ kind }) => kind === 'invoice')
      .map((invoice) => [
        invoice.number,
        invoice.issued_on,
        ...common(invoice),
        invoice.settled_on,
        invoice.method_label,
        invoice.provider_id,
        pdfPath(invoice.number),
      ]),
  );

export const creditNotesCsv = (documents: readonly BookedDocument[]): string =>
  csvFile(
    [
      'Credit note',
      'Date',
      'Invoice',
      'Invoice date',
      ...COMMON,
      'Reason',
      'Given back on',
      'Razorpay refund',
      'PDF',
    ],
    documents
      .filter(({ kind }) => kind === 'credit_note')
      .map((note) => [
        note.number,
        note.issued_on,
        note.invoice_number,
        note.invoice_issued_on,
        ...common(note),
        note.reason,
        note.settled_on,
        note.provider_id,
        pdfPath(note.number),
      ]),
  );

/** What a line of money does not say by itself. */
function noteOn(line: BookedMoney): string {
  const isRefund = line.amount_minor < 0;
  const paper = isRefund ? 'credit note' : 'invoice';
  const notes: string[] = [];
  if (line.document === null)
    notes.push(
      line.applied ? `Its ${paper} is not written yet` : `Paid for nothing, so there is no ${paper}`,
    );
  if (line.returned) notes.push('The bank sent it back, so the customer is still owed it');
  if (!isRefund && line.fee_minor === null) notes.push('Razorpay has not said what its fee is');
  return notes.join('. ');
}

export const moneyCsv = (money: readonly BookedMoney[]): string =>
  csvFile(
    [
      'Date',
      'What',
      'Razorpay id',
      'Customer',
      'Document',
      'Description',
      'Paid by',
      'Currency',
      'Amount',
      'Fee currency',
      'Fee without GST',
      'GST on the fee',
      'Note',
    ],
    money.map((line) => [
      line.day,
      line.amount_minor < 0 ? 'Refund' : 'Payment',
      line.provider_id,
      line.buyer_name,
      line.document,
      line.description,
      line.method_label,
      line.currency,
      amount(line.amount_minor),
      line.fee_currency,
      line.fee_minor === null ? null : amount(line.fee_minor),
      line.fee_tax_minor === null ? null : amount(line.fee_tax_minor),
      noteOn(line),
    ]),
  );

/** README.txt: what each file is, and how to read it. */
export const booksReadme = (month: string, product: string, at: Date): string =>
  `${product}: the books of ${monthName(month)}
Made on ${longDay(dayOf(at))}

invoices.csv       The tax invoices of the month, in the order of their numbers
credit-notes.csv   The credit notes, each with the invoice it is about
money.csv          What Razorpay took and gave back, and the fees it kept
pdf                The invoices and credit notes themselves

The .csv files open in Excel, Google Sheets and Numbers. Dates are year-month-day, in India.

HOW TO READ THEM

Every amount is in the currency of its line. An invoice in dollars or pounds has no value in rupees here:
use the exchange rate that you go by for that day.
B2B went to a customer with a GSTIN, B2C to one without, and an export under LUT abroad, without tax.
A credit note takes its amounts back; they are written without a minus, as on the note itself.
In money.csv, what went back is below zero. Razorpay adds GST to its fee: the invoice to claim that back
with comes from Razorpay.
`.replaceAll('\n', '\r\n');
