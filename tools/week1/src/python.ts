/**
 * Python 3.12 string, number and regular-expression behaviour that `run_test.py report` relies on,
 * so the TypeScript port writes the same CSVs byte for byte (decision S02-03). Python counts code
 * points, treats more characters as whitespace than JavaScript, and rounds exact ties to even.
 */
import { readFileSync } from 'node:fs';

/** Python's `str.isspace()` set, which `\s`, `strip()` and `split()` use. */
const WS =
  '\\t\\n\\x0b\\x0c\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';

/** Python's `\s` inside a `u`-flag regular expression. */
export const PY_SPACE = `[${WS}]`;
/** Python's `\w` for str patterns: letters, numbers and `_` (no combining marks). */
export const PY_WORD = '[\\p{L}\\p{N}_]';
/** Python's `\d`: any decimal digit. */
export const PY_DIGIT = '\\p{Nd}';

const LEADING_WS = new RegExp(`^${PY_SPACE}+`, 'u');
const TRAILING_WS = new RegExp(`${PY_SPACE}+$`, 'u');
const WS_RUN = new RegExp(`${PY_SPACE}+`, 'gu');

/** `s.strip()`. */
export function strip(s: string): string {
  return s.replace(LEADING_WS, '').replace(TRAILING_WS, '');
}

/** `s.strip(chars)` for a set of literal characters. */
export function stripChars(s: string, chars: string): string {
  const set = new Set(Array.from(chars));
  const points = Array.from(s);
  let start = 0;
  let end = points.length;
  while (start < end && set.has(points[start] ?? '')) start += 1;
  while (end > start && set.has(points[end - 1] ?? '')) end -= 1;
  return points.slice(start, end).join('');
}

/** `s.split()`: words separated by runs of whitespace. */
export function splitWords(s: string): string[] {
  const trimmed = strip(s);
  return trimmed === '' ? [] : trimmed.split(WS_RUN);
}

/** `re.sub(r"\s+", " ", s)`. */
export function collapseWhitespace(s: string): string {
  return s.replace(WS_RUN, ' ');
}

/** `s.splitlines()`: the line ends Python knows, `\r\n` as one, and no empty last line. */
export function splitLines(s: string): string[] {
  if (s === '') return [];
  // eslint-disable-next-line no-control-regex -- Python's line ends include these control characters
  const lines = s.split(new RegExp('\\r\\n|[\\n\\x0b\\x0c\\r\\x1c-\\x1e\\x85\\u2028\\u2029]', 'u'));
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** `len(s)`: code points, not UTF-16 units. */
export function pyLen(s: string): number {
  let count = 0;
  for (const _ of s) count += 1;
  return count;
}

/** `s[:n]` for a non-negative n, by code points. */
export function head(s: string, n: number): string {
  if (s.length <= n) return s;
  return Array.from(s).slice(0, n).join('');
}

const LOWER = /^\p{Lowercase}$/u;
const LOWER_OR_TITLE = /[\p{Lowercase}\p{Lt}]/u;
const UPPER = /\p{Uppercase}/u;

/** `c.islower()` for one character. */
export function isLowerChar(c: string): boolean {
  return LOWER.test(c);
}

/** `s.isupper()`: no lowercase or titlecase letter, and at least one uppercase letter. */
export function isUpper(s: string): boolean {
  return !LOWER_OR_TITLE.test(s) && UPPER.test(s);
}

/** Compares strings by code point, as Python does (JavaScript compares UTF-16 units). */
export function compareCodePoints(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const diff = (x[i]?.codePointAt(0) ?? 0) - (y[i]?.codePointAt(0) ?? 0);
    if (diff !== 0) return diff;
  }
  return x.length - y.length;
}

/**
 * `sum(values)` as Python 3.12 adds floats: Neumaier's compensated summation, the compensation
 * added once at the end.
 */
export function pySum(values: Iterable<number>): number {
  let total = 0;
  let compensation = 0;
  for (const x of values) {
    const t = total + x;
    compensation += Math.abs(total) >= Math.abs(x) ? total - t + x : x - t + total;
    total = t;
  }
  return compensation !== 0 && Number.isFinite(compensation) ? total + compensation : total;
}

