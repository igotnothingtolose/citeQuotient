import type { Currency } from './money';
import { shareOf } from './money';

/**
 * Tax on what we sell (F8-09, F8-10; step 15 sections 4.3 and 4.4). Prices are before tax. A customer in
 * India pays GST at 18%: half to the centre and half to the state when both of us are in the same state,
 * all of it as IGST otherwise. One abroad pays none, because exports are zero-rated under our Letter of
 * Undertaking. The country decides this, not the currency.
 */

export const GST_PERCENT = 18;

/** How an invoice is taxed. */
export const TAX_TREATMENTS = ['cgst_sgst', 'igst', 'export_lut'] as const;
export type TaxTreatment = (typeof TAX_TREATMENTS)[number];

export interface TaxPlace {
  /** The GST code of the state we are registered in. */
  readonly sellerState: string;
  /** The customer's billing country, as an ISO code. */
  readonly country: string;
  /** The GST code of the customer's state; needed in India. */
  readonly state: string | null;
}

export interface Taxed {
  readonly treatment: TaxTreatment;
  readonly net: number;
  readonly cgst: number;
  readonly sgst: number;
  readonly igst: number;
  readonly total: number;
}

export function treatmentFor(place: TaxPlace): TaxTreatment {
  if (place.country !== 'IN') return 'export_lut';
  if (place.state === null) throw new RangeError('a customer in India has a state');
  return place.state === place.sellerState ? 'cgst_sgst' : 'igst';
}

/** An amount before tax, with the tax it carries and what it comes to. */
export function taxOn(net: number, place: TaxPlace): Taxed {
  const treatment = treatmentFor(place);
  const half = treatment === 'cgst_sgst' ? shareOf(net, GST_PERCENT / 2, 100) : 0;
  const igst = treatment === 'igst' ? shareOf(net, GST_PERCENT, 100) : 0;
  return { treatment, net, cgst: half, sgst: half, igst, total: net + half + half + igst };
}

/** A charge that was worked out before, with its tax in the parts its treatment has. */
export function taxedAs(treatment: TaxTreatment, net: number, tax: number): Taxed {
  if (treatment === 'export_lut' ? tax !== 0 : treatment === 'cgst_sgst' && tax % 2 !== 0)
    throw new RangeError(`${tax} is not a tax of ${treatment}`);
  const half = treatment === 'cgst_sgst' ? tax / 2 : 0;
  const igst = treatment === 'igst' ? tax : 0;
  return { treatment, net, cgst: half, sgst: half, igst, total: net + tax };
}

/**
 * A charge as its invoice states it, for where the customer is on that day (decision S15-46). Somebody who
 * corrects their state after the amount was worked out changes which taxes it holds and not what they paid;
 * a paisa may move from the tax to the price, because CGST and SGST are the same.
 */
export function taxedIn(place: TaxPlace, charged: Taxed): Taxed {
  const treatment = treatmentFor(place);
  if (treatment === charged.treatment) return charged;
  if (treatment === 'export_lut' || charged.treatment === 'export_lut')
    throw new RangeError('a charge within India does not become an export, nor the other way round');
  const tax = taxIn(charged);
  const kept = treatment === 'cgst_sgst' ? tax - (tax % 2) : tax;
  return taxedAs(treatment, charged.total - kept, kept);
}

/** Everything that is tax in an amount. */
export const taxIn = ({ cgst, sgst, igst }: Pick<Taxed, 'cgst' | 'sgst' | 'igst'>): number =>
  cgst + sgst + igst;

/** The tax lines as an invoice prints them; none for an export. */
export function taxLines(taxed: Taxed): { readonly label: string; readonly minor: number }[] {
  if (taxed.treatment === 'cgst_sgst')
    return [
      { label: `CGST at ${GST_PERCENT / 2}%`, minor: taxed.cgst },
      { label: `SGST at ${GST_PERCENT / 2}%`, minor: taxed.sgst },
    ];
  return taxed.treatment === 'igst' ? [{ label: `IGST at ${GST_PERCENT}%`, minor: taxed.igst }] : [];
}

/** In place of tax on an export's invoice (section 4.4). */
export const EXPORT_WORDING = 'Supply meant for export under LUT without payment of IGST';

/**
 * The most that a card or a UPI mandate may take in India without the customer approving that very payment
 * (section 4.6): ₹15,000, tax included. Anything above it is paid by a payment link instead.
 */
export const AUTO_DEBIT_LIMIT_MINOR = 1_500_000;

/** `auto`: the provider charges a saved method each period. `link`: each period is paid by a link. */
export const COLLECTIONS = ['auto', 'link'] as const;
export type Collection = (typeof COLLECTIONS)[number];

export const collectionFor = (currency: Currency, totalMinor: number): Collection =>
  currency === 'INR' && totalMinor > AUTO_DEBIT_LIMIT_MINOR ? 'link' : 'auto';
