import type { StoredBrand } from '@cq/core';
import { verbatimForm } from '@cq/extraction/prompt';
import { foldText, maskedRanges } from '@cq/extraction/text';

/**
 * What the evidence card marks in an answer (F3-01): the client's mentions, rivals', unknown
 * brands', and the phrases step 05 kept for each brand. Every mark is a range of UTF-16 offsets
 * into the stored markdown, the offsets step 05 stored, so it lands on the words the engine wrote
 * in English, Hindi and Hinglish alike; the renderer splits the text at these offsets.
 */
export type HighlightKind = 'client' | 'rival' | 'unknown' | 'phrase';

export interface Highlight {
  readonly start: number;
  readonly end: number;
  readonly kind: HighlightKind;
  /** The brand the mark belongs to, shown when the reader points at it. */
  readonly brand: string;
  /** For unknown brands: the address of the queue where they are reviewed (F4). */
  readonly href?: string;
}

export interface HighlightOptions {
  /** Where an unknown brand is reviewed; without it, unknown brands are underlined but not linked. */
  readonly reviewHref?: (brand: StoredBrand) => string | undefined;
}

/** The marks for one answer: each brand's mentions, then the phrases it is described with. */
export function answerHighlights(
  markdown: string,
  brands: readonly StoredBrand[],
  options: HighlightOptions = {},
): Highlight[] {
  const out: Highlight[] = [];
  for (const brand of brands) {
    const href = brand.role === 'unknown' ? options.reviewHref?.(brand) : undefined;
    for (const span of brand.spans) {
      if (span.start < 0 || span.end > markdown.length || span.end <= span.start) continue;
      out.push({
        start: span.start,
        end: span.end,
        kind: brand.role,
        brand: brand.name,
        ...(href ? { href } : {}),
      });
    }
  }
  const phrases = brands.filter((brand) => brand.phrases.length > 0);
  if (phrases.length > 0) {
    const projection = verbatimProjection(markdown);
    for (const brand of phrases) {
      for (const phrase of brand.phrases) {
        const range = locatePhrase(projection, phrase, brand.spans);
        if (range) out.push({ ...range, kind: 'phrase', brand: brand.name });
      }
    }
  }
  return out.sort((a, b) => a.start - b.start || b.end - a.end);
}

/**
 * The answer as step 05 checked phrases against it, `verbatimForm(readingText(markdown))`, with the
 * offsets in the stored markdown that each of its characters comes from.
 */
export interface VerbatimProjection {
  readonly text: string;
  readonly starts: readonly number[];
  readonly ends: readonly number[];
}

/** What verbatimForm turns into a space: markdown emphasis, code, heading, quote and table marks. */
const MARKUP = /[*_`#>|~]/;
const SPACE = /\s/;

export function verbatimProjection(markdown: string): VerbatimProjection {
  const masked = maskedRanges(markdown);
  const folded = foldText(markdown, masked);
  let text = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let maskIndex = 0;
  for (let unit = 0; unit < folded.folded.length; unit += 1) {
    const start = folded.starts[unit] ?? 0;
    const end = folded.ends[unit] ?? start;
    while (maskIndex < masked.length && (masked[maskIndex]?.end ?? 0) <= start) maskIndex += 1;
    const mask = masked[maskIndex];
    // readingText leaves link targets, images, chips and bare addresses out altogether.
    if (mask && mask.start <= start && start < mask.end) continue;
    const ch = folded.folded.charAt(unit);
    if (SPACE.test(ch) || MARKUP.test(ch)) {
      if (text.length > 0 && !text.endsWith(' ')) {
        text += ' ';
        starts.push(start);
        ends.push(end);
      }
      continue;
    }
    text += ch;
    starts.push(start);
    ends.push(end);
  }
  if (text.endsWith(' ')) {
    text = text.slice(0, -1);
    starts.pop();
    ends.pop();
  }
  return { text, starts, ends };
}

/**
 * Where a kept phrase is in the stored markdown: its occurrence nearest the brand's own mentions,
 * since the phrase describes that brand. Null when it is not there, which step 05's verbatim rule
 * (SP-20) should make impossible for a stored phrase.
 */
export function locatePhrase(
  projection: VerbatimProjection,
  phrase: string,
  near: readonly { readonly start: number }[] = [],
): { start: number; end: number } | null {
  const wanted = verbatimForm(phrase);
  if (wanted.length < 2) return null;
  let best: { start: number; end: number; distance: number } | null = null;
  for (let at = projection.text.indexOf(wanted); at !== -1; at = projection.text.indexOf(wanted, at + 1)) {
    const start = projection.starts[at] ?? 0;
    const end = projection.ends[at + wanted.length - 1] ?? start;
    const distance = near.length === 0 ? 0 : Math.min(...near.map((span) => Math.abs(span.start - start)));
    if (!best || distance < best.distance) best = { start, end, distance };
    if (distance === 0) break;
  }
  return best ? { start: best.start, end: best.end } : null;
}
