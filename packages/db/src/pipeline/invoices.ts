import {
  checkGstin,
  creditFor,
  dayOf,
  documentNumber,
  financialYear,
  taxedIn,
  treatmentFor,
  type Currency,
  type DocumentKind,
  type GstinStatus,
  type TaxPlace,
  type TaxTreatment,
} from '@cq/billing';
import { atomic, iso, MINUTE_MS, type Db } from './db';
import { audit } from './plan';

/**
 * Our tax invoices (step 15 section 4.3; F8-09, F8-10, F8-15): one for each payment that paid for something,
 * written when the payment is in the ledger and not together with it. So a customer has their plan at once,
 * and an invoice that cannot be written yet waits without a number. A credit note follows a refund of a
 * payment that has an invoice in the same way (F8-17).
 */

/**
 * What an invoice waits for:
 * - `seller`: our own details;
 * - `buyer`: the customer's;
 * - `lut`: the Letter of Undertaking of this financial year, without which an export would owe tax.
 */
export type InvoiceWaits = 'seller' | 'buyer' | 'lut';

export interface Uninvoiced {
  readonly paymentId: string;
  /** Null when its invoice can be written now. */
  readonly waits: InvoiceWaits | null;
}

/** The payments without an invoice, those that can have one first, then oldest first. */
export async function uninvoicedPayments(db: Db, now: Date, limit: number): Promise<Uninvoiced[]> {
  const rows = await db<{ id: string; waits: InvoiceWaits | null }[]>`
    select u.id, u.waits
    from (
      select p.id, p.paid_at, case
        when sd.only_one is null then 'seller'
        when d.workspace_id is null then 'buyer'
        when w.billing_country <> 'IN' and l.arn is null then 'lut'
      end as waits
      from public.payments p
      left join public.workspaces w on w.id = p.workspace_id
      left join public.billing_details d on d.workspace_id = p.workspace_id
      left join public.seller_details sd on true
      left join public.seller_luts l on l.financial_year = ${financialYear(dayOf(now))}
      where p.applied and not exists (select 1 from public.invoices i where i.payment_id = p.id)
    ) u
    order by u.waits is not null, u.paid_at, u.id
    limit ${limit}`;
  return rows.map(({ id, waits }) => ({ paymentId: id, waits }));
}

interface ToInvoice {
  readonly workspace_id: string;
  readonly description: string;
  readonly period_start: Date;
  readonly period_end: Date;
  readonly currency: Currency;
  readonly tax_treatment: TaxTreatment;
  readonly net: number;
  readonly cgst: number;
  readonly sgst: number;
  readonly igst: number;
  readonly total: number;
  readonly method_label: string;
  readonly paid_at: Date;
}

interface Parties {
  readonly seller_name: string;
  readonly seller_address: string;
  readonly seller_state: string;
  readonly seller_gstin: string;
  readonly seller_email: string;
  readonly sac: string;
  readonly buyer_name: string;
  readonly buyer_address: string;
  readonly buyer_country: string;
  readonly buyer_state: string | null;
  readonly gstin: string | null;
  readonly gstin_status: GstinStatus | null;
  readonly lut_arn: string | null;
}

/**
 * Writes a payment's invoice with the next number of the financial year, and gives that number. Null when
 * it has one already, or cannot have one yet.
 */
