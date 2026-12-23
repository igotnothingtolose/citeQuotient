import { lineAround, snippetAround } from '@cq/audit';
import { cutText, type PageVerdict } from '@cq/core';
import { AliasMatcher, brandAliases, fold, foldText, originalRange, type TrackedBrand } from '@cq/extraction';
import { behindPaywall } from './markup';
import { paymentNote } from './payment';
import type { NamedBrand } from './stored';

/**
 * The check of a cited page (step 12 section 4.2; F5-05, F5-14): the page's words are searched for
 * the client, for each rival and for the other brands the answers name, by the alias matcher the
 * answers themselves are read with. "Does not name you" is only said when the page was read whole and
 * nothing on it could be the client. What the search cannot settle, a name that is also a word, one
 * spelled a little differently, a comparison table, a name in a menu, a link or a logo, goes to a
 * small model as a question about the passages concerned (`page-question.ts`), and without a model to
 * the agency as "check by hand" (SP-35).
 *
 * Page text is data: it is searched and quoted, never followed.
 */

/** A cited page as the page fetcher keeps it. */
export interface SourcePage {
  readonly url: string;
  /** Where its redirects ended. */
  readonly finalUrl: string | null;
  readonly status: 'ok' | 'pdf' | 'video' | 'not_checked';
  /** Why it could not be read, as the fetcher says it. */
  readonly reason: string | null;
  /** The page's own title, or the one the answers give it. */
  readonly title: string | null;
  /** The main text; for a video page, its description. */
  readonly text: string | null;
  /** What reader mode leaves out, one piece to a line (`IMAGE_LINE`, `LINK_LINE`); null when unknown. */
  readonly otherText: string | null;
  readonly jsonLd: readonly unknown[];
  /** Only the first part was read. */
  readonly truncated: boolean;
  /** A forum or discussion, where the comments are the page. */
  readonly community: boolean;
}

/** How `otherText` marks what an image says of itself, and a site the page links to. */
export const IMAGE_LINE = 'image: ';
export const LINK_LINE = 'link: ';
const isMark = (line: string): boolean => line.startsWith(IMAGE_LINE) || line.startsWith(LINK_LINE);

export interface SourceBrands {
  /** The client, its sub-brands included. */
  readonly client: readonly TrackedBrand[];
  /** Its own domains: a page that links to one of them may well name it. */
  readonly domains: readonly string[];
  readonly rivals: readonly TrackedBrand[];
  /** Other names the answers use: listed beside a rival, never enough on their own. */
  readonly others: readonly string[];
}

/** Why the search alone cannot say whether a page names the client, or a rival. */
export const PAGE_DOUBTS = [
  /** A word on the page may be the client's name, or just a word. */
  'ambiguous_name',
  /** Something is spelled almost like the client's name. */
  'similar_name',
  /** The client is only in a menu, a comment, a link or an image. */
  'outside_text',
  /** Rivals stand in a comparison table, whose cells may name others by a logo. */
  'comparison_table',
  /** No rival is named for certain, and a word may be one. */
  'ambiguous_rival',
  /** The page is long and only its first part was read. */
  'cut_short',
] as const;
export type PageDoubt = (typeof PAGE_DOUBTS)[number];

export interface SourcePageCheck {
  readonly verdict: PageVerdict;
  /** Null for a page that could not be read: nobody decided anything. */
  readonly decidedBy: 'search' | 'model' | null;
  /** Why it was not checked, or why nobody is sure. */
  readonly reason: string | null;
  readonly kind: 'page' | 'video' | 'pdf';
  /** The rivals it names, in the page's order, then the other brands; not one it offers alternatives to. */
  readonly named: readonly NamedBrand[];
  /** The words that prove it, exactly as the page has them. */
  readonly snippet: string | null;
  /** The words by which the page seems to sell a place on it (F5-14). */
  readonly paymentNote: string | null;
}

export type PassageWhere = 'title' | 'main text' | 'table' | 'image' | 'link' | 'outside the main text';

