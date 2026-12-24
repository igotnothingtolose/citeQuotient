import { claimKey, type Engine, type FactField, type RepeatedClaim } from '@cq/core';
import { fold } from '@cq/extraction';
import type { FactPage, FactSuggestion } from '@cq/onboarding';

/**
 * Wrong facts (step 10 section 4.1, stages 4 and 7; F1-06, F1-09, F1-17): what engines say about the
 * prospect against what its own website says. The facts come from five key pages and the ones the
 * model was unsure of are dropped. A site can be out of date, so the report says "compared with your
 * website", never "wrong" on its own authority.
 */

/** A fact from the prospect's site, labelled "from your website" (F1-06). */
export interface SiteFact {
  readonly field: FactField;
  readonly value: string;
  readonly sourceUrl: string;
}

/** A key page of the prospect's site, as read. */
export interface KeyPageText {
  readonly page: FactPage;
  readonly url: string;
  readonly text: string;
}

/**
 * The page a site speaks from on a price or its founding year, when its pages disagree: the pricing
 * page over an old price left on the about page. Other fields may come from any page.
 */
const SPEAKS_FROM: Partial<Readonly<Record<FactField, readonly FactPage[]>>> = {
  price: ['pricing', 'services', 'home', 'about', 'contact'],
  founding_year: ['about', 'home', 'contact', 'services', 'pricing'],
};

/**
 * The facts an audit compares claims with: those the model was sure of, and for a price or a
 * founding year only the ones from the page that speaks for it.
 */
export function siteFacts(
  suggested: readonly FactSuggestion[],
  pages: readonly Pick<KeyPageText, 'page' | 'url'>[],
): SiteFact[] {
  const pageOf = new Map(pages.map(({ page, url }) => [url, page] as const));
  const sure = suggested.filter((fact) => fact.sure);
  const speaks = new Map<FactField, FactPage | undefined>(
    Object.entries(SPEAKS_FROM).map(([field, order]) => [
      field as FactField,
      order.find((page) => sure.some((fact) => fact.field === field && pageOf.get(fact.sourceUrl) === page)),
    ]),
  );
  return sure
    .filter((fact) => !speaks.has(fact.field) || pageOf.get(fact.sourceUrl) === speaks.get(fact.field))
    .map(({ field, value, sourceUrl }) => ({ field, value, sourceUrl }));
}

export const KEY_PAGE_LABELS: Readonly<Record<FactPage, string>> = {
  home: 'Home page',
  about: 'About page',
  pricing: 'Pricing page',
  services: 'Services page',
  contact: 'Contact page',
};

/** One wrong claim, over every question and engine that repeats it. */
export interface WrongFact {
  readonly field: FactField;
  /** What the engine says, in a few words: "₹499 a month". */
  readonly says: string;
  /** The sentence it was said in, word for word. */
  readonly quote: string;
  /** Where it was said in 2 or more runs. */
  readonly seen: readonly {
    readonly prompt_id: string;
    readonly engine: Engine;
    readonly runs: number;
    readonly of: number;
  }[];
  /** What the website says about the same thing. */
  readonly website: string;
  readonly websiteUrl: string;
  /** A key page that still shows the claimed value: the likely origin of the mistake. */
  readonly stillOn: { readonly page: FactPage; readonly url: string } | null;
}

const wordsOf = (text: string): Set<string> =>
  new Set(
    fold(text)
      .split(/[^\p{L}\p{M}]+/u)
      .filter((word) => word.length >= 3),
  );

/**
 * The facts that answer a claim best: the one sharing most words with its sentence, or up to three when
 * nothing tells them apart. The audit gives the facts of the claim's field, an alert (step 14) its own.
 */
