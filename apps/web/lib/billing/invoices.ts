import { invoicePdfObjectKey } from '@cq/adapters/storage';
import { dayOf, formatMoney, invoiceFileName, longDay, periodWords, type InvoiceDocument } from '@cq/billing';
import { attachment, storedPdf } from '../pdf';
import type { ReadableFiles } from '../storage';
import type { InvoiceRow, InvoiceWords, PaymentRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { json, workspaceFor, type Caller } from '../workspaces/api';
import { countryName } from '../workspaces/countries';
import { isUuid } from '../workspaces/ids';
import { canManageBilling } from '../workspaces/roles';

/*
 * The invoices of a workspace, for its Owner (step 15 section 4.3; F8-09, F8-10, F8-15).
 */

const INVOICE = `id, workspace_id, payment_id, number, issued_on, seller_name, seller_address, seller_state,
  seller_gstin, seller_email, sac, buyer_name, buyer_address, buyer_country, buyer_state, buyer_gstin, lut_arn,
  description, period_start, period_end, currency, tax_treatment, net_minor, cgst_minor, sgst_minor, igst_minor,
  total_minor, method_label, paid_on, printed_at`;

/** The invoice as its page and its PDF show it. */
export const invoiceDocument = (row: InvoiceWords): InvoiceDocument => ({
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
});

/** One line of the Invoices card: a payment, and its invoice once that is written. */
export interface InvoiceLine {
  /** The payment's id. */
  readonly id: string;
  /** Null for the seconds until it is written, or while something of ours is missing. */
  readonly invoice: InvoiceDocument | null;
  /** Where its PDF is; null until it is printed. */
  readonly pdf: string | null;
  readonly date: string;
  readonly period: string;
  readonly total: string;
  readonly status: 'Paid' | 'Partly refunded' | 'Refunded';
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

/** What the workspace paid for, newest first. */
export async function fetchInvoices(supabase: AppSupabase, workspaceId: string): Promise<InvoiceLine[]> {
  const [payments, invoices] = await Promise.all([
    supabase
      .from('payments')
      .select('id, period_start, period_end, currency, total_minor, refunded_minor, method_label, paid_at')
      .eq('workspace_id', workspaceId)
      .eq('applied', true)
      .order('paid_at', { ascending: false }),
    supabase.from('invoices').select(INVOICE).eq('workspace_id', workspaceId),
  ]);
  const error = payments.error ?? invoices.error;
  if (error) throw new Error(`Could not read the workspace's invoices: ${error.message}`);
  const invoiceOf = new Map((invoices.data ?? []).map((invoice) => [invoice.payment_id, invoice]));
  return (payments.data ?? []).map((payment) => invoiceLine(payment, invoiceOf.get(payment.id)));
}

function invoiceLine(payment: Paid, invoice: InvoiceRow | undefined): InvoiceLine {
  const { refunded_minor: back, total_minor: total } = payment;
  return {
    id: payment.id,
    invoice: invoice ? invoiceDocument(invoice) : null,
    pdf: invoice?.printed_at ? `/api/workspaces/${invoice.workspace_id}/invoices/${invoice.id}/pdf` : null,
    date: longDay(invoice ? invoice.issued_on : dayOf(new Date(payment.paid_at))),
    period: periodWords({ start: new Date(payment.period_start), end: new Date(payment.period_end) }),
    total: formatMoney(total, payment.currency),
    status: back === 0 ? 'Paid' : back < total ? 'Partly refunded' : 'Refunded',
    method: payment.method_label,
  };
}

/**
 * An invoice's PDF for the Owner: GET /api/workspaces/:id/invoices/:id/pdf. An Admin is refused as on the
 * billing page (FD-15), and an invoice of another workspace is not found.
 */
export async function ownerInvoicePdf(
  caller: Caller,
  workspaceId: string,
  invoiceId: string,
  store: ReadableFiles | null,
): Promise<Response> {
  const workspace = await workspaceFor(caller, workspaceId, canManageBilling);
  if (workspace instanceof Response) return workspace;
  if (!isUuid(invoiceId)) return json(404, { error: 'not_found' });
  const { data, error } = await caller.supabase
    .from('invoices')
    .select('id, number, printed_at')
    .eq('workspace_id', workspace.id)
    .eq('id', invoiceId)
    .maybeSingle();
  if (error) {
    console.error('Reading an invoice for its PDF failed:', error.message);
    return json(500, { error: 'unavailable' });
  }
  if (!data?.printed_at) return json(404, { error: 'not_found' });
  const name = invoiceFileName(data.number);
  return storedPdf(store, invoicePdfObjectKey(data.id), attachment(name, name));
}
