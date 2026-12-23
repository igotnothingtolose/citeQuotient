import { CRAWLER_WEIGHTS, crawlerOf, listWords, type CrawlerAccess } from '@cq/audit';
import {
  ENGINES,
  STALE_AFTER_MONTHS,
  cutText,
  type FactField,
  type FixPriority,
  type FixStatus,
  type FixTarget,
  type FixType,
} from '@cq/core';
import type { PromptIntent } from '@cq/onboarding/prompts';
import { figuresIn } from './facts-check';
import { FINDING, pathOf, type FactConflict, type SiteFindings } from './stored';
import { dayWords } from './words';

/**
 * The fixes a check of the client's own site adds to the list (step 12 sections 4.4, 4.5 and 4.9;
 * F5-07 to F5-09, F5-14): one per finding, each with the questions it should move. The questions come
 * from the project's own prompts: those a rival wins where there are any, since they are the ones to
 * win back. Structured data that says who the company is moves no question of its own, so its fix has
 * no target and is never measured.
 */

export interface SiteQuestion {
  readonly id: string;
  readonly intent: PromptIntent;
  readonly branded: boolean;
}

export interface SiteFixInput {
  /** The client's name as a sentence uses it: "Corvana". */
  readonly brand: string;
  readonly findings: SiteFindings;
  /** The rival that wins most of the client's questions, to compare with. */
  readonly topRival: string | null;
  /** The questions being asked now. */
  readonly questions: readonly SiteQuestion[];
  /** Those a rival wins (`lostPrompts` in `@cq/core`). */
  readonly lost: ReadonlySet<string>;
  /** The questions whose answers cite a page of the client's. */
  readonly citedFor: (url: string) => readonly string[];
  /** The questions an engine answers with the page's word instead of the facts sheet's. */
  readonly repeated: (conflict: FactConflict) => readonly string[];
  /** The page's title, for a page worth refreshing. */
  readonly titleOf: (url: string) => string | null;
}

/** A fix as a site check proposes it. `finding` is its key: a finding has one fix under way at a time. */
export interface SiteFix {
  readonly finding: string;
  readonly type: FixType;
  readonly title: string;
  readonly page_url: string | null;
  /** What was found, in a sentence the brief starts from. */
  readonly note: string;
  readonly priority: FixPriority;
  readonly targets: readonly FixTarget[];
}

/** Questions a fix with no better guide aims at: the change would drown in more. */
const MAX_FALLBACK = 12;
const TITLE_CHARS = 200;