export interface Passage {
  readonly where: PassageWhere;
  readonly text: string;
}

export interface AskedCompany {
  readonly brand: NamedBrand;
  readonly names: readonly string[];
  readonly client: boolean;
}

/** What a small model is asked about a doubtful page. */
export interface PageQuestion {
  readonly title: string | null;
  readonly site: string;
  readonly companies: readonly AskedCompany[];
  readonly passages: readonly Passage[];
  readonly doubts: readonly PageDoubt[];
}

export interface PageReading {
  /** What the search says, and what stands when no model answers. */
  readonly check: SourcePageCheck;
  readonly question: PageQuestion | null;
  /** The rivals the search is sure of, with the words that prove the first of them. */
  readonly rivals: readonly NamedBrand[];
  readonly others: readonly NamedBrand[];
  readonly proof: string | null;
}

/** A line of proof beside a claim: long enough to be read on its own, not the article. */
export const PROOF_CHARS = 200;
const PASSAGE_CHARS = 300;
const MAX_PASSAGES = 24;
/** Places read closer for each name in doubt: a page may repeat an everyday word for ever. */
const MAX_PLACES = 100;
/** Lines of images and links read beside a table. */
const MAX_MARKS = 12;
/** Untracked brands listed beside the rivals a page names. */
const MAX_OTHERS = 8;

interface Span {
  readonly start: number;
  readonly end: number;
}

interface Part {
  readonly where: 'title' | 'main text';
  readonly text: string;
}

const tidy = (value: string | null): string => (value ?? '').replace(/\s+/g, ' ').trim();

