import { continuesWord, fold, foldCased, foldText, originalRange, type FoldedText, type Range } from './text';

/**
 * Stage 1 of extraction, the alias matcher (step 05 section 4.1, SP-18): free and fast. One pass
 * over the folded answer finds every alias of the client, its rivals and the other brands a
 * project knows, with a multi-pattern (Aho-Corasick) automaton.
 *
 * Rules:
 * - whole words only, script-aware (see `continuesWord`): "Plum" is not in "plumber";
 * - `matchCase` aliases must match their capitalisation in the original text ("Minimalist" the
 *   brand, not "minimalist" the word);
 * - an alias counts only inside its date range (rebrands, F2-20);
 * - an alias with context words counts only with one of them nearby; without one the match is
 *   doubtful and goes to the review list, never into metrics;
 * - overlapping matches resolve leftmost-longest: "Zoho CRM" is one mention, not two.
 */

/** A name a brand goes by, as `brand_aliases` stores it. */
export interface AliasSpec {
  readonly alias: string;
  readonly matchCase?: boolean;
  /** Words that must appear near the alias for it to count (names that are common words). */
  readonly contextWords?: readonly string[];
  /** First and last day the alias is valid, as `YYYY-MM-DD`; null for open-ended. */
  readonly validFrom?: string | null;
  readonly validTo?: string | null;
}

/** A brand a project tracks: its client (and sub-brands) or a rival, with every alias. */
export interface TrackedBrand {
  readonly id: string;
  readonly name: string;
  readonly role: 'client' | 'rival';
  /** The brand's name counts as an alias whether or not it is listed again. */
  readonly aliases: readonly AliasSpec[];
}

/** One place a brand is named, in offsets of the original answer. */
export interface MentionSpan extends Range {
  /** The alias that matched, as written in the alias list. */
  readonly alias: string;
}

/** A brand the answer names, with every place it is named. */
export interface AliasMention {
  readonly brandId: string;
  /** Offset of the first mention in the original answer (position is the rank of this, F3-11). */
  readonly firstOffset: number;
  readonly mentionCount: number;
  readonly spans: readonly MentionSpan[];
}

/** Why a match is doubtful: it waits for a person (or the LLM's confirmation) before it counts. */
/**
 * `no_context_word`: a common-word name with none of its context words nearby;
 * `shared_alias`: two tracked brands go by the same name, so the match could be either.
 */
export type ReviewReason = 'no_context_word' | 'shared_alias';

export interface ReviewItem extends MentionSpan {
  readonly brandId: string;
  readonly reason: ReviewReason;
}

export interface MatchResult {
  /** Brands named, in order of first mention. */
  readonly mentions: readonly AliasMention[];
  /** Doubtful matches, kept out of the mentions. */
  readonly review: readonly ReviewItem[];
}

export interface MatchOptions {
  /** The day the answer was captured (`YYYY-MM-DD`, UTC), for aliases with a date range. */
  readonly on?: string | null;
}

/** How far from a match, in folded characters, a context word may be. */
export const CONTEXT_WINDOW = 120;

interface Pattern {
  readonly brandId: string;
  readonly alias: string;
  readonly folded: string;
  readonly cased: string | null;
  readonly contextWords: readonly string[];
  readonly validFrom: string | null;
  readonly validTo: string | null;
}

interface Candidate {
  readonly pattern: Pattern;
  readonly start: number;
  readonly end: number;
}

interface Node {
  readonly next: Map<string, number>;
  fail: number;
  /** Patterns ending here, this node's own and those reached through failure links. */
  out: number[];
}

/** An alias matcher compiled for one project's brand list; reuse it for every answer. */
export class AliasMatcher {
  private readonly patterns: Pattern[] = [];
  private readonly nodes: Node[] = [{ next: new Map(), fail: 0, out: [] }];

  constructor(brands: readonly TrackedBrand[]) {
    for (const brand of brands) {
      for (const spec of brandAliases(brand)) {
        this.add(this.toPattern(brand.id, spec, fold(spec.alias).trim()));
      }
    }
    this.link();
  }

  private toPattern(brandId: string, spec: AliasSpec, folded: string): Pattern {
    return {
      brandId,
      alias: spec.alias.trim(),
      folded,
      cased: spec.matchCase ? foldCased(spec.alias).trim() : null,
      contextWords: (spec.contextWords ?? []).map((word) => fold(word).trim()).filter((word) => word !== ''),
      validFrom: spec.validFrom ?? null,
      validTo: spec.validTo ?? null,
    };
  }

  private add(pattern: Pattern): void {
    const id = this.patterns.length;
    this.patterns.push(pattern);
    let state = 0;
    for (const unit of pattern.folded) {
      const node = this.nodes[state];
      if (!node) throw new Error('matcher trie is broken');
      let next = node.next.get(unit);
      if (next === undefined) {
        next = this.nodes.length;
        this.nodes.push({ next: new Map(), fail: 0, out: [] });
        node.next.set(unit, next);
      }
      state = next;
    }
    this.nodes[state]?.out.push(id);
  }

  /** Breadth-first failure links, so the scan never backtracks. */
  private link(): void {
    const queue: number[] = [];
    for (const child of this.nodes[0]?.next.values() ?? []) queue.push(child);
    while (queue.length > 0) {
      const state = queue.shift() as number;
      const node = this.nodes[state] as Node;
      for (const [unit, child] of node.next) {
        queue.push(child);
        let fail = node.fail;
        while (fail !== 0 && !this.nodes[fail]?.next.has(unit)) fail = this.nodes[fail]?.fail ?? 0;
        const target = this.nodes[fail]?.next.get(unit);
        const childNode = this.nodes[child] as Node;
        childNode.fail = target !== undefined && target !== child ? target : 0;
        childNode.out = [...childNode.out, ...(this.nodes[childNode.fail]?.out ?? [])];
      }
    }
  }

