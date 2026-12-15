import { aliasValidOn, brandAliases, type TrackedBrand } from './matcher';
import { fold, foldCased } from './text';

/**
 * Google Business Profiles, and the shopping cards DataForSEO lists with them, name a business or
 * a product rather than a site, so they are matched to the project's brands by name (step 05
 * section 4.3, F3-06, F3-13): an exact match first, then a token-similarity fuzzy match; a doubtful
 * match goes to review and counts for no one until a person decides.
 *
 * Titles look like "PraharX Technologies: Digital Marketing & Website Designing Company in Noida",
 * "ROI Hunt - Performance Marketing Company", "DigiDir Digital Marketing Agency in Noida" or
 * "Minimalist 10% Vitamin C Face Serum": the business name, then a description.
 */

export type ProfileMatch =
  | {
      readonly status: 'matched';
      readonly brandId: string;
      /** `exact`: the name is the alias; `fuzzy`: it starts with the alias or is a near spelling. */
      readonly how: 'exact' | 'fuzzy';
      readonly alias: string;
    }
  | { readonly status: 'review'; readonly brandIds: readonly string[] }
  | { readonly status: 'none' };

/** Token similarity at or above this is a match; between it and `DOUBTFUL` goes to review. */
export const PROFILE_MATCH = 0.8;
export const PROFILE_DOUBTFUL = 0.5;
/** Two tokens are the same word when their edit-distance similarity reaches this. */
const SAME_WORD = 0.75;
/** At most this many candidate brands go to review with a doubtful profile. */
const MAX_CANDIDATES = 3;

/** How well a title matches an alias: none, doubtful (review), fuzzy or exact. */
type Strength = 0 | 1 | 2 | 3;
const NONE = 0;
const DOUBTFUL = 1;
const FUZZY = 2;
const EXACT = 3;

interface Words {
  /** Every word of the title. */
  readonly all: readonly string[];
  /** The words of the business name: the title up to its first separator. */
  readonly head: readonly string[];
}

/** Matches business profiles to one project's brands; build once per project. */
export class ProfileMatcher {
  private readonly aliases: {
    readonly brandId: string;
    readonly alias: string;
    readonly words: readonly string[];
    readonly cased: boolean;
    readonly doubtfulOnly: boolean;
    readonly validFrom: string | null;
    readonly validTo: string | null;
  }[];

  constructor(brands: readonly TrackedBrand[]) {
    this.aliases = brands.flatMap((brand) =>
      brandAliases(brand).map((spec) => ({
        brandId: brand.id,
        alias: spec.alias.trim(),
        words: words(spec.matchCase ? foldCased(spec.alias) : fold(spec.alias)),
        cased: spec.matchCase === true,
        // A common-word name needs its context words, which a profile title cannot show.
        doubtfulOnly: (spec.contextWords ?? []).length > 0,
        validFrom: spec.validFrom ?? null,
        validTo: spec.validTo ?? null,
      })),
    );
  }

  match(title: string | null, on?: string | null): ProfileMatch {
    if (title === null || title.trim() === '') return { status: 'none' };
    const plain = titleWords(fold(title));
    const cased = titleWords(foldCased(title));

    const best = new Map<string, { strength: Strength; alias: string; size: number }>();
    for (const alias of this.aliases) {
      if (alias.words.length === 0 || !aliasValidOn(alias, on)) continue;
      let strength = compare(alias.cased ? cased : plain, alias.words);
      if (alias.doubtfulOnly && strength > DOUBTFUL) strength = DOUBTFUL;
      const size = alias.words.join('').length;
      const current = best.get(alias.brandId);
      if (
        strength > NONE &&
        (current === undefined ||
          strength > current.strength ||
          (strength === current.strength && size > current.size))
      ) {
        best.set(alias.brandId, { strength, alias: alias.alias, size });
      }
    }
    if (best.size === 0) return { status: 'none' };

    const ranked = [...best.entries()].sort(([, a], [, b]) => b.strength - a.strength || b.size - a.size);
    const [first, second] = ranked;
    if (!first) return { status: 'none' };
    const [brandId, top] = first;
    if (top.strength === DOUBTFUL) {
      return { status: 'review', brandIds: ranked.slice(0, MAX_CANDIDATES).map(([id]) => id) };
    }
    // Two brands as strong and as long ("Plum" the rival, "Plum" a sub-brand): a person decides.
    if (second && second[1].strength === top.strength && second[1].size === top.size) {
      return {
        status: 'review',
        brandIds: ranked
          .filter(([, value]) => value.strength === top.strength && value.size === top.size)
          .slice(0, MAX_CANDIDATES)
          .map(([id]) => id),
      };
    }
    return { status: 'matched', brandId, how: top.strength === EXACT ? 'exact' : 'fuzzy', alias: top.alias };
  }
}

function words(folded: string): string[] {
  return folded.split(/[^\p{L}\p{N}\p{M}]+/u).filter((word) => word !== '');
}

/** The business name ends at the first ` - `, ` | `, `:`, `,` or `(` (dashes are folded to `-`). */
function titleWords(folded: string): Words {
  const head = folded.split(/\s+[-|]\s+|[:|,(]/)[0] ?? folded;
  return { all: words(folded), head: words(head) };
}

function compare(title: Words, alias: readonly string[]): Strength {
  const head = title.head.length > 0 ? title.head : title.all;
  if (sameWords(head, alias) || head.join('') === alias.join('')) return EXACT;
  if (startsWith(title.all, alias)) return FUZZY;
  const similarity = tokenSimilarity(head, alias);
  if (similarity >= PROFILE_MATCH) return FUZZY;
  if (similarity >= PROFILE_DOUBTFUL || containsRun(title.all, alias)) return DOUBTFUL;
  return NONE;
}

function sameWords(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((word, index) => word === b[index]);
}

/** The title starts with the alias, word for word or run together ("EZRankings" for "EZ Rankings"). */
function startsWith(title: readonly string[], alias: readonly string[]): boolean {
  if (alias.every((word, index) => title[index] === word)) return true;
  const joined = alias.join('');
  let length = 0;
  for (const word of title) {
    length += word.length;
    if (length === joined.length) return title.join('').startsWith(joined);
    if (length > joined.length) return false;
  }
  return false;
}

function containsRun(title: readonly string[], alias: readonly string[]): boolean {
  for (let start = 1; start + alias.length <= title.length; start += 1) {
    if (alias.every((word, index) => title[start + index] === word)) return true;
  }
  return false;
}

/**
 * Soft Jaccard similarity of two word lists: words pair up when they are spelled alike
 * ("technology" and "technologies"), each word used once.
 */
export function tokenSimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const used = new Set<number>();
  let paired = 0;
  for (const word of a) {
    let found = -1;
    let bestScore = SAME_WORD;
    b.forEach((other, index) => {
      if (used.has(index)) return;
      const score = wordSimilarity(word, other);
      if (score >= bestScore) {
        bestScore = score;
        found = index;
      }
    });
    if (found >= 0) {
      used.add(found);
      paired += 1;
    }
  }
  return paired / (a.length + b.length - paired);
}

function wordSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const longest = Math.max(a.length, b.length);
  return longest === 0 ? 1 : 1 - editDistance(a, b) / longest;
}

function editDistance(a: string, b: string): number {
  const before = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = before[0] ?? 0;
    before[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = before[j] ?? 0;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      before[j] = Math.min(above + 1, (before[j - 1] ?? 0) + 1, diagonal + cost);
      diagonal = above;
    }
  }
  return before[b.length] ?? 0;
}
