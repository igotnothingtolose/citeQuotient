/**
 * The normalised copy of an answer the alias matcher scans (step 05 section 4.1, SP-18), with a
 * map from every character of the copy back to the original text, so highlights land on the
 * characters the person reads (F3-01).
 *
 * Folding, one original character at a time:
 * - Unicode compatibility decomposition (NFKD), so full-width letters and ligatures read as
 *   plain ones; the copy stays decomposed, and aliases are folded the same way;
 * - Latin accents removed ("Lakmé" reads "lakme"), Devanagari vowel signs and marks kept;
 * - lower case (the case-preserving fold `foldCased` serves aliases with `match_case`);
 * - typographic apostrophes, quotes, dashes and spaces folded to plain ones ("Re’equil" reads
 *   "re'equil"), trademark signs to spaces, and zero-width characters dropped.
 *
 * Markdown that is not read as words is masked with spaces of the same length: link targets and
 * image addresses, bare http(s) addresses, and citation chips (a link whose text is a number or a
 * site name, such as ChatGPT's `[zoho.com](…)`). A brand that appears only there names a source,
 * not the brand, and is not a mention (F3-13).
 */

const DEVANAGARI = /\p{Script=Devanagari}/u;
const LATIN = /\p{Script=Latin}/u;
const MARK = /\p{M}/u;
const MARKS = /\p{M}/gu;

/** One-for-one replacements applied before decomposition. */
const FOLD: Readonly<Record<string, string>> = {
  '\u2018': "'",
  '\u2019': "'",
  '\u201a': "'",
  '\u201b': "'",
  '\u02bc': "'",
  '\u2032': "'",
  '\u00b4': "'",
  '\u0060': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u201e': '"',
  '\u2033': '"',
  '\u2010': '-',
  '\u2011': '-',
  '\u2012': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2015': '-',
  '\u2212': '-',
  '\u2122': ' ',
  '\u00ae': ' ',
  '\u00a9': ' ',
};

/** Characters that carry no letter: zero-width spaces and joiners, the byte-order mark, soft hyphens. */
// An alternation, not a class: a joiner inside a character class reads as a joined sequence.
const DROPPED = /^(?:\u200b|\u200c|\u200d|\u2060|\ufeff|\u00ad)$/u;
/** Any space separator (no-break and narrow spaces included) becomes a plain space. */
const SPACE = /\p{Zs}/u;

export interface FoldedText {
  /** The text as the engine returned it. */
  readonly original: string;
  /** The folded copy the matcher scans. */
  readonly folded: string;
  /** For each UTF-16 unit of `folded`, where its source character starts in `original`. */
  readonly starts: Int32Array;
  /** For each UTF-16 unit of `folded`, where its source character ends in `original`. */
  readonly ends: Int32Array;
}

interface FoldOptions {
  /** Keep upper case: the check for aliases with `match_case`. */
  readonly keepCase?: boolean;
}

/**
 * Folds one character. `latinBase` says whether the last letter was Latin, so a separate
 * combining accent after it is dropped while a Devanagari sign is kept.
 */
function foldChar(ch: string, latinBase: boolean, options: FoldOptions): string {
  if (DROPPED.test(ch)) return '';
  if (SPACE.test(ch)) return ' ';
  const replaced = FOLD[ch];
  if (replaced !== undefined) return replaced;
  if (MARK.test(ch) && !DEVANAGARI.test(ch)) return latinBase ? '' : ch.normalize('NFKD');
  let out = ch.normalize('NFKD');
  if (LATIN.test(out)) out = out.replace(MARKS, '');
  if (!options.keepCase) {
    out = out.toLowerCase();
    // Lower-casing can add a combining mark ("İ" becomes "i" and a dot above): fold it again.
    if (LATIN.test(out)) out = out.normalize('NFKD').replace(MARKS, '');
  }
  return out;
}

/** Folds a short string, such as an alias, a context word or a phrase, the way answers are folded. */
export function fold(text: string, options: FoldOptions = {}): string {
  let out = '';
  let latinBase = false;
  for (const ch of text) {
    out += foldChar(ch, latinBase, options);
    if (/\p{L}/u.test(ch)) latinBase = LATIN.test(ch);
  }
  return out;
}

/** The case-preserving fold, for aliases whose capitalisation matters (brands.csv `match_case`). */
export function foldCased(text: string): string {
  return fold(text, { keepCase: true });
}