  /** Finds every brand named in `answer` (markdown as the engine returned it). */
  match(answer: string, options: MatchOptions = {}): MatchResult {
    return this.matchFolded(foldText(answer), options);
  }

  /** The same, on an answer already folded (extraction folds once and reuses it). */
  matchFolded(text: FoldedText, options: MatchOptions = {}): MatchResult {
    const on = options.on ?? null;
    const candidates = this.scan(text.folded).filter(({ pattern, start, end }) => {
      if (!this.validOn(pattern, on)) return false;
      if (pattern.cased === null) return true;
      const span = originalRange(text, start, end);
      return foldCased(text.original.slice(span.start, span.end)) === pattern.cased;
    });
    const accepted: Candidate[] = [];
    const review: ReviewItem[] = [];
    const onSpan = new Map<string, Candidate[]>();
    for (const candidate of candidates) {
      const key = `${candidate.start}:${candidate.end}`;
      const same = onSpan.get(key);
      if (same) same.push(candidate);
      else onSpan.set(key, [candidate]);
    }

    for (const candidate of leftmostLongest(candidates)) {
      const { pattern, start, end } = candidate;
      const span = originalRange(text, start, end);
      // A name two tracked brands share could be either: each goes to review, for the LLM pass or
      // a person to settle.
      const sharing = onSpan.get(`${start}:${end}`) ?? [candidate];
      const brandIds = [...new Set(sharing.map((other) => other.pattern.brandId))];
      if (brandIds.length > 1) {
        for (const brandId of brandIds) {
          const alias =
            sharing.find((other) => other.pattern.brandId === brandId)?.pattern.alias ?? pattern.alias;
          review.push({ brandId, alias, ...span, reason: 'shared_alias' });
        }
        continue;
      }
      if (pattern.contextWords.length > 0 && !hasContextWord(text.folded, start, end, pattern.contextWords)) {
        review.push({ brandId: pattern.brandId, alias: pattern.alias, ...span, reason: 'no_context_word' });
        continue;
      }
      accepted.push(candidate);
    }

    const byBrand = new Map<string, MentionSpan[]>();
    for (const { pattern, start, end } of accepted) {
      const spans = byBrand.get(pattern.brandId) ?? [];
      spans.push({ alias: pattern.alias, ...originalRange(text, start, end) });
      byBrand.set(pattern.brandId, spans);
    }
    const mentions = [...byBrand.entries()]
      .map(([brandId, spans]) => ({
        brandId,
        firstOffset: spans[0]?.start ?? 0,
        mentionCount: spans.length,
        spans,
      }))
      .sort((a, b) => a.firstOffset - b.firstOffset);
    return { mentions, review };
  }

  /** Every whole-word occurrence of every alias in the folded text, overlapping ones included. */
  private scan(folded: string): Candidate[] {
    const found: Candidate[] = [];
    let state = 0;
    for (let i = 0; i < folded.length; i += 1) {
      const unit = folded[i] as string;
      while (state !== 0 && !this.nodes[state]?.next.has(unit)) state = this.nodes[state]?.fail ?? 0;
      state = this.nodes[state]?.next.get(unit) ?? 0;
      for (const id of this.nodes[state]?.out ?? []) {
        const pattern = this.patterns[id] as Pattern;
        const end = i + 1;
        const start = end - pattern.folded.length;
        if (continuesWord(pattern.folded[0], folded[start - 1])) continue;
        if (continuesWord(pattern.folded[pattern.folded.length - 1], folded[end])) continue;
        found.push({ pattern, start, end });
      }
    }
    return found;
  }

  private validOn(pattern: Pattern, on: string | null): boolean {
    return aliasValidOn(pattern, on);
  }
}

/**
 * A brand's aliases: its name counts as one, and a listed alias that folds to the same text
 * replaces it with its own rules (seeded names carry brands.csv's match_case). One per spelling.
 */
export function brandAliases(brand: TrackedBrand): AliasSpec[] {
  const byFolded = new Map<string, AliasSpec>();
  byFolded.set(fold(brand.name).trim(), { alias: brand.name });
  for (const spec of brand.aliases) byFolded.set(fold(spec.alias).trim(), spec);
  byFolded.delete('');
  return [...byFolded.values()];
}

/** Whether an alias counts on a day (`YYYY-MM-DD`); with no day, every alias counts. */
export function aliasValidOn(
  spec: { readonly validFrom?: string | null; readonly validTo?: string | null },
  on: string | null | undefined,
): boolean {
  if (on === null || on === undefined) return true;
  const from = spec.validFrom ?? null;
  const to = spec.validTo ?? null;
  return (from === null || on >= from) && (to === null || on <= to);
}

/** Overlapping matches resolve to the leftmost, then the longest; the rest are dropped. */
function leftmostLongest<T extends { start: number; end: number }>(matches: readonly T[]): T[] {
  const sorted = [...matches].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: T[] = [];
  let reached = -1;
  for (const match of sorted) {
    if (match.start < reached) continue;
    out.push(match);
    reached = match.end;
  }
  return out;
}

function hasContextWord(folded: string, start: number, end: number, words: readonly string[]): boolean {
  const from = Math.max(0, start - CONTEXT_WINDOW);
  const to = Math.min(folded.length, end + CONTEXT_WINDOW);
  const window = folded.slice(from, to);
  return words.some((word) => {
    let at = window.indexOf(word);
    while (at >= 0) {
      const wordEnd = at + word.length;
      if (!continuesWord(word[0], window[at - 1]) && !continuesWord(word[word.length - 1], window[wordEnd])) {
        return true;
      }
      at = window.indexOf(word, at + 1);
    }
    return false;
  });
}
