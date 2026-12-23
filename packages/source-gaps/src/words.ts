import {
  cutText,
  readsLikeListicle,
  sourceKind,
  type CitationClass,
  type FixType,
  type SourceSubtype,
} from '@cq/core';
import { fold } from '@cq/extraction/text';
import type { FixBrief, NamedBrand } from './stored';

/**
 * The words of source gaps and fixes that the screens and the briefs share (step 12; F5): what kind
 * of page a gap is, what to do about it, why a page was not checked, and the notes a brief may not
 * leave out. It imports nothing that needs a server.
 */

const DAY = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "14 Oct 2025", from the day as it is stored. */
export const dayWords = (day: string): string => DAY.format(new Date(day));

// What kind of page it is -------------------------------------------------------------------------

/** A cited page as it is stored. */
export interface GapPage {
  readonly url: string;
  readonly title: string | null;
  readonly site: string;
  readonly class: CitationClass;
  readonly subtype: SourceSubtype | null;
  readonly page_kind: string | null;
}

export type GapKind =
  'listicle' | 'review_site' | 'news' | 'directory' | 'marketplace' | 'video' | 'community' | 'other';

/** As F4 names the sources behind a rival's wins (`sourceKind`), with every video read as one. */
export function gapKind(page: GapPage): GapKind {
  if (page.page_kind === 'video') return 'video';
  const kind = sourceKind({
    kind: 'website',
    class: page.class,
    subtype: page.subtype,
    site: page.site,
    brand_id: null,
    listicle: readsLikeListicle(page.title, page.url),
  });
  switch (kind) {
    case 'youtube':
      return 'video';
    case 'reddit':
    case 'quora':
    case 'community':
      return 'community';
    case 'listicle':
    case 'review_site':
    case 'news':
    case 'directory':
    case 'marketplace':
      return kind;
    default:
      return 'other';
  }
}

export const GAP_KIND_LABELS: Readonly<Record<GapKind, string>> = {
  listicle: 'listicle',
  review_site: 'review site',
  news: 'news',
  directory: 'directory',
  marketplace: 'marketplace',
  video: 'video',
  community: 'community',
  other: 'other site',
};

const SOFTWARE =
  /\b(?:software|saas|apps?|platforms?|tools?|crm|erp|hrms|cms|api|plugins?|system)\b|सॉफ़?्टवेयर|ऐप/iu;

/**
 * Whether what a client sells is software, by the questions its project asks: "best CRM for small
 * business". At least half of those that do not name the client must say so. A project does not keep
 * the category typed at setup, and its questions say it as well.
 */
export function sellsSoftware(questions: readonly string[]): boolean {
  const about = questions.filter((question) => SOFTWARE.test(question)).length;
  return about > 0 && about * 2 >= questions.length;
}

/**
 * A brand's name as a sentence uses it: "Corvana" for Corvana CRM, when that is one of its aliases. An
 * alias that is not how the name begins, such as an old name, never takes its place.
 */
export function sentenceName(name: string, aliases: readonly string[]): string {
  const full = fold(name);
  return aliases
    .map((alias) => alias.trim())
    .filter((alias) => alias.length >= 3 && full.startsWith(`${fold(alias)} `))
    .reduce((best, alias) => (alias.length < best.length ? alias : best), name);
}

/** What an editor can be offered to judge the client by. */
export const trialOf = (software: boolean): string => (software ? 'a demo account' : 'a sample or a trial');

/** What to do about a page that lists rivals and not the client (F5-05, F5-14). */
export function suggestedAction(page: GapPage, software: boolean): string {
  const trial = trialOf(software);
  switch (gapKind(page)) {
    case 'listicle':
      return 'Pitch for inclusion';
    case 'review_site':
      return `Request a listing and offer ${trial}`;
    case 'news':
      return `Offer the writer ${trial} for their next update`;
    case 'directory':
      return 'Claim or request a listing';
    case 'marketplace':
      return 'List the product there, or complete its listing';
    case 'video':
      return `Offer the creator ${trial} for the next round-up`;
    case 'community':
      return 'Not editable; a disclosed founder reply where the community allows it';
    case 'other':
      return `Ask the site to include you, and offer ${trial}`;
  }
}

/** Nobody could read the page, or nobody is sure what it says. */
export const CHECK_BY_HAND = 'Check by hand';