/** The checker for one project; the matcher is compiled once and reads every page. */
export function sourcePageChecker(brands: SourceBrands): (page: SourcePage) => PageReading {
  const others = otherBrands(brands);
  const matcher = new AliasMatcher([...brands.client, ...brands.rivals, ...others]);
  const clients = new Set(brands.client.map((brand) => brand.id));
  const nameOf = (list: readonly TrackedBrand[]) =>
    new Map(list.map((brand) => [brand.id, brand.name] as const));
  const [rivalNames, otherNames] = [nameOf(brands.rivals), nameOf(others)];
  const findSimilar = similarNames(brands);
  const findDomain = domainFinder(brands.domains);
  const client: AskedCompany = {
    brand: { id: brands.client[0]?.id ?? null, name: brands.client[0]?.name ?? '' },
    names: namesOf(brands.client),
    client: true,
  };

  return (page) => {
    const kind = page.status === 'pdf' || page.status === 'video' ? page.status : 'page';
    const title = tidy(page.title);
    const nothing = (reason: string): PageReading => ({
      check: {
        verdict: 'not_checked',
        decidedBy: null,
        reason,
        kind,
        named: [],
        snippet: null,
        paymentNote: null,
      },
      question: null,
      rivals: [],
      others: [],
      proof: null,
    });
    if (page.status === 'not_checked') return nothing(page.reason ?? 'not_checked');

    const text = (page.text ?? '').trim();
    if (kind === 'page' && text === '') return nothing('empty');
    if (kind === 'page' && isLoginPage(page, title, text)) return nothing('login');
    const outside = (page.otherText ?? '').split('\n').filter((line) => line.trim() !== '');
    const said = outside.filter((line) => !isMark(line));
    // A thread's replies are the page, wherever its site puts them.
    const main = page.community ? [text, ...said].join('\n') : text;
    const parts: Part[] = [
      ...(title === '' ? [] : [{ where: 'title' as const, text: title }]),
      ...(main === '' ? [] : [{ where: 'main text' as const, text: main }]),
    ];

    // Who the title and the main text name for certain, and what may be a name.
    let clientAt: { part: Part; span: Span } | null = null;
    const rivalsAt = new Map<string, { part: Part; span: Span }>();
    const titled = new Map<string, readonly Span[]>();
    const others: NamedBrand[] = [];
    const rivalSpans: (readonly Span[])[] = [];
    const maybeClient: Passage[] = [];
    const maybeRival = new Map<string, Passage[]>();
    const maybe = (brandId: string): Passage[] | null => {
      if (clients.has(brandId)) return maybeClient;
      if (!rivalNames.has(brandId)) return null;
      const known = maybeRival.get(brandId) ?? [];
      maybeRival.set(brandId, known);
      return known;
    };
    for (const part of parts) {
      const { mentions, review } = matcher.match(part.text);
      for (const { brandId, spans } of mentions) {
        const span = spans[0]!;
        if (clients.has(brandId)) clientAt ??= { part, span };
        else if (rivalNames.has(brandId)) {
          // The text proves more than the title does.
          if (rivalsAt.get(brandId)?.part.where !== 'main text') rivalsAt.set(brandId, { part, span });
          if (part.where === 'main text') rivalSpans.push(spans);
          else titled.set(brandId, spans);
        } else if (
          others.length < MAX_OTHERS &&
          !others.some((other) => other.name === otherNames.get(brandId))
        )
          others.push({ id: null, name: otherNames.get(brandId) ?? '' });
      }
      const domain = findDomain(part.text);
      if (domain) clientAt ??= { part, span: domain };
      for (const item of review) {
        const places = maybe(item.brandId);
        if (places && places.length < MAX_PLACES) places.push(passageAt(part, item));
      }
    }
    // In the page's own order, those the text names before those only the title does.
    const everyRival = [...rivalsAt].sort(
      ([, a], [, b]) =>
        Number(a.part.where === 'title') - Number(b.part.where === 'title') || a.span.start - b.span.start,
    );
    // "PipeLoop alternatives" stands beside whom it offers, which is not PipeLoop.
    const replaced = replacedIn(title, titled);
    const offered = everyRival.filter(([id]) => !replaced.has(id));
    const inOrder = offered.length > 0 ? offered : everyRival;
    const rivals = inOrder.map(([id]) => ({ id, name: rivalNames.get(id) ?? '' }));
    const first = inOrder[0]?.[1];
    const proof = first
      ? snippetAround(first.part.text, first.span.start, first.span.end, PROOF_CHARS)
      : null;
    const base = {
      kind,
      named: [...rivals, ...others],
      paymentNote:
        kind === 'page' && !page.community ? paymentNote(`${title}\n${text}`, said.join('\n')) : null,
    } as const;
    const decided = (check: Pick<SourcePageCheck, 'verdict' | 'reason' | 'snippet'>): PageReading => ({
      check: { ...base, ...check, decidedBy: check.verdict === 'not_checked' ? null : 'search' },
      question: null,
      rivals,
      others,
      proof,
    });

    if (clientAt)
      return decided({
        verdict: 'names_you',
        reason: null,
        snippet: snippetAround(clientAt.part.text, clientAt.span.start, clientAt.span.end, PROOF_CHARS),
      });
    // Only a title and a description were read: they can name somebody, but not leave anybody out.
    if (kind !== 'page')
      return rivals.length > 0 && maybeClient.length === 0
        ? decided({ verdict: 'rivals_not_you', reason: 'title_only', snippet: proof })
        : decided({ verdict: 'not_checked', reason: 'title_only', snippet: null });
    // What a reader has to pay for was not read, so nobody can say who it leaves out.
    if (behindPaywall(page.jsonLd) || asksForPayment(text))
      return decided({ verdict: 'not_checked', reason: 'paywall', snippet: null });

    const doubts: PageDoubt[] = [];
    const passages: Passage[] = [];
    const doubt = (why: PageDoubt, found: readonly Passage[]): void => {
      if (found.length === 0) return;
      doubts.push(why);
      passages.push(...found);
    };
    doubt('ambiguous_name', maybeClient);
    doubt(
      'similar_name',
      parts.flatMap((part) =>
        findSimilar(part.text)
          .slice(0, MAX_PLACES)
          .map((span) => passageAt(part, span)),
      ),
    );
    doubt(
      'outside_text',
      outside
        .filter((line) => !page.community || isMark(line))
        .filter((line) => {
          const { mentions, review } = matcher.match(wordsOf(line));
          return (
            [...mentions, ...review].some((found) => clients.has(found.brandId)) ||
            findDomain(line) !== null ||
            findSimilar(wordsOf(line)).length > 0
          );
        })
        .map(lineOutside),
    );
    const rows = tableRows(main, rivalSpans.flat());
    if (rows.length > 0) doubt('comparison_table', [...rows, ...marksIn(outside)]);
    if (rivals.length === 0) doubt('ambiguous_rival', [...maybeRival.values()].flat());
    if (page.truncated) doubts.push('cut_short');

    // A table alone leaves the search's word standing; every other doubt takes it away.
    const unsure = doubts.find((why) => why !== 'comparison_table');
    const check: SourcePageCheck = {
      ...base,
      decidedBy: 'search',
      ...(unsure !== undefined
        ? { verdict: 'not_sure' as const, reason: unsure, snippet: passages[0]?.text ?? proof }
        : rivals.length > 0
          ? { verdict: 'rivals_not_you' as const, reason: null, snippet: proof }
          : { verdict: 'no_rivals' as const, reason: null, snippet: null }),
    };
    return {
      check,
      question:
        passages.length === 0
          ? null
          : {
              title: title === '' ? null : title,
              site: siteOf(page.finalUrl ?? page.url),
              companies: [
                client,
                ...[...maybeRival.keys()]
                  .filter(() => rivals.length === 0)
                  .map((id) => ({
                    brand: { id, name: rivalNames.get(id) ?? '' },
                    names: namesOf(brands.rivals.filter((brand) => brand.id === id)),
                    client: false,
                  })),
              ],
              passages: distinct(passages).slice(0, MAX_PASSAGES),
              doubts,
            },
      rivals,
      others,
      proof,
    };
  };
}