export function siteFixes(input: SiteFixInput): SiteFix[] {
  const { brand, findings, topRival, questions, lost } = input;
  const { comparison, faq, schema, facts, crawlers, freshness, pages, domain } = findings;
  const plain = questions.filter((question) => !question.branded);
  const known = new Set(questions.map((question) => question.id));
  const everywhere = (ids: Iterable<string>): FixTarget[] =>
    [...new Set(ids)].filter((id) => known.has(id)).map((prompt_id) => ({ prompt_id, engines: null }));
  const lostOnes = plain.filter((question) => lost.has(question.id));
  /** The lost questions of these intents, else all of theirs. */
  const about = (...intents: PromptIntent[]): FixTarget[] => {
    const of = (list: readonly SiteQuestion[]) => list.filter(({ intent }) => intents.includes(intent));
    const best = of(lostOnes).length > 0 ? of(lostOnes) : of(plain);
    return everywhere(best.map((question) => question.id));
  };
  const orLost = (targets: FixTarget[]): FixTarget[] =>
    targets.length > 0 ? targets : everywhere(lostOnes.slice(0, MAX_FALLBACK).map((question) => question.id));
  const home = `https://${domain}/`;
  const pricing = pages.find((page) => page.role === 'pricing' && page.state === 'read')?.url ?? null;
  const fixes: SiteFix[] = [];
  const add = (fix: Omit<SiteFix, 'priority'> & { readonly priority?: FixPriority }): void => {
    fixes.push({ priority: 'normal', ...fix, title: cutText(fix.title, TITLE_CHARS) });
  };

  if (comparison.state === 'missing')
    add({
      finding: FINDING.comparison,
      type: 'comparison_page',
      title: topRival
        ? `Publish a ${brand} vs ${topRival} comparison page`
        : `Publish a page that compares ${brand} with its rivals`,
      page_url: null,
      note: `No page on ${domain} compares ${brand} with ${topRival ?? 'a rival'}.`,
      targets: orLost(about('comparison')),
    });

  if (faq.state === 'missing')
    add({
      finding: FINDING.faq,
      type: 'add_faq',
      title: pricing ? 'Add an FAQ to the pricing page' : `Publish an FAQ on ${domain}`,
      page_url: pricing,
      note: `No page on ${domain} answers common questions as questions and answers.`,
      targets: orLost(about('price', 'problem')),
    });
  else if (faq.markup === 'missing' && faq.url !== null)
    add({
      finding: FINDING.schema('FAQPage'),
      type: 'add_schema',
      title: `Add FAQ schema to ${pageName(faq.url, pages)}`,
      page_url: faq.url,
      note: `${short(faq.url)} has questions and answers, and no FAQPage markup says so.`,
      targets: about('price'),
    });

  for (const { type, state } of schema) {
    if (state !== 'missing' || type === 'FAQPage') continue;
    add({
      finding: FINDING.schema(type),
      type: 'add_schema',
      title:
        type === 'Organization'
          ? 'Add Organization schema to the home page'
          : `Add ${type} schema to the ${pricing ? 'pricing page' : 'home page'}`,
      page_url: type === 'Organization' ? home : (pricing ?? home),
      note:
        type === 'Organization'
          ? `No page checked on ${domain} says in its markup which company the site belongs to.`
          : `No page checked on ${domain} says in its markup what ${brand} sells and for how much.`,
      targets: [],
    });
  }

  // A page can contradict one fact twice; it is one thing to correct.
  const contradicted = new Map<string, FactConflict[]>();
  for (const conflict of facts.conflicts) {
    const finding = FINDING.fact(conflict);
    contradicted.set(finding, [...(contradicted.get(finding) ?? []), conflict]);
  }
  for (const [finding, conflicts] of contradicted) {
    const { field, sheet, says, url } = conflicts[0]!;
    const where = pageName(url, pages);
    const repeated = everywhere(conflicts.flatMap((conflict) => input.repeated(conflict)));
    add({
      finding,
      type: 'update_fact',
      title:
        field === 'price'
          ? `Correct the old ${figureOf(says)} price on ${where}`
          : `Correct the ${FACT_WORDS[field]} on ${where}`,
      page_url: url,
      note: `${short(url)} says ${listWords(conflicts.map((conflict) => conflict.says))}; the facts sheet says ${sheet}.`,
      targets: repeated.length > 0 || field !== 'price' ? repeated : about('price'),
    });
  }

  const shut = shutOut(crawlers);
  if (shut.length > 0) {
    const engines = ENGINES.filter((engine) =>
      shut.some((token) => (crawlerOf(token)?.engines ?? []).includes(engine)),
    );
    add({
      finding: FINDING.crawlers,
      type: 'unblock_crawler',
      title: `Let ${listWords(shut)} in through robots.txt`,
      page_url: `${home}robots.txt`,
      note: `robots.txt on ${domain} blocks ${listWords(shut)}.`,
      targets: plain.map((question) => ({
        prompt_id: question.id,
        engines: engines.length === ENGINES.length ? null : engines,
      })),
    });
  }

  for (const { url, state, updated } of freshness) {
    if (state !== 'stale') continue;
    const title = input.titleOf(url);
    add({
      finding: FINDING.refresh(url),
      type: 'refresh_page',
      title: title ? `Refresh “${clip(title)}”` : `Refresh ${pageName(url, pages)}`,
      page_url: url,
      note: `${short(url)} was last updated${updated ? ` on ${dayWords(updated)}` : ''}, more than ${STALE_AFTER_MONTHS} months ago.`,
      priority: 'low',
      targets: everywhere(input.citedFor(url)),
    });
  }
  return fixes;
}

/**
 * Which of a check's fixes go into the list. A finding with a fix under way has its fix already, and
 * one whose fix was won is not raised again while it stands, as a person has settled it: only when it
 * went away, by the check before, and came back.
 */
