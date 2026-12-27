import { documentPdfObjectKey } from '@cq/adapters/storage';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadableFiles } from '../../lib/storage';
import { fakeDb, filterValue, type FakeDb } from '../workspaces/fake-db';
import { CREDIT_NOTE_ID, creditNoteRow, INVOICE_ID, invoiceRow, invoiceWords, paymentRow, W } from './rows';

/*
 * An invoice where it is read (step 15 section 4.3; F8-09, F8-10, F8-15, F8-17), and the credit note of what
 * went back of it: the list, the sheet that is printed, and the PDF the Owner downloads.
 */

const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/supabase/server', () => server);
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
}));

const { fetchInvoices, invoiceDocument, ownerDocumentPdf } = await import('../../lib/billing/invoices');
const { default: InvoicePage, generateMetadata } = await import('../../app/(print)/i/[token]/page');

const PRIYA = '6f1c2a3b-0000-4000-8000-00000000000a';

let db: FakeDb;
beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
});

describe('the list of invoices', () => {
  it('has the address of a PDF once it is printed', async () => {
    db.on('payments', 'select', { data: [paymentRow()], error: null });
    db.on(
      'invoices',
      'select',
      { data: [invoiceRow({ printed_at: null })], error: null },
      {
        data: [invoiceRow()],
        error: null,
      },
    );
    expect((await fetchInvoices(db.client, W))[0]).toMatchObject({ pdf: null, status: 'Paid' });
    expect((await fetchInvoices(db.client, W))[0]).toMatchObject({
      pdf: `/api/workspaces/${W}/invoices/${INVOICE_ID}/pdf`,
      document: { number: 'INV/2026-27/0142', buyer: { country: 'India', state: '27' }, credits: null },
    });
    // What was paid for nothing has no invoice; our team gives it back.
    expect(filterValue(db.queriesOn('payments', 'select')[0]!, 'eq', 'applied')).toBe(true);
  });

  it('has what went back of an invoice beneath it, in the words of that invoice (F8-17)', async () => {
    const other = { id: '1c2d3e4f-0000-4000-8000-000000000002', payment_id: 'p0' };
    db.on('payments', 'select', {
      data: [paymentRow({ refunded_minor: 500_000 }), paymentRow({ id: 'p0' })],
      error: null,
    });
    db.on('invoices', 'select', { data: [invoiceRow(other), invoiceRow()], error: null });
    db.on('credit_notes', 'select', { data: [creditNoteRow()], error: null });
    const lines = await fetchInvoices(db.client, W);
    expect(lines.map(({ status }) => status)).toEqual(['Partly refunded', 'Credit note', 'Paid']);
    expect(lines[1]).toMatchObject({
      pdf: `/api/workspaces/${W}/credit-notes/${CREDIT_NOTE_ID}/pdf`,
      date: '5 Dec 2026',
      period: 'For INV/2026-27/0142',
      total: '−₹5,000.00',
      method: 'To UPI AutoPay',
      document: {
        number: 'CN/2026-27/0003',
        issuedOn: '2026-12-05',
        paidOn: '2026-12-04',
        buyer: { legalName: 'Northlight Digital LLP' },
        charge: { treatment: 'igst', net: 423_729, igst: 76_271, total: 500_000 },
        credits: {
          number: 'INV/2026-27/0142',
          issuedOn: '2026-11-21',
          reason: 'Tracking was down for two days',
        },
      },
    });
    const [query] = db.queriesOn('credit_notes', 'select');
    expect(filterValue(query!, 'eq', 'workspace_id')).toBe(W);
  });

  it.each(['payments', 'invoices', 'credit_notes'])('says when %s cannot be read', async (table) => {
    db.on(table, 'select', { data: null, error: { message: 'down' } });
    await expect(fetchInvoices(db.client, W)).rejects.toThrow('Could not read the workspace');
  });
});

describe('the sheet the PDF service prints', () => {
  // A token's shape (43 base64url characters), not a real one.
  const token = 'test-invoice-token'.padEnd(43, '0');
  const props = (value: string) => ({
    params: Promise.resolve({ token: value }),
    searchParams: Promise.resolve({}),
  });

  it('is the invoice alone, on one sheet, with its number as the title', async () => {
    db.onRpc('printable_invoice', { data: { ...invoiceWords(), credits: null }, error: null });
    const html = renderToStaticMarkup(await InvoicePage(props(token)));
    expect(html).toMatch(/^<main class="invoice-sheet" data-printable="true" data-sheet="true">/);
    expect(html).toContain('<h1>Tax invoice</h1>');
    expect(html).toContain('IGST at 18%');
    expect(html).toContain('₹11,798.82');
    expect(db.rpcCalls).toContainEqual({ name: 'printable_invoice', args: { p_token: token } });
    expect(await generateMetadata(props(token))).toMatchObject({
      title: { absolute: 'Invoice INV/2026-27/0142' },
      referrer: 'no-referrer',
      robots: { index: false, follow: false },
    });
  });

  it('is a credit note when it takes something of an invoice back (F8-17)', async () => {
    const { number, issued_on, reason, refunded_on, net_minor, igst_minor, total_minor } = creditNoteRow();
    const words = { number, issued_on, net_minor, igst_minor, total_minor, paid_on: refunded_on };
    const credits = { number: 'INV/2026-27/0142', issued_on: '2026-11-21', reason };
    db.onRpc('printable_invoice', { data: { ...invoiceWords(words), credits }, error: null });
    const html = renderToStaticMarkup(await InvoicePage(props(token)));
    expect(html).toContain('<h1>Credit note</h1>');
    expect(html).toContain('<b>INV/2026-27/0142</b><p>of 21 Nov 2026</p>');
    expect(html).toContain('Given back 4 Dec 2026 · UPI AutoPay. Reason: Tracking was down for two days');
    expect(await generateMetadata(props(token))).toMatchObject({
      title: { absolute: 'Credit note CN/2026-27/0003' },
    });
  });

  it('is an export with the country in words for a customer abroad (F8-10)', () => {
    const invoice = invoiceDocument(
      invoiceWords({
        buyer_name: 'Kettle & Key Agency Ltd',
        buyer_country: 'GB',
        buyer_state: null,
        buyer_gstin: null,
        lut_arn: 'AD0904260012345',
        currency: 'USD',
        tax_treatment: 'export_lut',
        net_minor: 11_900,
        igst_minor: 0,
        total_minor: 11_900,
      }),
    );
    expect(invoice).toMatchObject({
      lut: 'AD0904260012345',
      buyer: { country: 'United Kingdom', state: null },
      charge: { treatment: 'export_lut', net: 11_900, total: 11_900 },
    });
  });

  it('opens to nobody else: an old token, a made-up one, or something that is none', async () => {
    db.onRpc('printable_invoice', { data: null, error: null });
    await expect(InvoicePage(props(token))).rejects.toThrow('not found');
    db.rpcCalls.length = 0;
    await expect(InvoicePage(props('../../secret'))).rejects.toThrow('not found');
    expect(db.rpcCalls).toEqual([]);
  });
});

