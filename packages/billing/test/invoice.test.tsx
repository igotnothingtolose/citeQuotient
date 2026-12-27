import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  checkGstin,
  chargeWords,
  creditFor,
  documentFileName,
  documentNumber,
  documentTitle,
  exportNote,
  periodFrom,
  placeOfSupply,
  taxIn,
  taxOn,
  taxedIn,
  type InvoiceDocument,
  type TaxPlace,
} from '../src/index';
import { InvoiceView } from '../src/view/invoice';

/*
 * The invoice as it is read (F8-09, F8-10, F8-15): the requirements' three cases, for a company in Uttar
 * Pradesh.
 */

const inMaharashtra: TaxPlace = { sellerState: '09', country: 'IN', state: '27' };
const inUttarPradesh: TaxPlace = { sellerState: '09', country: 'IN', state: '09' };
const inTheUk: TaxPlace = { sellerState: '09', country: 'GB', state: null };

const december = periodFrom('2026-12-21', 'month');
const STARTER: InvoiceDocument = {
  number: documentNumber('invoice', '2026-12-21', 142),
  issuedOn: '2026-12-21',
  seller: {
    legalName: 'Example Software Private Limited',
    address: '1 Example Road\nLucknow 226001, Uttar Pradesh',
    gstin: '09AAMCA7316R1ZW',
    email: 'billing@example.com',
  },
  buyer: {
    legalName: 'Northlight Digital LLP',
    address: '4 Example Lane\nPune 411045, Maharashtra',
    country: 'India',
    state: '27',
    gstin: '27AAKFN4821M1ZV',
  },
  sac: '998314',
  lut: null,
  description: chargeWords({
    kind: 'renewal',
    planName: 'Agency Starter',
    fromName: null,
    period: december,
    left: null,
    days: null,
    creditMinor: null,
    currency: 'INR',
  }),
  currency: 'INR',
  charge: taxOn(999_900, inMaharashtra),
  paidOn: '2026-12-21',
  method: 'UPI AutoPay',
  credits: null,
};
const KETTLE: InvoiceDocument = {
  ...STARTER,
  buyer: {
    legalName: 'Kettle & Key Agency Ltd',
    address: '12 Wharf Street, Bristol BS1 4RN',
    country: 'United Kingdom',
    state: null,
    gstin: null,
  },
  lut: 'AD0904260012345',
  currency: 'USD',
  charge: taxOn(11_900, inTheUk),
  method: 'Visa card ending 4366',
};

/** The words of the invoice, one line for each piece of text. */
const read = (invoice: InvoiceDocument): string[] =>
  renderToStaticMarkup(<InvoiceView invoice={invoice} />)
    .replace(/<!-- -->/g, '')
    .split(/<[^>]+>|\n/)
    .map((words) => words.replaceAll('&amp;', '&').trim())
    .filter(Boolean);

describe('an invoice', () => {
  it('has everything a customer in another state needs for the input tax credit', () => {
    expect(read(STARTER)).toEqual([
      'Tax invoice',
      'INV/2026-27/0142 · 21 Dec 2026',
      'Example Software Private Limited',
      '1 Example Road',
      'Lucknow 226001, Uttar Pradesh',
      'GSTIN 09AAMCA7316R1ZW',
      'billing@example.com',
      'Billed to',
      'Northlight Digital LLP',
      '4 Example Lane',
      'Pune 411045, Maharashtra',
      'GSTIN 27AAKFN4821M1ZV',
      'Place of supply',
      'Maharashtra (27)',
      'Description',
      'Amount',
      'Agency Starter, 21 Dec 2026 – 20 Jan 2027',
      'SAC 998314',
      '₹9,999.00',
      'IGST at 18%',
      '₹1,799.82',
      'Total',
      '₹11,798.82',
      'Paid 21 Dec 2026 · UPI AutoPay. Invoices are numbered in sequence per financial year.',
      'Tax payable on reverse charge: no. This invoice is made by computer and needs no signature.',
    ]);
  });

  it('splits the tax for a customer in our own state', () => {
    const words = read({
      ...STARTER,
      buyer: { ...STARTER.buyer, state: '09', gstin: '09AAKFN4821M1ZT' },
      charge: taxOn(999_900, inUttarPradesh),
    });
    expect(words).toContain('Uttar Pradesh (09)');
    expect(words.slice(words.indexOf('CGST at 9%'), words.indexOf('Total') + 2)).toEqual([
      'CGST at 9%',
      '₹899.91',
      'SGST at 9%',
      '₹899.91',
      'Total',
      '₹11,798.82',
    ]);
  });

  it('carries the export wording in place of tax, and the country it goes to', () => {
    const words = read(KETTLE);
    expect(words).toContain(
      'Supply meant for export under LUT without payment of IGST · LUT AD0904260012345',
    );
    expect(words).toContain('Outside India (United Kingdom)');
    expect(words).toContain('Kettle & Key Agency Ltd');
    expect(words.filter((each) => each === '$119.00')).toHaveLength(2);
    expect(words.join(' ')).not.toMatch(/[CSI]GST at/);
  });

  it('names the country once, also when the address ends with it', () => {
    const lines = (address: string) =>
      read({ ...KETTLE, buyer: { ...KETTLE.buyer, address } }).filter((each) => /united kingdom/i.test(each));
    expect(lines('12 Wharf Street, Bristol')).toEqual(['United Kingdom', 'Outside India (United Kingdom)']);
    expect(lines('12 Wharf Street, Bristol, UNITED KINGDOM')).toEqual([
      '12 Wharf Street, Bristol, UNITED KINGDOM',
      'Outside India (United Kingdom)',
    ]);
  });

  it('is one to a consumer without a GSTIN (F8-17)', () => {
    const words = read({ ...STARTER, buyer: { ...STARTER.buyer, gstin: null } });
    expect(words.filter((each) => each.startsWith('GSTIN'))).toEqual(['GSTIN 09AAMCA7316R1ZW']);
  });

  it('is the page’s own heading where it is the whole page', () => {
    expect(renderToStaticMarkup(<InvoiceView invoice={STARTER} heading="h1" />)).toContain(
      '<h1>Tax invoice</h1>',
    );
  });

  it('has words for its place and its export only where they belong', () => {
    expect(placeOfSupply(STARTER)).toBe('Maharashtra (27)');
    expect(exportNote(STARTER)).toBeNull();
    // The sample's registration numbers are ones that could exist.
    expect(checkGstin(STARTER.seller.gstin)).toMatchObject({ ok: true, stateCode: '09' });
    expect(checkGstin(STARTER.buyer.gstin!)).toMatchObject({ ok: true, stateCode: '27' });
  });
});