/**
 * `f"{x:.{digits}f}"`: rounds the exact binary value of x, ties to even. `toFixed` rounds ties
 * away from zero, so 0.125 would give 0.13 where Python gives 0.12.
 */
export function pyFixed(x: number, digits: number): string {
  if (!Number.isFinite(x)) return Number.isNaN(x) ? 'nan' : x > 0 ? 'inf' : '-inf';
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const bits = view.getBigUint64(0);
  const negative = bits >> 63n === 1n;
  const biased = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & 0xfffffffffffffn;
  // x = mantissa * 2^exponent exactly.
  const mantissa = biased === 0 ? fraction : fraction | (1n << 52n);
  const exponent = (biased === 0 ? 1 : biased) - 1075;
  const scale = 10n ** BigInt(digits);
  let scaled: bigint;
  if (exponent >= 0) {
    scaled = mantissa * scale * (1n << BigInt(exponent));
  } else {
    const numerator = mantissa * scale;
    const denominator = 1n << BigInt(-exponent);
    scaled = numerator / denominator;
    const twiceRemainder = 2n * (numerator % denominator);
    if (twiceRemainder > denominator || (twiceRemainder === denominator && scaled % 2n === 1n)) scaled += 1n;
  }
  const text = scaled.toString().padStart(digits + 1, '0');
  const whole = digits === 0 ? text : `${text.slice(0, -digits)}.${text.slice(-digits)}`;
  return negative ? `-${whole}` : whole;
}

interface HtmlTables {
  readonly html5: Record<string, string>;
  readonly invalidCharrefs: Record<string, string>;
  readonly invalidCodepoints: number[];
}

let tables:
  { html5: Map<string, string>; charrefs: Map<number, string>; codepoints: Set<number> } | undefined;

/**
 * `html.entities.html5`, `html._invalid_charrefs` and `html._invalid_codepoints` from Python 3.12,
 * written by: python3 -c "import html, html.entities, json; print(json.dumps({'html5':
 * html.entities.html5, 'invalidCharrefs': {str(k): v for k, v in sorted(html._invalid_charrefs.items())},
 * 'invalidCodepoints': sorted(html._invalid_codepoints)}, ensure_ascii=True, sort_keys=True, indent=2))"
 */
function htmlTables() {
  if (!tables) {
    const raw = JSON.parse(
      readFileSync(new URL('./python-html.json', import.meta.url), 'utf8'),
    ) as HtmlTables;
    tables = {
      html5: new Map(Object.entries(raw.html5)),
      charrefs: new Map(Object.entries(raw.invalidCharrefs).map(([code, text]) => [Number(code), text])),
      codepoints: new Set(raw.invalidCodepoints),
    };
  }
  return tables;
}

const CHARREF = /&(#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[^\t\n\f <&#;]{1,32};?)/gu;

/** `html.unescape(s)`, character for character, including HTML 5's entities without a semicolon. */
export function htmlUnescape(s: string): string {
  if (!s.includes('&')) return s;
  const { html5, charrefs, codepoints } = htmlTables();
  return s.replace(CHARREF, (_match, ref: string) => {
    if (ref.startsWith('#')) {
      const hex = ref[1] === 'x' || ref[1] === 'X';
      const digits = stripChars(ref.slice(hex ? 2 : 1), ';');
      const num = Number.parseInt(digits, hex ? 16 : 10);
      const replacement = charrefs.get(num);
      if (replacement !== undefined) return replacement;
      if ((num >= 0xd800 && num <= 0xdfff) || num > 0x10ffff) return '\ufffd';
      if (codepoints.has(num)) return '';
      return String.fromCodePoint(num);
    }
    const named = html5.get(ref);
    if (named !== undefined) return named;
    // The longest leading name of at least 2 characters, as the standard defines it.
    const points = Array.from(ref);
    for (let length = points.length - 1; length > 1; length--) {
      const prefix = html5.get(points.slice(0, length).join(''));
      if (prefix !== undefined) return prefix + points.slice(length).join('');
    }
    return `&${ref}`;
  });
}
