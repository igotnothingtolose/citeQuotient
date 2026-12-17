/**
 * Character references in stored answers (`&amp;`, `&#8377;`, `&#x20B9;`), decoded to the character
 * they stand for. Decoding gives text, never markup: the renderer escapes it like any other text.
 * Named references outside this list stay as written, which is what CommonMark does with unknown
 * names too.
 */
const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  ensp: '\u2002',
  emsp: '\u2003',
  thinsp: '\u2009',
  zwnj: '\u200c',
  zwj: '\u200d',
  shy: '\u00ad',
  ndash: '\u2013',
  mdash: '\u2014',
  minus: '\u2212',
  hellip: '\u2026',
  lsquo: '\u2018',
  rsquo: '\u2019',
  sbquo: '\u201a',
  ldquo: '\u201c',
  rdquo: '\u201d',
  bdquo: '\u201e',
  laquo: '\u00ab',
  raquo: '\u00bb',
  lsaquo: '\u2039',
  rsaquo: '\u203a',
  bull: '\u2022',
  middot: '\u00b7',
  deg: '\u00b0',
  plusmn: '\u00b1',
  times: '\u00d7',
  divide: '\u00f7',
  frac12: '\u00bd',
  frac14: '\u00bc',
  frac34: '\u00be',
  sup2: '\u00b2',
  sup3: '\u00b3',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  euro: '\u20ac',
  pound: '\u00a3',
  yen: '\u00a5',
  cent: '\u00a2',
  sect: '\u00a7',
  para: '\u00b6',
  dagger: '\u2020',
  Dagger: '\u2021',
  permil: '\u2030',
  prime: '\u2032',
  Prime: '\u2033',
  larr: '\u2190',
  rarr: '\u2192',
  uarr: '\u2191',
  darr: '\u2193',
  harr: '\u2194',
  le: '\u2264',
  ge: '\u2265',
  ne: '\u2260',
  asymp: '\u2248',
  infin: '\u221e',
  check: '\u2713',
  star: '\u2606',
  starf: '\u2605',
  hearts: '\u2665',
  iexcl: '\u00a1',
  iquest: '\u00bf',
};

/** A character reference at the start of `text`: `&name;`, `&#123;` or `&#x1F;`. */
const REFERENCE = /^&(?:#[xX]([0-9a-fA-F]{1,6});|#([0-9]{1,7});|([A-Za-z][A-Za-z0-9]{1,31});)/;

export interface DecodedReference {
  /** The character it stands for. */
  readonly value: string;
  /** How many characters of the source it spans, `&` and `;` included. */
  readonly length: number;
}

/** Decodes the character reference at `text[index]`, or null when there is none to decode. */
export function decodeReference(text: string, index: number): DecodedReference | null {
  const match = REFERENCE.exec(text.slice(index, index + 40));
  if (!match) return null;
  const [whole, hex, decimal, name] = match;
  if (name !== undefined) {
    const value = NAMED[name];
    return value === undefined ? null : { value, length: whole.length };
  }
  const code = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(decimal ?? '', 10);
  return { value: codePoint(code), length: whole.length };
}

/** Decodes every reference in `text`, as link addresses and titles need. */
export function decodeReferences(text: string): string {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const amp = text.indexOf('&', index);
    if (amp === -1) break;
    const decoded = decodeReference(text, amp);
    out += text.slice(index, amp) + (decoded ? decoded.value : '&');
    index = amp + (decoded ? decoded.length : 1);
  }
  return out + text.slice(index);
}

/** The character for a numeric reference; U+FFFD for zero, surrogates and numbers past Unicode. */
function codePoint(code: number): string {
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd';
  return String.fromCodePoint(code);
}
