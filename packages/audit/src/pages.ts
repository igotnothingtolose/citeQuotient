import type { CitedPage, Engine, PageVerdict } from '@cq/core';
import { AliasMatcher, type TrackedBrand } from '@cq/extraction';

/**
 * The check of the most-cited pages (step 10 section 4.1, stage 8; F1-10): each page's own text is
 * searched for the prospect and for every brand the answers named, by step 05's alias matcher. A
 * page that names a rival and not the prospect goes into the report, with the passage that proves
 * it. "Does not name you" is only said when the whole page was read and nothing on it could be the
 * prospect: a doubtful match, a page cut short, or one that could not be read is left out (SP-35).
 *
 * Page text is data: it is searched, never followed (F1-17).
 */

/** A cited page as the page fetcher stored it. */
export interface PageText {
  readonly status: 'ok' | 'pdf' | 'video' | 'not_checked';
  readonly title: string | null;
  readonly text: string | null;
  /** Only the first part was read, so a name may be further down. */
  readonly truncated: boolean;
}

export interface PageBrand {
  readonly id: string;
  readonly name: string;
}

export interface PageCheck {
  readonly verdict: PageVerdict;
  /** Rivals, then other brands from the answers, in the order the page names them. */
  readonly named: readonly PageBrand[];
  /** The passage around the first rival named, word for word. */
  readonly snippet: string | null;
}

/** A snippet is a line of proof, not the article. */
export const SNIPPET_CHARS = 120;

export interface PageMatcher {
  /** The prospect, with every name it goes by. */
  readonly prospect: TrackedBrand;
  /** The audit's rivals. */
  readonly rivals: readonly TrackedBrand[];
  /** Other brands the answers named: listed beside a rival, never enough on their own. */
  readonly others: readonly TrackedBrand[];
}

/** Checks pages against one audit's brands; the matcher is compiled once. */
export function pageChecker(brands: PageMatcher): (page: PageText) => PageCheck {
  const matcher = new AliasMatcher([brands.prospect, ...brands.rivals, ...brands.others]);
  const names = new Map([...brands.rivals, ...brands.others].map((brand) => [brand.id, brand.name] as const));
  const rivals = new Set(brands.rivals.map((brand) => brand.id));
  const prospect = brands.prospect.id;
  return (page) => {
    if (page.status !== 'ok' || page.text === null || page.text.trim() === '')
      return { verdict: 'not_checked', named: [], snippet: null };
    const text = page.text;
    const { mentions, review } = matcher.match(text);
    const inTitle = matcher.match(page.title ?? '');
    const namesProspect = [...mentions, ...inTitle.mentions].some((mention) => mention.brandId === prospect);
    const doubtful = [...review, ...inTitle.review].some((item) => item.brandId === prospect);
    const first = mentions.find((mention) => rivals.has(mention.brandId));
    const named = mentions.flatMap((mention) => {
      const name = names.get(mention.brandId);
      return name === undefined ? [] : [{ id: mention.brandId, name }];
    });
    if (namesProspect) return { verdict: 'names_you', named, snippet: null };
    if (!first) return { verdict: 'no_rivals', named, snippet: null };
    if (doubtful || page.truncated) return { verdict: 'not_sure', named, snippet: null };
    const span = first.spans[0];
    return {
      verdict: 'rivals_not_you',
      named: [...named].sort((a, b) => Number(rivals.has(b.id)) - Number(rivals.has(a.id))),
      snippet: span ? snippetAround(text, span.start, span.end) : null,
    };
  };
}

/** A page can be one line of a million characters: this much of it is looked at on each side of a match. */
const AROUND_CHARS = 2_000;

/** The line some words stand on, as far as it is near them, and where that starts in the text. */
export function lineAround(
  text: string,
  start: number,
  end: number,
): { readonly line: string; readonly from: number } {
  const before = text.slice(Math.max(0, start - AROUND_CHARS), start);
  const after = text.slice(end, end + AROUND_CHARS);
  const from = start - before.length + before.lastIndexOf('\n') + 1;
  const nextBreak = after.indexOf('\n');
  return { line: text.slice(from, end + (nextBreak < 0 ? after.length : nextBreak)), from };
}

