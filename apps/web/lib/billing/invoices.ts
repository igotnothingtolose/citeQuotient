import { documentPdfObjectKey } from '@cq/adapters/storage';
import {
  dayOf,
  documentFileName,
  formatMoney,
  longDay,
  periodWords,
  type DocumentKind,
  type InvoiceDocument,
} from '@cq/billing';
import { attachment, storedPdf } from '../pdf';
import type { ReadableFiles } from '../storage';
import type {
  CreditedInvoice,
  CreditNoteRow,
  InvoiceRow,
  InvoiceWords,
  PaymentRow,
} from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { json, workspaceFor, type Caller } from '../workspaces/api';
import { countryName } from '../workspaces/countries';
import { isUuid } from '../workspaces/ids';
import { canManageBilling } from '../workspaces/roles';

/*
 * The invoices of a workspace and the credit notes of what went back, for its Owner (step 15 section 4.3;
 * F8-09, F8-10, F8-15, F8-17).
 */

const INVOICE = `id, workspace_id, payment_id, number, issued_on, seller_name, seller_address, seller_state,
  seller_gstin, seller_email, sac, buyer_name, buyer_address, buyer_country, buyer_state, buyer_gstin, lut_arn,
  description, period_start, period_end, currency, tax_treatment, net_minor, cgst_minor, sgst_minor, igst_minor,
  total_minor, method_label, paid_on, printed_at`;

const CREDIT_NOTE = `id, workspace_id, invoice_id, number, issued_on, reason, refunded_on, net_minor, cgst_minor,
  sgst_minor, igst_minor, total_minor, printed_at`;

/** The document as its page and its PDF show it: an invoice, or a credit note when it credits one. */
export const invoiceDocument = (
  row: InvoiceWords,
  credits: CreditedInvoice | null = null,
): InvoiceDocument => ({
  number: row.number,
  issuedOn: row.issued_on,
  seller: {
    legalName: row.seller_name,
    address: row.seller_address,
    gstin: row.seller_gstin,
    email: row.seller_email,
  },
  buyer: {
    legalName: row.buyer_name,
    address: row.buyer_address,
    country: countryName(row.buyer_country),
    state: row.buyer_state,
    gstin: row.buyer_gstin,
  },
  sac: row.sac,
  lut: row.lut_arn,
  description: row.description,
  currency: row.currency,
  charge: {
    treatment: row.tax_treatment,
    net: row.net_minor,
    cgst: row.cgst_minor,
    sgst: row.sgst_minor,
    igst: row.igst_minor,
    total: row.total_minor,
  },
  paidOn: row.paid_on,
  method: row.method_label,
  credits: credits && { number: credits.number, issuedOn: credits.issued_on, reason: credits.reason },
});

/** In the words of its invoice, as `printable_invoice` gives them to the PDF service. */
const creditNoteDocument = (note: CreditNoteRow, invoice: InvoiceRow): InvoiceDocument =>
  invoiceDocument(
    { ...invoice, ...note, paid_on: note.refunded_on },
    { number: invoice.number, issued_on: invoice.issued_on, reason: note.reason },
  );

/** One line of the Invoices card: a payment with its invoice once that is written, or a credit note of it. */
export interface InvoiceLine {
  /** The payment's id, or the credit note's. */
  readonly id: string;
  /** Null for the seconds until the invoice is written, or while something of ours is missing. */
  readonly document: InvoiceDocument | null;
  /** Where its PDF is; null until it is printed. */
  readonly pdf: string | null;
  readonly date: string;
  /** The period that was paid for; on a credit note, the invoice it is for. */
  readonly period: string;
  readonly total: string;
  readonly status: 'Paid' | 'Partly refunded' | 'Refunded' | 'Credit note';
  readonly method: string;
}

type Paid = Pick<
  PaymentRow,
  | 'id'
  | 'period_start'
  | 'period_end'
  | 'currency'
  | 'total_minor'
  | 'refunded_minor'
  | 'method_label'
  | 'paid_at'
>;