/** Folds an answer, masking `masked` ranges of the original with spaces, and keeps the offset map. */
export function foldText(original: string, masked: readonly Range[] = maskedRanges(original)): FoldedText {
  const units: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let latinBase = false;
  let maskIndex = 0;
  let index = 0;
  const sortedMasks = [...masked].sort((a, b) => a.start - b.start);
  for (const ch of original) {
    const end = index + ch.length;
    while (maskIndex < sortedMasks.length && (sortedMasks[maskIndex]?.end ?? 0) <= index) maskIndex += 1;
    const mask = sortedMasks[maskIndex];
    const isMasked = mask !== undefined && mask.start <= index && index < mask.end;
    const piece = isMasked ? ' ' : foldChar(ch, latinBase, {});
    if (!isMasked && /\p{L}/u.test(ch)) latinBase = LATIN.test(ch);
    // A dropped accent belongs to the letter before it: a highlight of that letter covers it.
    if (piece === '' && MARK.test(ch) && ends.length > 0) ends[ends.length - 1] = end;
    for (let k = 0; k < piece.length; k += 1) {
      units.push(piece[k] ?? '');
      starts.push(index);
      ends.push(end);
    }
    index = end;
  }
  return {
    original,
    folded: units.join(''),
    starts: Int32Array.from(starts),
    ends: Int32Array.from(ends),
  };
}

/** A half-open range of UTF-16 offsets: [start, end). */
export interface Range {
  readonly start: number;
  readonly end: number;
}

/** Maps a range of the folded copy back to the original text. */
export function originalRange(text: FoldedText, start: number, end: number): Range {
  const from = text.starts[start];
  const to = text.ends[end - 1];
  if (from === undefined || to === undefined || end <= start) {
    throw new RangeError(`no original range for folded [${start}, ${end})`);
  }
  return { start: from, end: to };
}

/** `[text](target)` and `![alt](target)`, with one level of brackets inside the text. */
const MARKDOWN_LINK =
  /(!?)\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"\n]*")?\)/g;
/** A bare web address in the text. */
const BARE_URL = /\bhttps?:\/\/[^\s<>()[\]]+/gi;
/** Link text that names a source rather than saying something: "1", "[2]", "+3", "zoho.com", "www.saptone.in". */
const CHIP_TEXT = /^\s*(?:\[?\+?\d{1,3}\]?|(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+)\s*$/i;

/**
 * The parts of a markdown answer that are not read as words (see the file comment): link and
 * image targets, images, bare addresses and citation chips.
 */
export function maskedRanges(markdown: string): Range[] {
  const ranges: Range[] = [];
  for (const match of markdown.matchAll(MARKDOWN_LINK)) {
    const start = match.index;
    const whole = match[0];
    const image = match[1] === '!';
    const label = match[2] ?? '';
    if (image || CHIP_TEXT.test(label)) {
      ranges.push({ start, end: start + whole.length });
    } else {
      // Keep the link text, mask the target: "](" through ")".
      const targetStart = start + 1 + label.length + 1;
      ranges.push({ start: targetStart, end: start + whole.length });
    }
  }
  for (const match of markdown.matchAll(BARE_URL)) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return mergeRanges(ranges);
}

function mergeRanges(ranges: readonly Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Range[] = [];
  for (const range of sorted) {
    const last = out[out.length - 1];
    if (last && range.start <= last.end) {
      out[out.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
    } else {
      out.push(range);
    }
  }
  return out;
}

/** The script of an alias's edge character, for the word-boundary rule. */
export type EdgeScript = 'latin' | 'devanagari' | 'other' | 'none';

const WORD = /[\p{L}\p{N}\p{M}]/u;

/** Which script a word character belongs to; `none` for spaces and punctuation. */
export function edgeScript(ch: string | undefined): EdgeScript {
  if (ch === undefined || !WORD.test(ch)) return 'none';
  if (DEVANAGARI.test(ch)) return 'devanagari';
  if (LATIN.test(ch) || /\p{N}/u.test(ch)) return 'latin';
  return 'other';
}

/**
 * Whether `neighbour` joins a word whose edge character is `edge`, so a match there would sit
 * inside a longer word. Script-aware: a Latin alias may touch Devanagari text and the other way
 * round ("CRMका"), but not a letter or digit of its own script ("Plum" in "plumber").
 */
export function continuesWord(edge: string | undefined, neighbour: string | undefined): boolean {
  const own = edgeScript(edge);
  const next = edgeScript(neighbour);
  if (own === 'none' || next === 'none') return false;
  if (own === 'devanagari') return next === 'devanagari';
  if (own === 'latin') return next !== 'devanagari';
  return next === own || next === 'latin';
}