export function fixesToAdd(
  proposed: readonly SiteFix[],
  existing: readonly { readonly finding: string | null; readonly status: FixStatus }[],
  openBefore: readonly string[] | null,
): SiteFix[] {
  const statuses = new Map<string, FixStatus[]>();
  for (const { finding, status } of existing)
    if (finding !== null) statuses.set(finding, [...(statuses.get(finding) ?? []), status]);
  return proposed.filter(({ finding }) => {
    const known = statuses.get(finding);
    if (known === undefined) return true;
    return known.every((status) => status === 'won') && openBefore !== null && !openBefore.includes(finding);
  });
}

/**
 * What is open after a check, by which the next one knows a finding that went away and came back: all
 * it proposes a fix for, and what was open before and it could not judge. A page nobody could read
 * this time does not settle what was found on it.
 */
export function openAfter(
  proposed: readonly SiteFix[],
  findings: SiteFindings,
  openBefore: readonly string[] | null,
): string[] {
  const { comparison, faq, schema, facts, crawlers, pages } = findings;
  const read = pages.filter((page) => page.state === 'read').length;
  const looked = pages.filter((page) => page.state !== 'not_checked').map((page) => `:${pathOf(page.url)}`);
  const pageLooked = (key: string): boolean => looked.some((path) => key.endsWith(path));
  const judged = (key: string): boolean => {
    if (key === FINDING.comparison) return comparison.state !== 'not_checked';
    if (key === FINDING.faq) return faq.state !== 'not_checked';
    if (key === FINDING.crawlers)
      return crawlers.some(({ status }) => ['allowed', 'partly', 'blocked'].includes(status));
    if (key === FINDING.schema('FAQPage')) return faq.markup !== 'not_checked';
    if (key.startsWith('schema:'))
      return schema.some(({ type, state }) => key === FINDING.schema(type) && state !== 'not_checked');
    if (key.startsWith('fact:'))
      return (
        (facts.state === 'agree' || facts.state === 'conflict') && facts.pages >= read && pageLooked(key)
      );
    return pageLooked(key);
  };
  return [
    ...new Set([
      ...proposed.map((fix) => fix.finding),
      ...(openBefore ?? []).filter((finding) => !judged(finding)),
    ]),
  ];
}

/**
 * The crawlers whose block keeps the site out of an engine we track. GPTBot is left alone: it only
 * decides training, which many companies refuse on purpose, and ChatGPT search does not follow it.
 */
const shutOut = (crawlers: readonly CrawlerAccess[]): string[] =>
  crawlers
    .filter(
      ({ token, status }) =>
        status === 'blocked' && token !== 'GPTBot' && (CRAWLER_WEIGHTS[token]?.severity ?? 0) > 0,
    )
    .map(({ token }) => token);

const FACT_WORDS: Readonly<Record<FactField, string>> = {
  price: 'price',
  plan: 'plan',
  location: 'location',
  service: 'service',
  founding_year: 'founding year',
  other: 'fact',
};

/** "₹499" from "₹499 a month"; the words themselves when they hold no amount. */
function figureOf(says: string): string {
  const amount = /(?:₹|Rs\.?\s?|INR\s?|US\$|\$|£|€)\s?[\d,]+(?:\.\d+)?/iu.exec(says)?.[0];
  return amount ?? figuresIn(says)[0] ?? clip(says);
}

const PAGE_NAMES: Partial<Readonly<Record<SiteFindings['pages'][number]['role'], string>>> = {
  home: 'the home page',
  about: 'the About page',
  pricing: 'the pricing page',
  services: 'the services page',
  contact: 'the contact page',
  comparison: 'the comparison page',
  faq: 'the FAQ',
};

const pageName = (url: string, pages: SiteFindings['pages']): string =>
  PAGE_NAMES[pages.find((page) => page.url === url)?.role ?? 'cited'] ?? short(url);

/** "corvana.com/pricing". */
const short = (url: string): string => url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '');

const NAME_CHARS = 90;

function clip(value: string): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= NAME_CHARS) return clean;
  const cut = clean.lastIndexOf(' ', NAME_CHARS);
  return `${cutText(clean, cut > 40 ? cut : NAME_CHARS)}…`;
}