/** What the workspace paid for, newest first, each with what went back of it beneath. */
export async function fetchInvoices(supabase: AppSupabase, workspaceId: string): Promise<InvoiceLine[]> {
  const [payments, invoices, notes] = await Promise.all([
    supabase
      .from('payments')
      .select('id, period_start, period_end, currency, total_minor, refunded_minor, method_label, paid_at')
      .eq('workspace_id', workspaceId)
      .eq('applied', true)
      .order('paid_at', { ascending: false }),
    supabase.from('invoices').select(INVOICE).eq('workspace_id', workspaceId),
    supabase
      .from('credit_notes')
      .select(CREDIT_NOTE)
      .eq('workspace_id', workspaceId)
      .order('number', { ascending: true }),
  ]);
  const error = payments.error ?? invoices.error ?? notes.error;
  if (error) throw new Error(`Could not read the workspace's invoices: ${error.message}`);
  const invoiceOf = new Map((invoices.data ?? []).map((invoice) => [invoice.payment_id, invoice]));
  return (payments.data ?? []).flatMap((payment) => {
    const invoice = invoiceOf.get(payment.id);
    const credited = (notes.data ?? []).filter((note) => note.invoice_id === invoice?.id);
    return [
      invoiceLine(payment, invoice),
      ...(invoice ? credited.map((note) => creditNoteLine(note, invoice)) : []),
    ];
  });
}

const FOLDERS: Readonly<Record<DocumentKind, string>> = { invoice: 'invoices', credit_note: 'credit-notes' };

const pdfOf = (
  kind: DocumentKind,
  row: { readonly id: string; readonly workspace_id: string; readonly printed_at: string | null },
): string | null =>
  row.printed_at === null ? null : `/api/workspaces/${row.workspace_id}/${FOLDERS[kind]}/${row.id}/pdf`;

function invoiceLine(payment: Paid, invoice: InvoiceRow | undefined): InvoiceLine {
  const { refunded_minor: back, total_minor: total } = payment;
  return {
    id: payment.id,
    document: invoice ? invoiceDocument(invoice) : null,
    pdf: invoice ? pdfOf('invoice', invoice) : null,
    date: longDay(invoice ? invoice.issued_on : dayOf(new Date(payment.paid_at))),
    period: periodWords({ start: new Date(payment.period_start), end: new Date(payment.period_end) }),
    total: formatMoney(total, payment.currency),
    status: back === 0 ? 'Paid' : back < total ? 'Partly refunded' : 'Refunded',
    method: payment.method_label,
  };
}

const creditNoteLine = (note: CreditNoteRow, invoice: InvoiceRow): InvoiceLine => ({
  id: note.id,
  document: creditNoteDocument(note, invoice),
  pdf: pdfOf('credit_note', note),
  date: longDay(note.issued_on),
  period: `For ${invoice.number}`,
  total: `−${formatMoney(note.total_minor, invoice.currency)}`,
  status: 'Credit note',
  method: `To ${invoice.method_label}`,
});

const TABLES = { invoice: 'invoices', credit_note: 'credit_notes' } as const satisfies Record<
  DocumentKind,
  string
>;

/**
 * The PDF of an invoice or a credit note for the Owner: GET /api/workspaces/:id/invoices/:id/pdf, and
 * …/credit-notes/:id/pdf. An Admin is refused as on the billing page (FD-15), and a document of another
 * workspace is not found.
 */
export async function ownerDocumentPdf(
  caller: Caller,
  workspaceId: string,
  kind: DocumentKind,
  documentId: string,
  store: ReadableFiles | null,
): Promise<Response> {
  const workspace = await workspaceFor(caller, workspaceId, canManageBilling);
  if (workspace instanceof Response) return workspace;
  if (!isUuid(documentId)) return json(404, { error: 'not_found' });
  const { data, error } = await caller.supabase
    .from(TABLES[kind])
    .select('id, number, printed_at')
    .eq('workspace_id', workspace.id)
    .eq('id', documentId)
    .maybeSingle();
  if (error) {
    console.error('Reading an invoice or a credit note for its PDF failed:', error.message);
    return json(500, { error: 'unavailable' });
  }
  if (!data?.printed_at) return json(404, { error: 'not_found' });
  const name = documentFileName(data.number);
  return storedPdf(store, documentPdfObjectKey(kind, data.id), attachment(name, name));
}
