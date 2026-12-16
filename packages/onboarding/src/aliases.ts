import { fold } from '@cq/extraction/text';

/**
 * Alias suggestions (step 07 section 4.2; F8-04): the names a brand goes by, from its name, its
 * site's title and its domain (and, once step 10's audits run, the names found in the answers).
 * The worker's LLM adds Devanagari transliterations and says which names are everyday words, which
 * then count only near a context word. Nothing is saved until the person confirms the list.
 *
 * Spellings are generated the way people write a name differently ("Dot & Key", "Dot and Key",
 * "Dot&Key"; "PromotionAdda", "Promotion Adda"; "Dr. Sheth's", "Dr Sheths"), then kept once per
 * spelling the alias matcher tells apart: it already reads "Re’equil" as "Re'equil" and "Lakmé" as
 * "Lakme" (step 05), so those are one suggestion.
 */

export const ALIAS_SOURCES = ['brand_name', 'site_title', 'domain', 'answers', 'transliteration'] as const;
export type AliasSource = (typeof ALIAS_SOURCES)[number];
export type AliasScript = 'latin' | 'devanagari';

export interface AliasSuggestion {
  readonly alias: string;
  readonly script: AliasScript;
  readonly source: AliasSource;
  /** Counted only with this capitalisation: acronyms, and everyday words. */
  readonly matchCase: boolean;
  /** An everyday word ("Plum"): counted only near one of its context words. */
  readonly generic: boolean;
  readonly contextWords: readonly string[];
}

export interface AliasInput {
  /** The brand's name, as the person typed it. */
  readonly name: string;
  /** Its site (registered domain), from the domain check. */
  readonly site?: string | null;
  /** Its home page's title, from the domain check. */
  readonly title?: string | null;
  /** The project's category: its words are dropped from names, and become context words. */
  readonly category?: string | null;
  /** Names found in an audit's answers (step 10). */
  readonly answerNames?: readonly string[];
}

/** `brand_aliases.alias` holds at most 120 characters. */
export const MAX_ALIAS_LENGTH = 120;
/** Spellings kept per name, so an odd name cannot flood the list. */
const MAX_SPELLINGS = 8;

/** Words that end company names without naming the brand ("Wildnet Technologies" is "Wildnet"). */
const COMPANY_WORDS = new Set([
  'agency',
  'company',
  'consultants',
  'consulting',
  'corp',
  'corporation',
  'digital',
  'global',
  'group',
  'inc',
  'india',
  'infotech',
  'international',
  'labs',
  'limited',
  'llp',
  'ltd',
  'media',
  'official',
  'online',
  'private',
  'pvt',
  'services',
  'software',
  'solutions',
  'systems',
  'technologies',
  'technology',
]);

/** Words a page title adds around the name. */
const TITLE_WORDS = new Set([
  'home',
  'homepage',
  'official',
  'site',
  'store',
  'shop',
  'website',
  'welcome',
  'india',
  'uk',
  'us',
  'usa',
]);

const HONORIFICS = new Set(['dr', 'mr', 'mrs', 'ms', 'st']);
const STOP_WORDS = new Set(['and', 'for', 'the', 'of', 'in', 'with', 'a', 'an', 'to']);

const tidy = (value: string): string => value.replace(/\s+/g, ' ').trim();
/** A word reduced to letters and digits, folded: for comparing words, not for showing them. */
const bare = (word: string): string => fold(word).replace(/[^\p{L}\p{N}]/gu, '');
const words = (value: string): string[] => tidy(value).split(' ').filter(Boolean);

/** The category's words that can stand next to a brand's name: "CRM software" gives crm, software. */
export function categoryWords(category: string | null | undefined): string[] {
  const out: string[] = [];
  for (const word of words(category ?? '')) {
    const plain = bare(word);
    if (plain.length >= 3 && !STOP_WORDS.has(plain) && !out.includes(plain)) out.push(plain);
  }
  return out.slice(0, 5);
}

/** Without a leading "The" and the company and category words at its end. */
export function shortName(name: string, category?: string | null): string {
  const drop = new Set([...COMPANY_WORDS, ...categoryWords(category)]);
  const list = words(name);
  if (list.length > 1 && bare(list[0]!) === 'the') list.shift();
  while (list.length > 1 && drop.has(bare(list.at(-1)!))) list.pop();
  const short = list.join(' ');
  return bare(short).length >= 3 ? short : tidy(name);
}

/** "monday.com" is written as a domain; "Sell.Do", with its capitals, is a name. */
const looksLikeDomain = (value: string): boolean =>
  /^[\p{Ll}\p{N}-]+(\.[\p{Ll}\p{N}-]+)+$/u.test(value.trim());

