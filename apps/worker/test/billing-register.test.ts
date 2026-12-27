import type { BookedDocument, BookedMoney } from '@cq/db/pipeline';
import { describe, expect, it } from 'vitest';
import { booksReadme, creditNotesCsv, invoicesCsv, moneyCsv } from '../src/billing/register';

/* What our accountant reads of a month (step 15 section 4.3; F8-15), with the amounts of section 5's examples. */

const invoice = (over: Partial<BookedDocument> = {}): BookedDocument => ({
  id: '0a1b2c3d-0000-4000-8000-000000000001',
  kind: 'invoice',
  number: 'INV/2026-27/0142',
  issued_on: '2026-12-21',
  invoice_number: null,
  invoice_issued_on: null,
  reason: null,
  buyer_name: 'Northlight Digital LLP',
  buyer_country: 'IN',
  buyer_state: '27',
  buyer_gstin: '27AAKFN4821M1ZV',
  lut_arn: null,
  sac: '998314',
  description: 'Agency Starter, 21 Dec 2026 – 20 Jan 2027',
  currency: 'INR',
  tax_treatment: 'igst',
  net_minor: 999_900,
  cgst_minor: 0,
  sgst_minor: 0,
  igst_minor: 179_982,
  total_minor: 1_179_882,
  method_label: 'Visa card ending 4366',
  settled_on: '2026-12-21',
  provider_id: 'pay_1',
  ...over,
});

const money = (over: Partial<BookedMoney> = {}): BookedMoney => ({
  day: '2026-12-21',
  amount_minor: 1_179_882,
  currency: 'INR',
  provider_id: 'pay_1',
  document: 'INV/2026-27/0142',
  buyer_name: 'Northlight Digital LLP',
  description: 'Agency Starter, 21 Dec 2026 – 20 Jan 2027',
  method_label: 'Visa card ending 4366',
  applied: true,
  fee_currency: 'INR',
  fee_minor: 35_278,
  fee_tax_minor: 6_350,
  returned: false,
  ...over,
});