/**
 * The words around a match, word for word: its own line, or the part of the line nearest the match
 * when the line is long, cut at spaces with an ellipsis where something was left out.
 */
export function snippetAround(text: string, start: number, end: number, limit = SNIPPET_CHARS): string {
  const { line, from: lineStart } = lineAround(text, start, end);
  const clean = (value: string): string => value.replace(/\s+/g, ' ').trim();
  if (clean(line).length <= limit) return clean(line);

  const from = start - lineStart;
  const to = end - lineStart;
  // A sentence that fits reads better than a window cut from the middle of one.
  const sentence = sentenceAround(line, from, to);
  if (sentence !== null && clean(sentence).length <= limit) return clean(sentence);

  const room = Math.max(0, limit - (to - from));
  let left = Math.max(0, from - Math.floor(room / 4));
  let right = Math.min(line.length, left + limit);
  left = Math.max(0, Math.min(left, right - limit));
  if (left > 0) {
    const space = line.indexOf(' ', left);
    left = space >= 0 && space < from ? space + 1 : from;
  }
  if (right < line.length) {
    const space = line.lastIndexOf(' ', right);
    right = space > to ? space : to;
  }
  return `${left > 0 ? '…' : ''}${clean(line.slice(left, right))}${right < line.length ? '…' : ''}`;
}

function sentenceAround(line: string, from: number, to: number): string | null {
  const ends = [...line.matchAll(/[.!?।](?=\s|$)/g)].map((match) => match.index + 1);
  const start = [0, ...ends].filter((at) => at <= from).at(-1) ?? 0;
  const stop = ends.find((at) => at >= to) ?? line.length;
  return stop > start ? line.slice(start, stop) : null;
}

/** A cited page that lists rivals and not the prospect, as the report shows it. */
export interface RivalPage {
  readonly url: string;
  readonly title: string;
  readonly host: string;
  /** A forum thread or discussion, which reads "thread" beside its site. */
  readonly community: boolean;
  readonly snippet: string;
  readonly named: readonly string[];
  readonly answers: number;
  readonly prompts: readonly string[];
  readonly engines: readonly Engine[];
}

export interface CheckedPages {
  /** Most cited first. */
  readonly rivalPages: readonly RivalPage[];
  /** Pages asked for, and how each turned out: coverage, shown with the block (SP-35). */
  readonly asked: number;
  readonly counts: Readonly<Record<PageVerdict, number>>;
}

/** The checked pages put together: the ones that list rivals and not the prospect, and the tally. */
export function rivalPagesOf(
  checked: readonly { readonly page: CitedPage; readonly title: string | null; readonly check: PageCheck }[],
): CheckedPages {
  const counts: Record<PageVerdict, number> = {
    rivals_not_you: 0,
    names_you: 0,
    no_rivals: 0,
    not_sure: 0,
    not_checked: 0,
  };
  const rivalPages: RivalPage[] = [];
  for (const { page, title, check } of checked) {
    counts[check.verdict] += 1;
    if (check.verdict !== 'rivals_not_you' || check.snippet === null) continue;
    const host = (page.host ?? page.site).replace(/^www\./, '');
    rivalPages.push({
      url: page.url,
      title: clipTitle(title ?? page.title ?? host),
      host,
      community: page.class === 'community',
      snippet: check.snippet,
      named: check.named.map((brand) => brand.name),
      answers: page.answers,
      prompts: page.prompts,
      engines: page.engines,
    });
  }
  return { rivalPages, asked: checked.length, counts };
}

const TITLE_CHARS = 110;

function clipTitle(title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim();
  if (clean.length <= TITLE_CHARS) return clean;
  const cut = clean.lastIndexOf(' ', TITLE_CHARS);
  return `${clean.slice(0, cut > 40 ? cut : TITLE_CHARS)}…`;
}