/** "PromotionAdda" is "Promotion Adda", when every part has three letters or more ("CeraVe" stays). */
function splitCamel(name: string): string {
  return words(name)
    .map((word) => {
      const parts = word.split(/(?<=\p{Ll})(?=\p{Lu})/u);
      return parts.length > 1 && parts.every((part) => bare(part).length >= 3) ? parts.join(' ') : word;
    })
    .join(' ');
}

/**
 * "Bliss Marcom" is also written "BlissMarcom", and "Lead Sure Media" "LeadSure Media": a name of
 * two plain words, before any company or category words, joined.
 */
function joinedName(name: string, category?: string | null): string | null {
  const list = words(name);
  const drop = new Set([...COMPANY_WORDS, ...categoryWords(category)]);
  let end = list.length;
  while (end > 1 && drop.has(bare(list[end - 1]!))) end -= 1;
  if (end !== 2) return null;
  const [first, second] = list as [string, string];
  if (HONORIFICS.has(bare(first)) || bare(first) === 'the') return null;
  if (![first, second].every((word) => /^[\p{Lu}\p{N}][\p{L}\p{N}]+$/u.test(word))) return null;
  return [first + second, ...list.slice(2)].join(' ');
}

/** "CRM" in "CRM software": names are also written with it ("HubSpot CRM"). */
function categoryAcronym(category: string | null | undefined): string | null {
  const first = words(category ?? '')[0] ?? '';
  return /^\p{Lu}{2,5}$/u.test(first) ? first : null;
}

