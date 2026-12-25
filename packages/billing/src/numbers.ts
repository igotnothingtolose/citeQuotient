import { financialYear, type Day } from './dates';

/**
 * The numbers of our tax documents (F8-09): one series for invoices and one for credit notes, each in
 * sequence without a gap within a financial year. GST allows at most 16 characters.
 */

export const DOCUMENT_SERIES = { invoice: 'INV', credit_note: 'CN' } as const;
export type DocumentKind = keyof typeof DOCUMENT_SERIES;

export const MAX_DOCUMENT_NUMBER = 16;

/** "INV/2026-27/0142", the 142nd invoice of the year that ends in March 2027. */
export function documentNumber(kind: DocumentKind, day: Day, sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 1) throw new RangeError('a series starts at 1');
  const number = `${DOCUMENT_SERIES[kind]}/${financialYear(day)}/${String(sequence).padStart(4, '0')}`;
  if (number.length > MAX_DOCUMENT_NUMBER)
    throw new RangeError('a GST document number has at most 16 characters');
  return number;
}
