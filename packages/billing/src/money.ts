/**
 * Money is whole minor units with its currency: paise, cents and pence. Nothing here holds a fraction of
 * one, so an invoice's lines always add up to what was charged.
 */

export const CURRENCIES = ['INR', 'USD', 'GBP'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** Whether an amount is one we can charge or store. */
export const isMinor = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

/** `part ÷ whole` of an amount, to the nearest minor unit. */
export function shareOf(minor: number, part: number, whole: number): number {
  if (!isMinor(minor)) throw new RangeError('an amount is whole minor units, not below zero');
  if (!(whole > 0) || !(part >= 0)) throw new RangeError('a share is taken of something');
  return Math.round((minor * part) / whole);
}

const LOCALES: Readonly<Record<Currency, string>> = { INR: 'en-IN', USD: 'en-US', GBP: 'en-GB' };

/** "₹11,798.82", "$71.40": always to the last unit, as invoices write money. */
export function formatMoney(minor: number, currency: Currency): string {
  return new Intl.NumberFormat(LOCALES[currency], {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(minor / 100);
}

/** "₹14,999" but "$179.40": whole amounts without their zeros, as prices are written. */
export const formatPrice = (minor: number, currency: Currency): string =>
  minor % 100 === 0 ? formatMoney(minor, currency).replace(/\.00$/, '') : formatMoney(minor, currency);

/** "11,798.82": an amount as a form offers it, without its currency. */
export const plainMoney = (minor: number, currency: Currency): string =>
  formatMoney(minor, currency).replace(/[^\d.,-]/g, '');

/** An amount as somebody types it, in minor units: "11,798.82", "₹500". Null when it is none. */
export function readMoney(typed: string): number | null {
  const [, whole, part = ''] = /^[₹$£]?(\d{1,9})(?:\.(\d{1,2}))?$/.exec(typed.replace(/[\s,]/g, '')) ?? [];
  return whole === undefined ? null : Number(whole) * 100 + Number(part.padEnd(2, '0'));
}
