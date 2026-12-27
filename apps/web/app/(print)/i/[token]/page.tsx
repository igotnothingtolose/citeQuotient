import { documentTitle } from '@cq/billing';
import '@cq/billing/invoice.css';
import { InvoiceView } from '@cq/billing/view';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { invoiceDocument } from '../../../../lib/billing/invoices';
import { isClientLinkToken } from '../../../../lib/evidence/shared';
import type { PrintableDocument } from '../../../../lib/supabase/database';
import { createClient } from '../../../../lib/supabase/server';
import './paper.css';

/** The invoice or credit note that is being printed under this token; null for any other. */
const readPrintable = cache(async (token: string): Promise<PrintableDocument | null> => {
  if (!isClientLinkToken(token)) return null;
  // No session: printable_invoice checks the token, which works for minutes, and reads past row-level security.
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('printable_invoice', { p_token: token });
  if (error) throw new Error(`Could not read the invoice to print: ${error.message}`);
  return data;
});

export async function generateMetadata(props: PageProps<'/i/[token]'>): Promise<Metadata> {
  const { token } = await props.params;
  const invoice = await readPrintable(token);
  return {
    // The PDF is saved with it as its title.
    title: { absolute: invoice ? documentTitle(invoice.number) : 'Page not found' },
    referrer: 'no-referrer',
    robots: { index: false, follow: false, nocache: true },
  };
}

/**
 * One of our invoices or credit notes as a sheet of A4 (step 15 section 4.3; F8-15, F8-17), for the PDF
 * service alone: the address opens while the PDF is being made, and to nobody after that. The Owner reads the
 * same document on the billing page.
 */
export default async function InvoicePage(props: PageProps<'/i/[token]'>) {
  const { token } = await props.params;
  const invoice = await readPrintable(token);
  if (!invoice) notFound();
  return (
    <main className="invoice-sheet" data-printable data-sheet>
      <InvoiceView invoice={invoiceDocument(invoice, invoice.credits)} heading="h1" />
    </main>
  );
}
