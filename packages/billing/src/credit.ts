import { isMinor, shareOf } from './money';
import { taxIn, type Taxed } from './tax';

/**
 * What a credit note takes back of its invoice (step 15 sections 4.2 and 4.10; F8-17): an amount of what was
 * paid with the tax that was in it, so a customer who claimed that tax gives the same part of it back.
 */

/** An amount of a charge, each tax in it to the nearest minor unit. */
function partOf(charge: Taxed, total: number): Taxed {
  const half = shareOf(charge.cgst, total, charge.total);
  const igst = shareOf(charge.igst, total, charge.total);
  return { ...charge, net: total - half - half - igst, cgst: half, sgst: half, igst, total };
}

/**
 * The part of a charge that is given back after `before` of it was. Counted from the start each time, so the
 * credit notes of an invoice that is given back bit by bit add up to it, to the last paisa.
 */
export function creditFor(charge: Taxed, before: number, amount: number): Taxed {
  if (!isMinor(before) || !isMinor(amount) || amount === 0 || before + amount > charge.total)
    throw new RangeError('no more is given back than was paid');
  const [then, now] = [partOf(charge, before), partOf(charge, before + amount)];
  const [cgst, igst] = [now.cgst - then.cgst, now.igst - then.igst];
  const tax = { cgst, sgst: cgst, igst };
  return { treatment: charge.treatment, ...tax, net: amount - taxIn(tax), total: amount };
}