/** The ways people write one name, the name first. */
export function spellings(name: string, category?: string | null): string[] {
  const base = tidy(name);
  if (base === '') return [];
  let all = [base];
  const each = (change: (value: string) => string | null) => {
    const next = [...all];
    for (const value of all) {
      const changed = change(value);
      if (changed !== null) next.push(tidy(changed));
    }
    all = next;
  };
  each((value) => (/&/.test(value) ? value.replace(/\s*&\s*/g, ' and ') : null));
  each((value) => (/\s&\s/.test(value) ? value.replace(/\s*&\s*/g, '&') : null));
  each((value) => (/['’`´]/.test(value) ? value.replace(/['’`´]/g, '') : null));
  each((value) => (/\.\s*\S/.test(value) && !looksLikeDomain(value) ? value.replace(/\.\s*/g, ' ') : null));
  each((value) => (/\S-\S/.test(value) ? value.replace(/(\S)-(?=\S)/g, '$1 ') : null));
  const camel = splitCamel(base);
  if (camel !== base) all.push(tidy(camel));
  const joined = joinedName(base, category);
  if (joined) all.push(joined);
  return unique(all).slice(0, MAX_SPELLINGS);
}

/** One of each spelling the alias matcher tells apart (case aside), in order. */
function unique(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const key = fold(value).trim();
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

/**
 * The names in a home page's title that are this brand's: the parts between separators that
 * contain a word of the brand's name or spell its domain ("Plum Goodness | 100% Vegan Skincare"
 * on plumgoodness.com gives "Plum Goodness"), without words such as "Official Site" or "India",
 * or company and category words at their end.
 */
export function titleNames(
  title: string | null | undefined,
  name: string,
  site?: string | null,
  category?: string | null,
): string[] {
  if (!title) return [];
  const drop = new Set([...TITLE_WORDS, ...COMPANY_WORDS, ...categoryWords(category)]);
  const own = words(shortName(name))
    .map(bare)
    .filter((word) => word.length >= 3 && !HONORIFICS.has(word));
  const label = bare((site ?? '').split('.')[0] ?? '');
  const out: string[] = [];
  for (const part of title.split(/\s+[|–—·•:]\s+|\s+[|–—-]\s+|\s*\|\s*|:\s+/)) {
    const list = words(part.replace(/^welcome to\s+/i, ''));
    while (list.length > 1 && drop.has(bare(list.at(-1)!))) list.pop();
    while (list.length > 1 && TITLE_WORDS.has(bare(list[0]!))) list.shift();
    const candidate = list.join(' ');
    if (list.length === 0 || list.length > 5 || candidate.length > 60) continue;
    const plain = list.map(bare);
    const mine =
      plain.some((word) => own.includes(word)) || (label.length >= 4 && plain.join('').includes(label));
    if (mine) out.push(candidate);
  }
  return unique(out);
}

const ACRONYM = /^[\p{Lu}\p{N}]{2,5}$/u;

function latin(alias: string, source: AliasSource): AliasSuggestion {
  return {
    alias,
    script: 'latin',
    source,
    // "WATI" the product, not "wati"; "COSRX".
    matchCase: ACRONYM.test(alias) && /\p{Lu}/u.test(alias),
    generic: false,
    contextWords: [],
  };
}

/**
 * The names the worker's LLM checks, for one brand: its name, its short name, the names in its
 * site's title and in an audit's answers, without their other spellings or its domain.
 */
export function namesToCheck(input: AliasInput): string[] {
  return unique([
    tidy(input.name),
    shortName(input.name, input.category),
    ...titleNames(input.title, input.name, input.site, input.category),
    ...(input.answerNames ?? []).map(tidy),
  ])
    .filter((name) => name !== '' && name.length <= MAX_ALIAS_LENGTH)
    .slice(0, 8);
}

/** Every alias suggestion for one brand, before the LLM's checks. */
export function suggestAliases(input: AliasInput): AliasSuggestion[] {
  const out: AliasSuggestion[] = [];
  const add = (alias: string, source: AliasSource) => {
    const clean = tidy(alias);
    if (clean === '' || clean.length > MAX_ALIAS_LENGTH || !/[\p{L}\p{N}]/u.test(clean)) return;
    const key = fold(clean).trim();
    if (out.some((existing) => fold(existing.alias).trim() === key)) return;
    out.push(latin(clean, source));
  };
  for (const spelling of spellings(input.name, input.category)) add(spelling, 'brand_name');
  const short = shortName(input.name, input.category);
  for (const spelling of spellings(short, input.category)) add(spelling, 'brand_name');
  const acronym = categoryAcronym(input.category);
  if (acronym && !words(input.name).some((word) => bare(word) === bare(acronym))) {
    add(`${tidy(input.name)} ${acronym}`, 'brand_name');
  }
  for (const name of titleNames(input.title, input.name, input.site, input.category)) {
    for (const spelling of spellings(name, input.category)) add(spelling, 'site_title');
  }
  for (const name of input.answerNames ?? []) add(name, 'answers');
  if (input.site) {
    add(input.site, 'domain');
    const longer = domainName(input.site, short);
    if (longer) add(longer, 'domain');
  }
  return out;
}

/**
 * A domain that starts with the brand's name spells a longer one: plumgoodness.com for Plum is
 * "Plum Goodness".
 */
export function domainName(site: string, name: string): string | null {
  const label = (site.split('.')[0] ?? '').toLowerCase();
  const own = bare(name);
  if (own.length < 3 || !label.startsWith(own)) return null;
  const rest = label.slice(own.length).replace(/^-/, '');
  if (!/^[a-z]{4,}$/.test(rest)) return null;
  return `${tidy(name)} ${rest[0]!.toUpperCase()}${rest.slice(1)}`;
}

/** What the worker's LLM said about one name (F8-04). */
export interface NameCheck {
  readonly name: string;
  /** How Indian users write it in Devanagari, most common first. */
  readonly devanagari: readonly string[];
  /** An everyday English or Hindi word or phrase. */
  readonly generic: boolean;
}

/**
 * The suggestions with the LLM's checks applied: an everyday word, and each of its spellings,
 * then counts only with its capitalisation and near a word of the category; its Devanagari
 * spellings follow the Latin names, as suggestions like the rest.
 */
export function withNameChecks(
  suggestions: readonly AliasSuggestion[],
  checks: readonly NameCheck[],
  category?: string | null,
): AliasSuggestion[] {
  const context = categoryWords(category);
  const generic = new Set(checks.filter((check) => check.generic).map((check) => bare(check.name)));
  const out: AliasSuggestion[] = suggestions.map((suggestion) =>
    suggestion.script === 'latin' && suggestion.source !== 'domain' && generic.has(bare(suggestion.alias))
      ? {
          ...suggestion,
          generic: true,
          matchCase: /\p{Lu}/u.test(suggestion.alias),
          contextWords: context,
        }
      : suggestion,
  );
  for (const check of checks) {
    for (const spelling of check.devanagari) {
      const clean = tidy(spelling);
      if (clean === '' || clean.length > MAX_ALIAS_LENGTH) continue;
      if (out.some((existing) => fold(existing.alias).trim() === fold(clean).trim())) continue;
      out.push({
        alias: clean,
        script: 'devanagari',
        source: 'transliteration',
        matchCase: false,
        generic: check.generic,
        contextWords: check.generic ? context : [],
      });
    }
  }
  return out;
}