/** The rows of a CSV file, each by the names of its columns. No field here has a comma but those that are quoted. */
function read(csv: string): Record<string, string>[] {
  expect(csv.startsWith('\uFEFF')).toBe(true);
  const [head = [], ...rows] = csv
    .slice(1)
    .trimEnd()
    .split('\r\n')
    .map((line) =>
      [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(
        ([, quoted, plain]) => quoted?.replaceAll('""', '"') ?? plain ?? '',
      ),
    );
  return rows.map((row) => Object.fromEntries(head.map((name, index) => [name, row[index] ?? ''])));
}

describe('invoices.csv', () => {
  it('has all that a GST return asks for: another state, our own state and abroad', () => {
    const [other, own, abroad] = read(
      invoicesCsv([
        invoice(),
        invoice({
          number: 'INV/2026-27/0143',
          buyer_state: '09',
          buyer_gstin: null,
          tax_treatment: 'cgst_sgst',
          cgst_minor: 89_991,
          sgst_minor: 89_991,
          igst_minor: 0,
        }),
        invoice({
          number: 'INV/2026-27/0144',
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
      ]),
    );
    expect(other).toEqual({
      Invoice: 'INV/2026-27/0142',
      Date: '2026-12-21',
      Type: 'B2B',
      Customer: 'Northlight Digital LLP',
      GSTIN: '27AAKFN4821M1ZV',
      Country: 'India',
      'Place of supply': 'Maharashtra (27)',
      LUT: '',
      SAC: '998314',
      Description: 'Agency Starter, 21 Dec 2026 – 20 Jan 2027',
      Currency: 'INR',
      'Taxable value': '9999',
      'GST rate': '18',
      CGST: '0',
      SGST: '0',
      IGST: '1799.82',
      Total: '11798.82',
      'Paid on': '2026-12-21',
      'Paid by': 'Visa card ending 4366',
      'Razorpay payment': 'pay_1',
      PDF: 'pdf/Invoice INV-2026-27-0142.pdf',
    });
    expect(own).toMatchObject({
      Type: 'B2C',
      GSTIN: '',
      'Place of supply': 'Uttar Pradesh (09)',
      'GST rate': '18',
      CGST: '899.91',
      SGST: '899.91',
      IGST: '0',
    });
    expect(abroad).toMatchObject({
      Type: 'Export under LUT',
      Country: 'United Kingdom',
      'Place of supply': 'Outside India (United Kingdom)',
      LUT: 'AD0904260012345',
      Currency: 'USD',
      'Taxable value': '119',
      'GST rate': '0',
      IGST: '0',
      Total: '119',
    });
  });

  it('keeps a customer’s name from being read as a formula', () => {
    const [line] = read(invoicesCsv([invoice({ buyer_name: '=HYPERLINK("https://x.example")' })]));
    expect(line?.Customer).toBe(`'=HYPERLINK("https://x.example")`);
  });
});

describe('credit-notes.csv', () => {
  it('names the invoice each note is about, and why it was written', () => {
    const note = invoice({
      kind: 'credit_note',
      number: 'CN/2026-27/0001',
      issued_on: '2026-12-23',
      invoice_number: 'INV/2026-27/0142',
      invoice_issued_on: '2026-12-21',
      reason: 'Tracking was down for two days',
      net_minor: 100_000,
      igst_minor: 18_000,
      total_minor: 118_000,
      settled_on: '2026-12-22',
      provider_id: 'rfnd_1',
    });
    expect(read(creditNotesCsv([invoice(), note]))).toEqual([
      expect.objectContaining({
        'Credit note': 'CN/2026-27/0001',
        Date: '2026-12-23',
        Invoice: 'INV/2026-27/0142',
        'Invoice date': '2026-12-21',
        Type: 'B2B',
        'Taxable value': '1000',
        IGST: '180',
        Total: '1180',
        Reason: 'Tracking was down for two days',
        'Given back on': '2026-12-22',
        'Razorpay refund': 'rfnd_1',
        PDF: 'pdf/Credit note CN-2026-27-0001.pdf',
      }),
    ]);
    expect(read(invoicesCsv([invoice(), note]))).toHaveLength(1);
  });

  it('is a file with its columns alone in a month without any', () => {
    expect(read(creditNotesCsv([]))).toEqual([]);
    expect(creditNotesCsv([])).toContain('Credit note,Date,Invoice,Invoice date,Type,Customer,GSTIN');
  });
});

describe('money.csv', () => {
  it('has the fee apart from its GST, and what went back below zero', () => {
    const [paid, back] = read(
      moneyCsv([
        money(),
        money({
          amount_minor: -118_000,
          provider_id: 'rfnd_1',
          document: 'CN/2026-27/0001',
          fee_currency: null,
          fee_minor: null,
          fee_tax_minor: null,
        }),
      ]),
    );
    expect(paid).toEqual({
      Date: '2026-12-21',
      What: 'Payment',
      'Razorpay id': 'pay_1',
      Customer: 'Northlight Digital LLP',
      Document: 'INV/2026-27/0142',
      Description: 'Agency Starter, 21 Dec 2026 – 20 Jan 2027',
      'Paid by': 'Visa card ending 4366',
      Currency: 'INR',
      Amount: '11798.82',
      'Fee currency': 'INR',
      'Fee without GST': '352.78',
      'GST on the fee': '63.5',
      Note: '',
    });
    expect(back).toMatchObject({
      What: 'Refund',
      Document: 'CN/2026-27/0001',
      Amount: '-1180',
      'Fee without GST': '',
      Note: '',
    });
  });

  it('says what is missing, rather than leave a gap to be guessed (SP-35)', () => {
    const none = { fee_currency: null, fee_minor: null, fee_tax_minor: null };
    const notes = read(
      moneyCsv([
        money(none),
        money({ document: null }),
        money({ document: null, applied: false, ...none }),
        money({ document: null, applied: false, amount_minor: -1_179_882, ...none }),
        money({ amount_minor: -1_179_882, returned: true, ...none }),
      ]),
    ).map(({ Note }) => Note);
    expect(notes).toEqual([
      'Razorpay has not said what its fee is',
      'Its invoice is not written yet',
      'Paid for nothing, so there is no invoice. Razorpay has not said what its fee is',
      'Paid for nothing, so there is no credit note',
      'The bank sent it back, so the customer is still owed it',
    ]);
  });
});

describe('README.txt', () => {
  it('says which month it is, by India’s calendar, and that no amount was converted', () => {
    const text = booksReadme('2026-12', 'CiteQuotient', new Date('2026-12-31T22:00:00Z'));
    expect(text).toContain('CiteQuotient: the books of December 2026\r\nMade on 1 Jan 2027\r\n');
    expect(text).toContain('An invoice in dollars or pounds has no value in rupees here');
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
  });
});