const INSTEAD = String.raw`(?:alternatives?|competitors?|विकल्प|vikalp)`;
const INSTEAD_OF = new RegExp(String.raw`(?:^|[^\p{L}\p{M}])${INSTEAD}\s+(?:to|of|for)\s+(?:the\s+)?$`, 'iu');
const ITS_ALTERNATIVES = new RegExp(
  String.raw`^(?:['’]s)?(?:[\s-]+[\p{L}\p{M}\p{N}]+){0,2}[\s-]+${INSTEAD}(?![\p{L}\p{M}])`,
  'iu',
);

/** The rivals a title offers alternatives to: "Alternatives to PipeLoop", "PipeLoop CRM alternatives". */
function replacedIn(title: string, rivals: ReadonlyMap<string, readonly Span[]>): ReadonlySet<string> {
  const those = (is: (span: Span) => boolean): Set<string> =>
    new Set([...rivals].flatMap(([id, spans]) => (spans.some(is) ? [id] : [])));
  const named = those(({ start }) => INSTEAD_OF.test(title.slice(0, start)));
  return named.size > 0 ? named : those(({ end }) => ITS_ALTERNATIVES.test(title.slice(end)));
}

const siteOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

const passageAt = (part: Part, { start, end }: Span): Passage => ({
  where:
    part.where === 'main text' && lineAround(part.text, start, end).line.includes(CELL)
      ? 'table'
      : part.where,
  text: snippetAround(part.text, start, end, PASSAGE_CHARS),
});

function distinct(passages: readonly Passage[]): Passage[] {
  const seen = new Set<string>();
  return passages.filter(({ text }) => !seen.has(text) && seen.add(text));
}

const namesOf = (brands: readonly TrackedBrand[]): string[] => [
  ...new Set(brands.flatMap((brand) => [brand.name, ...brandAliases(brand).map((alias) => alias.alias)])),
];

/**
 * The other brands as the matcher takes them. They must keep their capitals: a page can say "close"
 * without meaning the product. A name that holds one of the client's or a rival's is left to them.
 */