describe('a credit note', () => {
  const note: InvoiceDocument = {
    ...STARTER,
    number: documentNumber('credit_note', '2027-01-05', 1),
    issuedOn: '2027-01-05',
    charge: creditFor(STARTER.charge, 0, 500_000),
    paidOn: '2027-01-04',
    credits: { number: STARTER.number, issuedOn: STARTER.issuedOn, reason: 'Agreed with the customer' },
  };

  it('is the invoice’s sheet with the amount given back, and names the invoice (rule 53)', () => {
    expect(read(note)).toEqual([
      'Credit note',
      'CN/2026-27/0001 · 5 Jan 2027',
      'Example Software Private Limited',
      '1 Example Road',
      'Lucknow 226001, Uttar Pradesh',
      'GSTIN 09AAMCA7316R1ZW',
      'billing@example.com',
      'Credited to',
      'Northlight Digital LLP',
      '4 Example Lane',
      'Pune 411045, Maharashtra',
      'GSTIN 27AAKFN4821M1ZV',
      'Place of supply',
      'Maharashtra (27)',
      'For the tax invoice',
      'INV/2026-27/0142',
      'of 21 Dec 2026',
      'Description',
      'Amount',
      'Agency Starter, 21 Dec 2026 – 20 Jan 2027',
      'SAC 998314',
      '₹4,237.29',
      'IGST at 18%',
      '₹762.71',
      'Total credited',
      '₹5,000.00',
      'Given back 4 Jan 2027 · UPI AutoPay. Reason: Agreed with the customer',
      'This credit note is made by computer and needs no signature.',
    ]);
  });

  it('is called one in its title and in the name of its PDF', () => {
    expect([STARTER, note].map(({ number }) => documentTitle(number))).toEqual([
      'Invoice INV/2026-27/0142',
      'Credit note CN/2026-27/0001',
    ]);
    expect([STARTER, note].map(({ number }) => documentFileName(number))).toEqual([
      'Invoice INV-2026-27-0142.pdf',
      'Credit note CN-2026-27-0001.pdf',
    ]);
  });
});

describe('a customer who corrects their state after the amount was worked out', () => {
  it('pays what the page said, with the taxes of where they are', () => {
    const charged = taxOn(999_900, inMaharashtra);
    expect(taxedIn(inUttarPradesh, charged)).toEqual(taxOn(999_900, inUttarPradesh));
    expect(taxedIn(inMaharashtra, taxOn(999_900, inUttarPradesh))).toEqual(charged);
    expect(taxedIn(inMaharashtra, charged)).toBe(charged);
  });

  it('never pays another total: at most a paisa of the tax becomes price', () => {
    for (let net = 600_000; net < 600_200; net += 1) {
      const charged = taxOn(net, inMaharashtra);
      const now = taxedIn(inUttarPradesh, charged);
      expect(now.total).toBe(charged.total);
      expect(now.cgst).toBe(now.sgst);
      expect(taxIn(charged) - taxIn(now)).toBe(taxIn(charged) % 2);
    }
  });

  it('does not turn an export into anything else', () => {
    expect(() => taxedIn(inTheUk, taxOn(999_900, inMaharashtra))).toThrow(RangeError);
    expect(() => taxedIn(inMaharashtra, taxOn(11_900, inTheUk))).toThrow(RangeError);
  });
});