describe('an invoice’s PDF', () => {
  const getFile = vi.fn();
  const store = { getFile } as unknown as ReadableFiles;
  const as = (role: 'owner' | 'admin' | 'member') => {
    db.on('members', 'select', { data: [{ workspace_id: W, role, status: 'active' }], error: null });
    db.on('workspaces', 'select', {
      data: [
        { id: W, type: 'agency', name: 'Northlight', status: 'active', created_at: '2026-11-01T00:00:00Z' },
      ],
      error: null,
    });
  };
  const ask = (over: { user?: string | null; workspace?: string; invoice?: string } = {}) =>
    ownerDocumentPdf(
      { supabase: db.client, userId: over.user === undefined ? PRIYA : over.user },
      over.workspace ?? W,
      'invoice',
      over.invoice ?? INVOICE_ID,
      store,
    );

  beforeEach(() => {
    as('owner');
    db.on('invoices', 'select', {
      data: { id: INVOICE_ID, number: 'INV/2026-27/0142', printed_at: '2026-11-21T06:00:09Z' },
      error: null,
    });
    getFile.mockResolvedValue({ body: Buffer.from('%PDF-1.7 test') });
  });

  it('is the Owner’s to download, named by its number and never kept on the way', async () => {
    const response = await ask();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="Invoice INV-2026-27-0142.pdf"; filename*=UTF-8\'\'Invoice%20INV-2026-27-0142.pdf',
    );
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(getFile).toHaveBeenCalledWith(documentPdfObjectKey('invoice', INVOICE_ID));
    const [query] = db.queriesOn('invoices', 'select');
    expect(filterValue(query!, 'eq', 'workspace_id')).toBe(W);
    expect(filterValue(query!, 'eq', 'id')).toBe(INVOICE_ID);
  });

  it('has a credit note beside it, found among the credit notes alone', async () => {
    db.on('credit_notes', 'select', {
      data: { id: CREDIT_NOTE_ID, number: 'CN/2026-27/0003', printed_at: '2026-12-05T06:00:09Z' },
      error: null,
    });
    const caller = { supabase: db.client, userId: PRIYA };
    const response = await ownerDocumentPdf(caller, W, 'credit_note', CREDIT_NOTE_ID, store);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('Credit note CN-2026-27-0003.pdf');
    expect(getFile).toHaveBeenCalledWith(documentPdfObjectKey('credit_note', CREDIT_NOTE_ID));
    expect(db.queriesOn('invoices', 'select')).toEqual([]);
    as('admin');
    expect((await ownerDocumentPdf(caller, W, 'credit_note', CREDIT_NOTE_ID, store)).status).toBe(403);
  });

  it('is nobody else’s: not an Admin’s, not a stranger’s (FD-15)', async () => {
    expect((await ask({ user: null })).status).toBe(401);
    expect((await ask({ workspace: '6f1c2a3b-0000-4000-8000-000000000002' })).status).toBe(404);
    expect((await ask({ invoice: '../../secret' })).status).toBe(404);
    for (const role of ['admin', 'member'] as const) {
      as(role);
      expect((await ask()).status).toBe(403);
    }
    expect(getFile).not.toHaveBeenCalled();
  });

  it('is not there before it is printed, or for another workspace’s invoice', async () => {
    db.on('invoices', 'select', {
      data: { id: INVOICE_ID, number: 'INV/2026-27/0142', printed_at: null },
      error: null,
    });
    expect((await ask()).status).toBe(404);
    db.on('invoices', 'select', { data: null, error: null });
    expect((await ask()).status).toBe(404);
    expect(getFile).not.toHaveBeenCalled();
  });

  it('says that it cannot be opened just now', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    getFile.mockResolvedValue(null);
    expect((await ask()).status).toBe(503);
    db.on('invoices', 'select', { data: null, error: { message: 'down' } });
    expect((await ask()).status).toBe(500);
    log.mockRestore();
  });
});