export async function issueInvoice(db: Db, paymentId: string, now: Date): Promise<string | null> {
  const day = dayOf(now);
  const year = financialYear(day);
  return atomic(db, async (tx) => {
    // Held, so another worker that is at the same payment sees the invoice it writes.
    const [payment] = await tx<ToInvoice[]>`
      select p.workspace_id, p.description, p.period_start, p.period_end, p.currency, p.tax_treatment,
             p.net_minor::float8 as net, p.cgst_minor::float8 as cgst, p.sgst_minor::float8 as sgst,
             p.igst_minor::float8 as igst, p.total_minor::float8 as total, p.method_label, p.paid_at
      from public.payments p
      where p.id = ${paymentId} and p.applied
      for update`;
    const [known] = await tx`select 1 from public.invoices i where i.payment_id = ${paymentId}`;
    if (!payment || known) return null;
    const [parties] = await tx<Parties[]>`
      select sd.legal_name as seller_name, sd.address as seller_address, sd.state as seller_state,
             sd.gstin as seller_gstin, sd.email as seller_email, sd.sac, d.legal_name as buyer_name,
             d.address as buyer_address, w.billing_country as buyer_country, d.state as buyer_state, d.gstin,
             d.gstin_status, case when w.billing_country <> 'IN' then l.arn end as lut_arn
      from public.workspaces w
      join public.billing_details d on d.workspace_id = w.id
      join public.seller_details sd on true
      left join public.seller_luts l on l.financial_year = ${year}
      where w.id = ${payment.workspace_id}`;
    if (!parties) return null;
    const { gstin, gstin_status, ...names } = parties;
    const place: TaxPlace = {
      sellerState: parties.seller_state,
      country: parties.buyer_country,
      state: parties.buyer_state,
    };
    if (treatmentFor(place) === 'export_lut' && parties.lut_arn === null) return null;

    const charge = taxedIn(place, { ...payment, treatment: payment.tax_treatment });
    const sequence = await nextNumber(tx, 'invoice', year);
    const number = documentNumber('invoice', day, sequence);
    await tx`
      insert into public.invoices ${tx({
        ...names,
        workspace_id: payment.workspace_id,
        payment_id: paymentId,
        financial_year: year,
        sequence,
        number,
        issued_on: day,
        buyer_gstin: gstin !== null && gstin_status !== 'inactive' && checkGstin(gstin).ok ? gstin : null,
        description: payment.description,
        period_start: iso(payment.period_start),
        period_end: iso(payment.period_end),
        currency: payment.currency,
        tax_treatment: charge.treatment,
        net_minor: charge.net,
        cgst_minor: charge.cgst,
        sgst_minor: charge.sgst,
        igst_minor: charge.igst,
        total_minor: charge.total,
        method_label: payment.method_label,
        paid_on: dayOf(payment.paid_at),
      })}`;
    await audit(tx, payment.workspace_id, null, 'invoice.issued', { number });
    return number;
  });
}

/** The refunds that our books have and that no credit note takes off their invoice yet, oldest first. */
export async function uncreditedRefunds(db: Db, limit: number): Promise<string[]> {
  const rows = await db<{ id: string }[]>`
    select r.id
    from public.refunds r
    where r.sent_at is not null and exists (select 1 from public.invoices i where i.payment_id = r.payment_id)
      and not exists (select 1 from public.credit_notes n where n.refund_id = r.id)
    order by r.sent_at, r.id
    limit ${limit}`;
  return rows.map((row) => row.id);
}

interface ToCredit {
  readonly workspace_id: string;
  readonly payment_id: string;
  readonly amount: number;
  readonly reason: string;
  readonly sent_at: Date;
}

interface Credited {
  readonly id: string;
  readonly number: string;
  readonly treatment: TaxTreatment;
  readonly net: number;
  readonly cgst: number;
  readonly sgst: number;
  readonly igst: number;
  readonly total: number;
  readonly before: number;
}

/**
 * Writes a refund's credit note with the next number of the financial year, and gives that number. Null when
 * it has one already, or its payment has no invoice.
 */