export function answering<Fact extends { readonly value: string }>(
  claim: Pick<RepeatedClaim, 'quote' | 'claimed_value'>,
  facts: readonly Fact[],
): Fact[] {
  const said = wordsOf(`${claim.quote} ${claim.claimed_value}`);
  const scored = facts.map((fact) => ({
    fact,
    shared: [...wordsOf(fact.value)].filter((word) => said.has(word)).length,
  }));
  const best = Math.max(0, ...scored.map(({ shared }) => shared));
  const top = scored.filter(({ shared }) => shared === best).map(({ fact }) => fact);
  return top.slice(0, 3);
}

/**
 * The repeated claims that the website contradicts, the most repeated first. A claim is dropped when
 * the website says nothing on that field, or the page it speaks from states the claimed value too:
 * then there is nothing to correct, whatever the model thought.
 */
export function wrongFacts(
  claims: readonly RepeatedClaim[],
  facts: readonly SiteFact[],
  pages: readonly KeyPageText[],
): WrongFact[] {
  const found = new Map<
    string,
    { first: RepeatedClaim; facts: SiteFact[]; seen: WrongFact['seen'][number][] }
  >();
  for (const claim of claims) {
    const own = facts.filter((fact) => fact.field === claim.fact_field);
    const key = claimKey(claim.fact_field, claim.claimed_value);
    if (own.length === 0 || own.some((fact) => claimKey(fact.field, fact.value) === key)) continue;
    const speaking = new Set(own.map((fact) => fact.sourceUrl));
    if (pages.some((page) => speaking.has(page.url) && shows(claim, page.text))) continue;
    const id = `${claim.fact_field}\u0000${key}`;
    const entry = found.get(id) ?? { first: claim, facts: answering(claim, own), seen: [] };
    entry.seen.push({
      prompt_id: claim.prompt_id,
      engine: claim.engine,
      runs: claim.runs,
      of: claim.of,
    });
    found.set(id, entry);
  }
  return [...found.values()]
    .map(({ first, facts: matching, seen }) => ({
      field: first.fact_field,
      says: first.claimed_value,
      quote: first.quote,
      seen,
      website: matching.map((fact) => fact.value).join(' · '),
      websiteUrl: matching[0]?.sourceUrl ?? '',
      stillOn: stillOn(first, pages),
    }))
    .sort((a, b) => b.seen.length - a.seen.length || (b.seen[0]?.runs ?? 0) - (a.seen[0]?.runs ?? 0));
}

const CURRENCY = String.raw`(?:₹|rs\.?|inr|\$|us\$|usd|£|gbp|€|eur)`;
const FOUNDED = String.raw`(?:founded|since|established|estd?\.?|started|began|incorporated|स्थापना|स्थापित)`;

/**
 * Whether a page's text shows a claimed price or founding year, read as one: an amount beside a
 * currency, a year beside a word such as "founded". Other fields are words that can stand on a page
 * for many reasons, so nothing is said about them.
 */
function shows(claim: RepeatedClaim, text: string): boolean {
  if (claim.fact_field !== 'price' && claim.fact_field !== 'founding_year') return false;
  const number = claimKey(claim.fact_field, claim.claimed_value).split(' ')[0] ?? '';
  if (!/^\d+(?:\.\d+)?$/.test(number)) return false;
  const written = number.replace('.', String.raw`\.`);
  const pattern =
    claim.fact_field === 'price'
      ? new RegExp(
          String.raw`${CURRENCY}\s*${written}(?![\d.]*\d)|(?<![\d.])${written}\s*(?:\/-|${CURRENCY})(?![\p{L}])`,
          'iu',
        )
      : new RegExp(String.raw`${FOUNDED}[^.\n]{0,30}(?<!\d)${written}(?!\d)`, 'iu');
  // "₹1,499" is not "₹499": separators go before the digits are compared.
  return pattern.test(text.replace(/(?<=\d),(?=\d)/g, ''));
}

/** The first key page that still shows the claimed value. */
function stillOn(claim: RepeatedClaim, pages: readonly KeyPageText[]): WrongFact['stillOn'] {
  const page = pages.find((each) => shows(claim, each.text));
  return page ? { page: page.page, url: page.url } : null;
}