function otherBrands(brands: SourceBrands): TrackedBrand[] {
  const tracked = new AliasMatcher([...brands.client, ...brands.rivals]);
  const seen = new Set<string>();
  return brands.others.flatMap((raw) => {
    const name = tidy(raw);
    const key = fold(name).trim();
    const { mentions, review } = tracked.match(name);
    if (key === '' || seen.has(key) || mentions.length > 0 || review.length > 0) return [];
    seen.add(key);
    return [{ id: `name:${key}`, name, role: 'rival' as const, aliases: [{ alias: name, matchCase: true }] }];
  });
}

// Comparison tables -------------------------------------------------------------------------------

/** The page fetcher writes a table's row on one line, its cells apart by this. */
const CELL = ' | ';

const MAX_ROWS = 8;

/** The table rows that name a rival, each after the heading row of its table. */
function tableRows(text: string, rivals: readonly Span[]): Passage[] {
  if (rivals.length === 0 || !text.includes(CELL)) return [];
  const lines = text.split('\n');
  const starts = rivals.map(({ start }) => start).sort((a, b) => a - b);
  const rows = new Set<number>();
  let [at, named] = [0, 0];
  let head: number | null = null;
  for (const [row, line] of lines.entries()) {
    const end = at + line.length;
    const before = named;
    while (named < starts.length && starts[named]! <= end) named += 1;
    head = line.includes(CELL) ? (head ?? row) : null;
    if (head !== null && named > before) rows.add(head).add(row);
    if (rows.size >= MAX_ROWS) break;
    at = end + 1;
  }
  return [...rows].slice(0, MAX_ROWS).map((row) => ({ where: 'table', text: clip(lines[row] ?? '') }));
}

const clip = (line: string): string =>
  line.length <= PASSAGE_CHARS ? line : `${cutText(line, PASSAGE_CHARS - 1)}…`;

/** What the page's images and links say, for a table whose heads may be logos. */
const marksIn = (outside: readonly string[]): Passage[] =>
  outside.filter(isMark).slice(0, MAX_MARKS).map(lineOutside);

function lineOutside(line: string): Passage {
  if (line.startsWith(IMAGE_LINE)) return { where: 'image', text: clip(line.slice(IMAGE_LINE.length)) };
  if (line.startsWith(LINK_LINE)) return { where: 'link', text: clip(line.slice(LINK_LINE.length)) };
  return { where: 'outside the main text', text: clip(line) };
}

/** An image's file name reads as words: "corvana-logo_2x.png" names Corvana. */
const wordsOf = (line: string): string =>
  line.startsWith(IMAGE_LINE) ? line.slice(IMAGE_LINE.length).replace(/[-_]+/g, ' ') : line;

// The client's address and near spellings ---------------------------------------------------------

