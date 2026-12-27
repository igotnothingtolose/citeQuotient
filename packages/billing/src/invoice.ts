import type { Day } from './dates';
import { stateName } from './gstin';
import type { Currency } from './money';
import { EXPORT_WORDING, type Taxed } from './tax';

/**
 * A tax invoice as plain data (F8-09, F8-10, F8-15): what the app shows and the PDF service prints. All of it
 * is frozen on the day it is issued, so it reads the same in ten years as it does today, whatever becomes of
 * the workspace, of our own details or of the prices.
 */
export interface InvoiceDocument {
  /** "INV/2026-27/0142". */
  readonly number: string;
  readonly issuedOn: Day;
  readonly seller: {
    readonly legalName: string;
    readonly address: string;
    readonly gstin: string;
    readonly email: string;
  };
  readonly buyer: {
    readonly legalName: string;
    readonly address: string;
    /** In words: "United Kingdom". */
    readonly country: string;
    /** The GST code of its state; null abroad. */
    readonly state: string | null;
    /** Null without a valid one: the invoice is business-to-consumer then (F8-17). */
    readonly gstin: string | null;
  };
  /** The service accounting code of what we sell. */
  readonly sac: string;
  /** The Letter of Undertaking an export goes out under, by its reference number; null within India. */
  readonly lut: string | null;
  readonly description: string;
  readonly currency: Currency;
  readonly charge: Taxed;
  readonly paidOn: Day;
  /** "Visa card ending 4366". */
  readonly method: string;
}

/**
 * The page an invoice is printed from. The token in it opens the page only while the PDF is being made, and
 * nobody is ever sent there.
 */
export const invoicePrintPath = (token: string): string => `/i/${token}`;

/** "Invoice INV-2026-27-0142.pdf": what its PDF is saved as. */
export const invoiceFileName = (number: string): string => `Invoice ${number.replaceAll('/', '-')}.pdf`;

/** "Maharashtra (27)"; for an export the country it goes to, which its invoice has to name. */
export const placeOfSupply = ({ buyer }: Pick<InvoiceDocument, 'buyer'>): string =>
  buyer.state === null ? `Outside India (${buyer.country})` : `${stateName(buyer.state)} (${buyer.state})`;

/** In place of tax on an export (section 4.4): the wording and the undertaking it goes out under. */
export const exportNote = ({ lut }: Pick<InvoiceDocument, 'lut'>): string | null =>
  lut === null ? null : `${EXPORT_WORDING} · LUT ${lut}`;
