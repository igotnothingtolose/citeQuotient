import { invoicePrintPath, taxOn, type TaxPlace } from '@cq/billing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { printShop, readPdf, type PrintShop } from './paper';

/*
 * Our invoices as PDFs (step 15 section 4.3 and its testing instructions; F8-09, F8-10, F8-15): the three
 * cases of the requirements, each one sheet of A4, and the credit note of money that went back (F8-17). CI
 * runs this after the build.
 */

const token = (name: string) => `${name}-invoice`.padEnd(43, '0');

/** As `printable_invoice` answers. The companies and their numbers are made up. */
function invoice(place: TaxPlace, net: number, over: Readonly<Record<string, unknown>> = {}) {
  const { treatment, cgst, sgst, igst, total } = taxOn(net, place);
  return {
    number: 'INV/2026-27/0142',
    issued_on: '2026-12-21',
    seller_name: 'Example Software Private Limited',
    seller_address: '1 Example Road\nLucknow 226001, Uttar Pradesh',
    seller_state: '09',
    seller_gstin: '09AAMCA7316R1ZW',
    seller_email: 'billing@example.com',
    sac: '998314',
    buyer_name: 'Northlight Digital LLP',
    buyer_address: '4 Example Lane\nPune 411045, Maharashtra',
    buyer_country: place.country,
    buyer_state: place.state,
    buyer_gstin: '27AAKFN4821M1ZV',
    lut_arn: null,
    description: 'Agency Starter, 21 Dec 2026 – 20 Jan 2027',
    currency: 'INR',
    tax_treatment: treatment,
    net_minor: net,
    cgst_minor: cgst,
    sgst_minor: sgst,
    igst_minor: igst,
    total_minor: total,
    method_label: 'UPI AutoPay',
    paid_on: '2026-12-21',
    credits: null,
    ...over,
  };
}

const ABROAD = { sellerState: '09', country: 'GB', state: null };
const INVOICES = {
  igst: invoice({ sellerState: '09', country: 'IN', state: '27' }, 999_900),
  cgst: invoice({ sellerState: '09', country: 'IN', state: '09' }, 999_900, {
    buyer_address: '4 Example Lane\nNoida 201301, Uttar Pradesh',
    buyer_gstin: '09AAKFN4821M1ZT',
  }),
  export: invoice(ABROAD, 11_900, {
    buyer_name: 'Kettle & Key Agency Ltd',
    buyer_address: '12 Wharf Street, Bristol BS1 4RN',
    buyer_gstin: null,
    lut_arn: 'AD0904260012345',
    currency: 'USD',
    method_label: 'Visa card ending 4366',
  }),
  credit: invoice({ sellerState: '09', country: 'IN', state: '27' }, 999_900, {
    number: 'CN/2026-27/0003',
    issued_on: '2026-12-28',
    paid_on: '2026-12-27',
    credits: { number: 'INV/2026-27/0142', issued_on: '2026-12-21', reason: 'Bought twice by mistake' },
  }),
  // As long as an address, a name and a description may be.
  longest: invoice(ABROAD, 11_900, {
    buyer_name: 'Kettle and Key and Everything Else Agency Limited '.repeat(4),
    buyer_address: Array.from({ length: 12 }, (_, line) => `Line ${line + 1} of a very long address`).join(
      '\n',
    ),
    buyer_gstin: null,
    lut_arn: 'AD0904260012345',
    description: 'Upgrade from Agency Starter to Agency Growth: 12 of 30 days, until 20 Jan 2027 '.repeat(3),
    currency: 'USD',
  }),
};
type Name = keyof typeof INVOICES;

let shop: PrintShop;
beforeAll(async () => {
  shop = await printShop({
    printable_invoice: Object.fromEntries(Object.entries(INVOICES).map(([name, row]) => [token(name), row])),
  });
});
afterAll(() => shop?.close());

const print = async (name: string) => {
  const response = await shop.ask(invoicePrintPath(token(name)));
  expect(response.status, shop.log.at(-1)).toBe(200);
  return readPdf(new Uint8Array(await response.arrayBuffer()));
};

describe('an invoice, printed', () => {
  it.each<{ name: Name; what: string }>([
    { name: 'igst', what: 'IGST for a customer in another state' },
    { name: 'cgst', what: 'CGST and SGST for one in our own' },
    { name: 'export', what: 'the export wording for one abroad' },
    { name: 'credit', what: 'a credit note' },
    { name: 'longest', what: 'the longest there can be' },
  ])('is one tagged sheet of A4 with our fonts: $what', async ({ name }) => {
    const pdf = await print(name);
    expect(pdf.pages).toBe(1);
    expect(pdf.a4).toBe(true);
    expect(pdf.title).toBe(name === 'credit' ? 'Credit note CN/2026-27/0003' : 'Invoice INV/2026-27/0142');
    expect([...pdf.fonts]).toEqual(expect.arrayContaining(['Inter', 'Space Grotesk']));
    expect([pdf.count('H1'), pdf.count('Table')]).toEqual([1, 1]);
    // The heads, the line with its tax, and the total.
    expect(pdf.count('TR')).toBe({ igst: 4, cgst: 5, export: 3, credit: 4, longest: 3 }[name]);
  });

  it('has the amounts and the tax the requirements work out', async () => {
    const page = async (name: Name) => (await shop.open(invoicePrintPath(token(name)))).html;
    expect(await page('igst')).toMatch(/IGST at 18%.*₹1,799\.82.*₹11,798\.82/s);
    expect(await page('cgst')).toMatch(/CGST at 9%.*₹899\.91.*SGST at 9%.*₹899\.91.*₹11,798\.82/s);
    const abroad = await page('export');
    expect(abroad).toContain('Supply meant for export under LUT without payment of IGST');
    expect(abroad).toContain('$119.00');
    expect(abroad).not.toMatch(/[CSI]GST at/);
    expect(await page('credit')).toMatch(
      /Credit note.*INV\/2026-27\/0142.*IGST at 18%.*₹1,799\.82.*Total credited.*₹11,798\.82.*Bought twice/s,
    );
  });

  it('is not printed under an address that nobody was given', async () => {
    const response = await shop.ask(invoicePrintPath(token('unknown')));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'page', reason: 'the page answered HTTP 404' });
  });
});
