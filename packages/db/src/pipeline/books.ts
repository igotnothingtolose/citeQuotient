import { RECONCILED_FLAG, type Currency, type DocumentKind, type TaxTreatment } from '@cq/billing';
import { iso, type Db } from './db';

/**
 * The books of a month, for our accountant (step 15 section 4.3; F8-15): its invoices and credit notes, and
 * the money that came in and went back. A month is one of India's, "2026-12".
 */

/**
 * The months whose books can be made, the oldest first. A month is ready once our ledger was compared with
 * the provider's after its end, so no payment of its last days is missing, and all its PDFs are there. The
 * comparison leaves out the hour before it. What is in a month never changes after that: a document has the
 * date of the day it was written on.
 */
export async function monthsToBook(db: Db): Promise<string[]> {
  const rows = await db<{ month: string }[]>`
    select m.month
    from private.book_months() m
    join public.ops_flags f on f.key = ${RECONCILED_FLAG}
    where m.ends_at <= f.updated_at - interval '1 hour' and m.unprinted = 0
      and not exists (select 1 from public.monthly_books b where b.month = m.month)
    order by m.month`;
  return rows.map(({ month }) => month);
}

export interface BookedDocument {
  readonly id: string;
  readonly kind: DocumentKind;
  readonly number: string;
  readonly issued_on: string;
  /** On a credit note, the invoice it is about, and why. */
  readonly invoice_number: string | null;
  readonly invoice_issued_on: string | null;
  readonly reason: string | null;
  readonly buyer_name: string;
  readonly buyer_country: string;
  readonly buyer_state: string | null;
  readonly buyer_gstin: string | null;
  readonly lut_arn: string | null;
  readonly sac: string;
  readonly description: string;
  readonly currency: Currency;
  readonly tax_treatment: TaxTreatment;
  readonly net_minor: number;
  readonly cgst_minor: number;
  readonly sgst_minor: number;
  readonly igst_minor: number;
  readonly total_minor: number;
  readonly method_label: string;
  /** When it was paid, or given back, and the provider's id of that. */
  readonly settled_on: string;
  readonly provider_id: string | null;
}

/** The documents of a month in the order of their numbers, invoices first. */
export const bookedDocuments = async (db: Db, month: string): Promise<BookedDocument[]> => [
  ...(await db<BookedDocument[]>`
    select i.id, 'invoice' as kind, i.number, i.issued_on::text as issued_on, null as invoice_number,
      null as invoice_issued_on, null as reason, i.buyer_name, i.buyer_country, i.buyer_state, i.buyer_gstin,
      i.lut_arn, i.sac, i.description, i.currency, i.tax_treatment, i.net_minor::float8 as net_minor,
      i.cgst_minor::float8 as cgst_minor, i.sgst_minor::float8 as sgst_minor,
      i.igst_minor::float8 as igst_minor, i.total_minor::float8 as total_minor, i.method_label,
      i.paid_on::text as settled_on, p.provider_payment_id as provider_id
    from public.invoices i
    join public.payments p on p.id = i.payment_id
    where to_char(i.issued_on, 'YYYY-MM') = ${month}
    order by i.financial_year, i.sequence`),
  ...(await db<BookedDocument[]>`
    select n.id, 'credit_note' as kind, n.number, n.issued_on::text as issued_on, i.number as invoice_number,
      i.issued_on::text as invoice_issued_on, n.reason, i.buyer_name, i.buyer_country, i.buyer_state,
      i.buyer_gstin, i.lut_arn, i.sac, i.description, i.currency, i.tax_treatment,
      n.net_minor::float8 as net_minor, n.cgst_minor::float8 as cgst_minor,
      n.sgst_minor::float8 as sgst_minor, n.igst_minor::float8 as igst_minor,
      n.total_minor::float8 as total_minor, i.method_label, n.refunded_on::text as settled_on,
      r.provider_refund_id as provider_id
    from public.credit_notes n
    join public.invoices i on i.id = n.invoice_id
    join public.refunds r on r.id = n.refund_id
    where to_char(n.issued_on, 'YYYY-MM') = ${month}
    order by n.financial_year, n.sequence`),
];

export interface BookedMoney {
  readonly day: string;
  /** Money that came in counts up, and money that went back down. */
  readonly amount_minor: number;
  readonly currency: Currency;
  readonly provider_id: string;
  /** Null for money that paid for nothing: it has no invoice, and its refund no credit note. */
  readonly document: string | null;
  readonly buyer_name: string | null;
  readonly description: string;
  readonly method_label: string;
  /** False for a payment that paid for nothing. */
  readonly applied: boolean;
  /** What the provider kept of a payment, without the GST in it. Null until it is known, and for a refund. */
  readonly fee_currency: Currency | null;
  readonly fee_minor: number | null;
  readonly fee_tax_minor: number | null;
  /** The bank sent a refund back, so its customer is still owed it. */
  readonly returned: boolean;
}

/** What the provider took and gave back in a month, in the order it did. */
export const bookedMoney = async (db: Db, month: string): Promise<BookedMoney[]> => [
  ...(await db<BookedMoney[]>`
    select private.billing_day(m.at)::text as day, m.amount::float8 as amount_minor, p.currency, m.provider_id,
      m.document, i.buyer_name, p.description, p.method_label, p.applied, m.fee_currency,
      m.fee::float8 as fee_minor, m.fee_tax::float8 as fee_tax_minor, m.returned
    from (
      select p.id as payment_id, p.paid_at as at, p.total_minor as amount, p.provider_payment_id as provider_id,
        i.number as document, p.fee_currency, p.fee_minor - p.fee_tax_minor as fee, p.fee_tax_minor as fee_tax,
        false as returned
      from public.payments p
      left join public.invoices i on i.payment_id = p.id
      union all
      select r.payment_id, r.sent_at, -r.amount_minor, r.provider_refund_id, n.number, null, null, null,
        r.state = 'returned'
      from public.refunds r
      left join public.credit_notes n on n.refund_id = r.id
      where r.sent_at is not null
    ) m
    join public.payments p on p.id = m.payment_id
    left join public.invoices i on i.payment_id = p.id
    where to_char(private.billing_day(m.at), 'YYYY-MM') = ${month}
    order by m.at, m.provider_id`),
];

/** The file of a month's books is in our storage. */
export async function saveBooks(
  db: Db,
  { month, bytes }: { readonly month: string; readonly bytes: number },
  now: Date,
): Promise<void> {
  await db`
    insert into public.monthly_books (month, bytes, made_at) values (${month}, ${bytes}, ${iso(now)})
    on conflict (month) do nothing`;
}