export async function issueCreditNote(db: Db, refundId: string, now: Date): Promise<string | null> {
  const day = dayOf(now);
  const year = financialYear(day);
  return atomic(db, async (tx) => {
    const [refund] = await tx<ToCredit[]>`
      select r.workspace_id, r.payment_id, r.amount_minor::float8 as amount, r.reason, r.sent_at
      from public.refunds r where r.id = ${refundId} and r.sent_at is not null`;
    if (!refund) return null;
    // Held as for its invoice, so the credit notes of one invoice are worked out one after another.
    await tx`select 1 from public.payments where id = ${refund.payment_id} for update`;
    const [known] = await tx`select 1 from public.credit_notes where refund_id = ${refundId}`;
    const [invoice] = await tx<Credited[]>`
      select i.id, i.number, i.tax_treatment as treatment, i.net_minor::float8 as net,
             i.cgst_minor::float8 as cgst, i.sgst_minor::float8 as sgst, i.igst_minor::float8 as igst,
             i.total_minor::float8 as total,
             (select coalesce(sum(n.total_minor), 0)::float8 from public.credit_notes n
              where n.invoice_id = i.id) as before
      from public.invoices i where i.payment_id = ${refund.payment_id}`;
    if (known || !invoice) return null;

    const credit = creditFor(invoice, invoice.before, refund.amount);
    const sequence = await nextNumber(tx, 'credit_note', year);
    const number = documentNumber('credit_note', day, sequence);
    await tx`
      insert into public.credit_notes ${tx({
        workspace_id: refund.workspace_id,
        refund_id: refundId,
        invoice_id: invoice.id,
        financial_year: year,
        sequence,
        number,
        issued_on: day,
        reason: refund.reason,
        refunded_on: dayOf(refund.sent_at),
        net_minor: credit.net,
        cgst_minor: credit.cgst,
        sgst_minor: credit.sgst,
        igst_minor: credit.igst,
        total_minor: credit.total,
      })}`;
    await audit(tx, refund.workspace_id, null, 'credit_note.issued', { number, invoice: invoice.number });
    return number;
  });
}

/**
 * The next number of a series in a financial year. Its row is held until the document is written, so
 * whoever comes next waits for it, and a document that is not written after all leaves no gap (F8-09).
 */
async function nextNumber(tx: Db, series: DocumentKind, year: string): Promise<number> {
  const [row] = await tx<{ last: number }[]>`
    insert into private.document_counters as c (series, financial_year, last) values (${series}, ${year}, 1)
    on conflict (series, financial_year) do update set last = c.last + 1
    returning c.last`;
  if (!row) throw new Error('a series of documents has a next number');
  return row.last;
}

const TABLES: Readonly<Record<DocumentKind, string>> = {
  invoice: 'public.invoices',
  credit_note: 'public.credit_notes',
};

export interface DocumentToPrint {
  readonly kind: DocumentKind;
  readonly id: string;
  readonly number: string;
  /** Opens its page while it is being printed. */
  readonly token: string;
  readonly attempt: number;
}

/** A print that has not come back by then is lost. */
const PRINT_LOST_MS = 2 * MINUTE_MS;
/** So many prints follow each other; after that a document is printed again every hour. */
export const DOCUMENT_PRINTS = 3;

/** Takes the next invoice, or credit note, without a PDF to print it, under a new token. */
export async function claimDocumentPrint(
  db: Db,
  kind: DocumentKind,
  now: Date,
): Promise<DocumentToPrint | null> {
  const table = db(TABLES[kind]);
  const [row] = await db<Omit<DocumentToPrint, 'kind'>[]>`
    with next as (
      select d.id
      from ${table} d
      where d.printed_at is null
        and (d.print_claimed_at is null or d.print_claimed_at <= case
          when d.print_attempts < ${DOCUMENT_PRINTS} then ${iso(new Date(now.getTime() - PRINT_LOST_MS))}::timestamptz
          else ${iso(new Date(now.getTime() - 60 * MINUTE_MS))}::timestamptz
        end)
      order by d.print_attempts, d.created_at, d.id
      limit 1
      for update skip locked
    )
    update ${table} d
    set print_claimed_at = ${iso(now)}, print_attempts = least(d.print_attempts + 1, 1000),
        print_token = private.new_token()
    from next
    where d.id = next.id
    returning d.id, d.number, d.print_token as token, d.print_attempts::int as attempt`;
  return row ? { kind, id: row.id, number: row.number, token: row.token, attempt: row.attempt } : null;
}

/** Its PDF is stored, so the page that was printed opens no more. False when another print came first. */
export async function saveDocumentPrint(
  db: Db,
  { kind, id, token }: Pick<DocumentToPrint, 'kind' | 'id' | 'token'>,
  now: Date,
): Promise<boolean> {
  const rows = await db`
    update ${db(TABLES[kind])}
    set printed_at = ${iso(now)}, print_token = null, print_claimed_at = null
    where id = ${id} and print_token = ${token}
    returning id`;
  return rows.length === 1;
}
