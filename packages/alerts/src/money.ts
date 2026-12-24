/**
 * Prices as engines and facts sheets write them (F7-04): "₹499 a month", "Rs. 1,499/- per month",
 * "499 rupees", "₹४९९ प्रति माह". A wrong price is told as one sentence about the plan it is the price
 * of, so the amount, what it is paid for, and the words around it are read apart here.
 */

const SIGNS: readonly (readonly [RegExp, string])[] = [
  [/^(?:₹|rs\.?|inr|rupees?|रु\.?|रुपये|रुपए)$/iu, '₹'],
  [/^(?:us\$|\$|usd|us dollars?|dollars?)$/iu, '$'],
  [/^(?:£|gbp|pounds?)$/iu, '£'],
  [/^(?:€|eur|euros?)$/iu, '€'],
];
const signOf = (written: string): string => SIGNS.find(([sign]) => sign.test(written.trim()))?.[1] ?? written;

const SIGN = String.raw`₹|rs\.?|inr|रु\.?|us\$|\$|usd|£|gbp|€|eur`;
const WORD = String.raw`rupees?|inr|रुपये|रुपए|usd|us dollars?|dollars?|gbp|pounds?|eur|euros?`;
const DIGITS = String.raw`[\d०-९][\d०-९,]*(?:\.[\d०-९]+)?`;
const MONEY = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(${SIGN})\s*(${DIGITS})(?:\s*\/-)?|(?<![\p{L}\p{N}.,])(${DIGITS})\s*(${WORD})(?![\p{L}\p{M}])`,
  'giu',
);

const PERIODS: readonly (readonly [RegExp, string])[] = [
  [/^(?:hour|hr|hourly)$/iu, 'an hour'],
  [/^(?:day|daily|दिन)$/iu, 'a day'],
  [/^(?:week|wk|weekly|सप्ताह|हफ्ते)$/iu, 'a week'],
  [/^(?:month|mo|monthly|माह|महीने|महीना)$/iu, 'a month'],
  [/^(?:quarter|quarterly)$/iu, 'a quarter'],
  [/^(?:year|yr|annum|yearly|annually|वर्ष|साल|सालाना)$/iu, 'a year'],
];
const UNIT = String.raw`hour|hr|day|week|wk|month|mo|quarter|year|yr|annum|दिन|सप्ताह|हफ्ते|माह|महीने|महीना|वर्ष|साल`;
const PER = new RegExp(
  String.raw`^\s*(?:(?:\/|per\s|an?\s|each\s|every\s|प्रति\s|हर\s)\s*(${UNIT})|(hourly|daily|weekly|monthly|quarterly|yearly|annually|सालाना))(?![\p{L}\p{M}])\.?`,
  'iu',
);

export interface Amount {
  /** The currency's sign and the number as written: "₹1,499". */
  readonly money: string;
  /** What it pays for, when that is a plain period: "a month". */
  readonly per: string | null;
  /** The words before it, and after it (the period left out), as written. */
  readonly before: string;
  readonly after: string;
}

/** The numbers of a text's amounts, 0–9 and without separators: "₹1,499" is 1499. */
const figureOf = (digits: string): string =>
  digits
    .replace(/[०-९]/g, (digit) => String((digit.codePointAt(0) ?? 0) - 0x0966))
    .replaceAll(',', '')
    .replace(/\.0+$/, '');

/** Every amount of money in a text, as its number alone. */
export const moneyFigures = (text: string): string[] =>
  [...text.matchAll(MONEY)].map((match) => figureOf(match[2] ?? match[3] ?? ''));

/** The one amount a text states; null when it states none, or several. */
export function amountIn(text: string): Amount | null {
  const [match, ...others] = [...text.matchAll(MONEY)];
  if (!match || others.length > 0) return null;
  const rest = text.slice(match.index + match[0].length);
  const per = PER.exec(rest);
  const unit = per?.[1] ?? per?.[2];
  return {
    money: `${signOf(match[1] ?? match[4] ?? '')}${(match[2] ?? match[3] ?? '').replace(/,+$/, '')}`,
    per: unit === undefined ? null : (PERIODS.find(([known]) => known.test(unit))?.[1] ?? null),
    before: text.slice(0, match.index).trim(),
    after: rest
      .slice(per?.[0].length ?? 0)
      .replace(/^\s*[,;]\s*/, ' ')
      .replace(/[\s.,;:]+$/, ''),
  };
}

/** "₹499 a month", "$199 plus state fees". */
export const amountWords = ({ money, per, after }: Omit<Amount, 'before'>): string =>
  `${money}${per === null ? '' : ` ${per}`}${after}`;