/** Finds one of the client's own addresses written out on a page. */
function domainFinder(domains: readonly string[]): (text: string) => Span | null {
  const known = domains.map((domain) => domain.toLowerCase().replace(/^www\./, '')).filter(Boolean);
  if (known.length === 0) return () => null;
  const escaped = known.map((domain) => domain.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`));
  const pattern = new RegExp(
    String.raw`(?<![\p{L}\p{N}-])(?:${escaped.join('|')})(?![\p{L}\p{N}-]|\.[\p{L}\p{N}])`,
    'iu',
  );
  return (text) => {
    const match = pattern.exec(text);
    return match ? { start: match.index, end: match.index + match[0].length } : null;
  };
}

/** Shorter names have too many neighbours: "Zoho" is one letter from "Soho". */
const MIN_SIMILAR_CHARS = 6;
/** What may follow a name written as one word with it: "CorvanaCRM", "Corvanas". */
const MAX_SUFFIX = 5;
const WORD = /[\p{L}\p{M}\p{N}]+/gu;

/**
 * Finds what is spelled almost like the client's name: one letter off, split in two ("Cor-vana") or
 * run together with the next word ("CorvanaCRM"). Names that are also everyday words are left out,
 * since their neighbours are words too, and so is anything another tracked brand goes by.
 */
function similarNames(brands: SourceBrands): (text: string) => Span[] {
  const compact = (name: string): string => (fold(name).match(WORD) ?? []).join('');
  const names = [
    ...new Set(
      brands.client
        .flatMap(brandAliases)
        .filter((alias) => !alias.matchCase && (alias.contextWords ?? []).length === 0)
        .map((alias) => compact(alias.alias))
        .filter((name) => [...name].length >= MIN_SIMILAR_CHARS),
    ),
  ];
  if (names.length === 0) return () => [];
  const taken = new Set(brands.rivals.flatMap(brandAliases).map((alias) => compact(alias.alias)));
  const isSimilar = (word: string): boolean =>
    !taken.has(word) &&
    names.some(
      (name) =>
        word === name ||
        (word.startsWith(name) && word.length - name.length <= MAX_SUFFIX) ||
        (word[0] === name[0] && oneEditApart(word, name)),
    );
  return (text) => {
    const folded = foldText(text);
    const words = [...folded.folded.matchAll(WORD)].map((match) => ({
      text: match[0],
      start: match.index,
      end: match.index + match[0].length,
    }));
    const found: Span[] = [];
    const add = (start: number, end: number): void => {
      const span = originalRange(folded, start, end);
      // A name starts with a capital, in scripts that have them; "corvina" in a recipe is a fish.
      if (/^\p{Ll}/u.test(folded.original.slice(span.start, span.end))) return;
      found.push(span);
    };
    words.forEach((word, index) => {
      if (isSimilar(word.text)) {
        add(word.start, word.end);
        return;
      }
      const next = words[index + 1];
      if (next && next.start - word.end <= 1 && names.includes(word.text + next.text))
        add(word.start, next.end);
    });
    return found;
  };
}

/** One letter added, dropped, changed or swapped with its neighbour. */
function oneEditApart(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1 || short === long) return false;
  let at = 0;
  while (at < short.length && short[at] === long[at]) at += 1;
  if (short.length < long.length) return short.slice(at) === long.slice(at + 1);
  return (
    short.slice(at + 1) === long.slice(at + 1) ||
    (short[at] === long[at + 1] && short[at + 1] === long[at] && short.slice(at + 2) === long.slice(at + 2))
  );
}

// Pages that were not really read -----------------------------------------------------------------

const LOGIN_PATH = /\/(?:account\/|accounts\/|user\/|users\/)?(?:log-?in|sign-?in|sso|auth)(?:[/.?]|$)/i;
const LOGIN_TITLE = /^(?:log|sign) ?in\b|\b(?:log|sign) ?in (?:to|required)\b/i;
const SHORT_PAGE_CHARS = 1500;

/** The address led to a login page, which nobody here fills in. */
function isLoginPage(page: SourcePage, title: string, text: string): boolean {
  if (page.finalUrl !== null && LOGIN_PATH.test(page.finalUrl) && !LOGIN_PATH.test(page.url)) return true;
  return LOGIN_TITLE.test(title) && text.length < SHORT_PAGE_CHARS;
}

const PAY_TO_READ =
  /\b(?:subscribe|sign in|log in|register|create (?:a )?(?:free )?account) to (?:continue|keep) reading\b|\bfor (?:paid |premium )?subscribers only\b|\bthis (?:article|content|story|report|post) is (?:only |exclusively )?(?:for|available to|reserved for) (?:our )?(?:paid |paying |premium )?(?:subscribers|members)\b|\bsubscribers? only (?:content|article|story)\b/i;
/** The notice stands where the free part ends. */
const LAST_PART_CHARS = 1200;

const asksForPayment = (text: string): boolean =>
  PAY_TO_READ.test(text.length <= 2 * LAST_PART_CHARS ? text : text.slice(-LAST_PART_CHARS));
