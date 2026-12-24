/*
 * The numbers of a text (F6-08): every one the summary writes must stand in the report, whatever way it
 * is written: 14% and 14.0%, ₹1,499 and Rs 1499, "3 of 3" and "three of three". Each is read with its
 * kind, so a count can never pass for a percentage, or a day for a count.
 */

const WORDS: Readonly<Record<string, number>> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  hundred: 100,
  thousand: 1000,
};

/**
 * Words that carry a number nobody could look up: "doubled", "a third of", "twice", "ranks second". No
 * report states its numbers so, and the check cannot work out whether they are right: they never pass.
 */
const DERIVED = new RegExp(
  [
    String.raw`\b(?:doubl|tripl|quadrupl|halv)(?:e|ed|es|ing)\b`,
    String.raw`\b(?:twice|thrice|half|\w+-?fold|quarters?|dozens?|hundreds|thousands|lakhs?|crores?|millions?)\b`,
    String.raw`\b(?:first|second|thirds?|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b`,
    String.raw`\b(?:two|three|four|five|\d+)\s*(?:x|times)\b`,
  ].join('|'),
  'gi',
);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = `(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const NUMBER = String.raw`\d[\d,]*(?:\.\d+)?`;
const CURRENCY = String.raw`(?:₹|rs\.?|inr|\$|usd|us\$|£|gbp|€|eur)`;
const CURRENCY_OF: Readonly<Record<string, string>> = {
  '₹': 'inr',
  rs: 'inr',
  'rs.': 'inr',
  inr: 'inr',
  $: 'usd',
  us$: 'usd',
  usd: 'usd',
  '£': 'gbp',
  gbp: 'gbp',
  '€': 'eur',
  eur: 'eur',
};

/** "1,176" and "14.0" as one way of writing them: "1176", "14". */
const plain = (value: string): string => String(Number(value.replaceAll(',', '')));

/** Digits of other scripts as 0 to 9, and the dashes and spaces of typography as plain ones. */
const flat = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/[\u0966-\u096F]/g, (digit) => String((digit.codePointAt(0) ?? 0x0966) - 0x0966))
    .replace(/[\u2010-\u2015\u2212]/g, '-');

/**
 * Every number of a text as `kind:value`, each once: `percent:14`, `points:3`, `inr:499`, `pair:3/3`,
 * `day:19-11`, `count:5`, `derived:doubled`. What is taken as one kind is not read again as another.
 */
export function numbersIn(text: string): string[] {
  const found = new Set<string>();
  let rest = ` ${flat(text)} `;
  const take = (pattern: RegExp, read: (match: string[]) => string | string[]): void => {
    rest = rest.replace(pattern, (...args: unknown[]) => {
      const groups = args.slice(0, -2).map((part) => (typeof part === 'string' ? part : ''));
      for (const token of [read(groups)].flat()) found.add(token);
      return ' ¦ ';
    });
  };
  const month = (name: string): number => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

  take(DERIVED, ([word]) => `derived:${(word ?? '').toLowerCase()}`);
  take(
    new RegExp(String.raw`(${CURRENCY})\s*(${NUMBER})`, 'gi'),
    ([, sign, value]) => `${CURRENCY_OF[(sign ?? '').toLowerCase()] ?? 'money'}:${plain(value ?? '')}`,
  );
  take(
    new RegExp(String.raw`(${NUMBER})\s*(?:%|per\s?cent\b)`, 'gi'),
    ([, value]) => `percent:${plain(value ?? '')}`,
  );
  take(
    new RegExp(String.raw`(${NUMBER})[\s-]*(?:percentage[\s-]+)?(?:points?|pts?)\b`, 'gi'),
    ([, value]) => `points:${plain(value ?? '')}`,
  );
  take(new RegExp(String.raw`(${NUMBER})\s*places?\b`, 'gi'), ([, value]) => `places:${plain(value ?? '')}`);
  // Days before counts: "18 November 2026", "November 18", "19 Nov".
  take(
    new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}\b\.?(?:,?\s+(\d{4}))?`, 'gi'),
    ([, day, name, year]) => [`day:${Number(day)}-${month(name ?? '')}`, ...(year ? [`year:${year}`] : [])],
  );
  take(
    new RegExp(String.raw`\b${MONTH}\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?!\s*%)(?:,?\s+(\d{4}))?`, 'gi'),
    ([, name, day, year]) => [`day:${Number(day)}-${month(name ?? '')}`, ...(year ? [`year:${year}`] : [])],
  );
  take(new RegExp(String.raw`\b${MONTH}\.?,?\s+(\d{4})\b`, 'gi'), ([, , year]) => `year:${year}`);
  take(/\b\d+(?:st|nd|rd|th)\b/gi, ([ordinal]) => `derived:${(ordinal ?? '').toLowerCase()}`);
  const word = Object.keys(WORDS).join('|');
  const either = `(${NUMBER}|${word})`;
  const amount = (value: string): string => String(WORDS[value.toLowerCase()] ?? plain(value));
  take(
    new RegExp(String.raw`\b${either}\s+(?:out\s+)?of\s+(?:the\s+|its\s+|all\s+)?${either}\b`, 'gi'),
    ([, part, whole]) => `pair:${amount(part ?? '')}/${amount(whole ?? '')}`,
  );
  take(
    new RegExp(String.raw`\b(?:${word})(?:[\s-]+(?:${word}))+\b`, 'gi'),
    ([compound]) => `count:${compoundOf(compound ?? '')}`,
  );
  take(new RegExp(String.raw`\b(${word})\b`, 'gi'), ([, value]) => `count:${amount(value ?? '')}`);
  take(new RegExp(String.raw`(${NUMBER})`, 'g'), ([, value]) => `count:${plain(value ?? '')}`);
  return [...found];
}

/** "twenty-five" as 25, "two hundred" as 200. */
function compoundOf(words: string): number {
  let total = 0;
  let current = 0;
  for (const each of words.toLowerCase().split(/[\s-]+/)) {
    const value = WORDS[each] ?? 0;
    if (value === 100) current = Math.max(1, current) * 100;
    else if (value === 1000) {
      total += Math.max(1, current) * 1000;
      current = 0;
    } else current += value;
  }
  return total + current;
}