const siteName = (url: string): string => url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/[/?#].*$/, '');

const plain = (value: string): string => fold(value).replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * A page's title without the site's name at its end: "Top 10 CRM tools" of "Top 10 CRM tools | CRM
 * Guide" on crmguide.in.
 */
export function ownTitle(title: string, site: string): string {
  const clean = title.replace(/\s+/g, ' ').trim();
  const end = /^(.+)\s[|–—·•:-]\s([^|–—·•]+)$/u.exec(clean);
  const label = plain(site.replace(/^www\./, '').split('.')[0] ?? '');
  return end && label !== '' && plain(end[2]!) === label ? end[1]!.trim() : clean;
}

/** The fix that "Create fix" makes of a gap: a listing, or a reply where nobody can edit (F5-09). */
export function gapFix(page: GapPage, brand: string): { readonly type: FixType; readonly title: string } {
  const title = clipped(page.title === null ? siteName(page.url) : ownTitle(page.title, page.site));
  switch (gapKind(page)) {
    case 'community':
      return { type: 'community', title: `Reply in “${title}”, disclosed as ${brand}` };
    case 'video':
      return { type: 'get_listed', title: `Get featured in “${title}”` };
    default:
      return { type: 'get_listed', title: `Get listed on “${title}”` };
  }
}

const TITLE_CHARS = 120;

function clipped(title: string): string {
  if (title.length <= TITLE_CHARS) return title;
  const cut = title.lastIndexOf(' ', TITLE_CHARS);
  return `${cutText(title, cut > 40 ? cut : TITLE_CHARS)}…`;
}

// Why a page was not checked, or nobody is sure ---------------------------------------------------

const REASONS: Readonly<Record<string, string>> = {
  robots: 'The site’s robots.txt asks our reader to stay out, so the page was not opened.',
  robots_unreachable: 'The site’s robots.txt did not answer, so the page was not opened. We try again.',
  blocked: 'The page blocked our fetcher and the JavaScript fallback.',
  login: 'The page needs a login, and our reader never logs in.',
  paywall: 'Part of the page is for paying readers only, so it was not read whole.',
  rate_limited: 'The site asked our reader to slow down. We try again.',
  server_error: 'The site failed to answer. We try again.',
  timeout: 'The site did not answer in time. We try again.',
  unreachable: 'The site could not be reached. We try again.',
  not_found: 'The page is no longer there.',
  script_only: 'The page shows its text only with JavaScript, and the fallback could not read it.',
  fallback_failed: 'The page needs JavaScript, and the fallback could not read it.',
  unsupported_type: 'The address does not lead to a web page.',
  empty: 'The page has no text to read.',
  title_only: 'Only the title and description were read, and they do not say who is in it.',
};

const DOUBTS: Readonly<Record<string, (brand: string) => string>> = {
  ambiguous_name: (brand) => `A word on the page may be ${brand}’s name, or just a word.`,
  similar_name: (brand) => `Something on the page is spelled almost like ${brand}.`,
  outside_text: (brand) => `${brand} seems to be only in a menu, a comment, a link or a picture.`,
  comparison_table: (brand) => `The page compares brands in a table that may include ${brand}.`,
  ambiguous_rival: () => 'A word on the page may be a rival’s name, or just a word.',
  cut_short: () => 'The page is very long, and only its first part was read.',
};

/** Why a page is "not checked", or nobody is sure: a sentence for the card. */
export const reasonWords = (reason: string | null, brand: string): string =>
  (reason === null ? undefined : (REASONS[reason] ?? DOUBTS[reason]?.(brand))) ??
  'The page could not be read.';

/** What stands beside the proof of a page whose title alone was read (F5-05, F5-14). */
export function titleOnlyWords(kind: string | null): string | null {
  if (kind === 'video') return 'Video: title and description read; the video itself is not.';
  return kind === 'pdf' ? 'PDF: title read; the document itself is not.' : null;
}

// What a brief may not leave out ------------------------------------------------------------------

/** That a place on a page seems to be paid for, in the page's own words (F5-14). */
export const paymentWords = (payment: string): string =>
  `Likely paid placement: the page says “${payment.replace(/[.\s]+$/, '')}”. Whether to pay for a place is your decision.`;

/**
 * The notes under a brief, whatever its words (F5-10, F5-14): that a place on the page seems to be
 * paid for, which the agency decides about, and how to take part in a thread honestly.
 */
export function briefNotes(
  type: FixType,
  brief: Pick<FixBrief, 'payment'>,
  brand: string,
  named: readonly NamedBrand[] = [],
): string[] {
  const notes: string[] = [];
  if (brief.payment !== null) notes.push(paymentWords(brief.payment));
  if (type === 'community')
    notes.push(
      `${named.length > 0 ? `Named in the thread: ${named.map((each) => each.name).join(', ')}. ` : ''}Take part openly: reply as a named person from ${brand}, say so, and follow the community’s rules. Never post as a customer or ask others to post for you.`,
    );
  return notes;
}

/** A brief as text, for "Copy brief". */
export function briefText(
  brief: FixBrief,
  fix: { readonly title: string; readonly questions: readonly string[]; readonly notes: readonly string[] },
): string {
  return [
    fix.title,
    `What to do: ${brief.what}`,
    `Why: ${brief.why}`,
    ...(brief.outline.length > 0
      ? [`Outline:\n${brief.outline.map((point) => `- ${point}`).join('\n')}`]
      : []),
    ...(fix.questions.length > 0 ? [`Questions: ${fix.questions.join('; ')}`] : []),
    ...(brief.outreach !== null ? [`Outreach note:\n${brief.outreach}`] : []),
    ...fix.notes,
  ].join('\n\n');
}
