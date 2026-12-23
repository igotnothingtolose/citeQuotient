import {
  METRIC_STATE_LABELS,
  SITE_LABEL_NAMES,
  SOURCE_DAYS,
  VERDICT_LABELS,
  formatCount,
  formatMetric,
  formatPercent,
  isThirdParty,
  siteLabelOf,
  siteShare,
  type MetricRow,
  type PageVerdict,
  type SiteLabel,
} from '@cq/core';
import { ownTitle } from '@cq/source-gaps/words';
import { formatDate } from '../format';
import type { SourceSnapshotRow } from '../supabase/database';
import { shortUrl, type CountedPage, type SiteOfAnswers } from './reads';

/*
 * "Cited sites by who they help" and "Your cited pages" in words (step 12 section 4.1; F5-01 to F5-03).
 * The label and the share are the metric layer's (SP-34).
 */

const SITE_PILLS: Readonly<Record<SiteLabel, string>> = {
  missing: 'p-down',
  shared: 'p-line',
  unique: 'p-up',
};

export interface SiteLine {
  readonly site: string;
  readonly answers: number;
  readonly prompts: number;
  readonly engines: number;
  /** From 0 to 100, for the bar. */
  readonly percent: number;
  /** "47%", and "17 of 36" beside it. */
  readonly share: string;
  readonly naming: string;
  /** "Shared", or "Unlabelled" for a site cited in fewer than 3 answers (F5-02). */
  readonly label: string;
  readonly pill: string;
}

/** The sites that are neither the client's nor a rival's, the most cited first. */
export const siteLines = (sites: readonly SiteOfAnswers[]): SiteLine[] =>
  sites
    .filter((site) => site.kind === 'website' && isThirdParty(site.class))
    .map(({ site, answers, naming, prompt_ids, engines }) => {
      const label = siteLabelOf(answers, naming);
      const share = siteShare(answers, naming);
      return {
        site,
        answers,
        prompts: prompt_ids.length,
        engines: engines.length,
        percent: Math.round(share * 100),
        share: formatPercent(share, 0),
        naming: `${formatCount(naming)} of ${formatCount(answers)}`,
        label: label === null ? 'Unlabelled' : SITE_LABEL_NAMES[label],
        pill: label === null ? 'p-dash' : SITE_PILLS[label],
      };
    });

export interface ProfileInDoubt {
  readonly site: string;
  readonly name: string;
  readonly answers: number;
  /** "Corvana CRM or PipeLoop". */
  readonly brands: string;
}

/** The business profiles whose name fits a tracked brand without settling whose they are (F3-12). */
export const profilesInDoubt = (
  sites: readonly SiteOfAnswers[],
  brandName: (id: string) => string | undefined,
): ProfileInDoubt[] =>
  sites
    .filter((site) => site.kind === 'business_profile')
    .flatMap(({ site, answers, review_brand_ids }) => {
      const names = review_brand_ids.flatMap((id) => brandName(id) ?? []);
      return names.length === 0
        ? []
        : [{ site, name: site.replace(/^profile:/, ''), answers, brands: names.join(' or ') }];
    });

/** What reading a page found, as the pages of a site list it. */
const PAGE_WORDS: Readonly<Record<PageVerdict, (brand: string) => { text: string; pill: string }>> = {
  rivals_not_you: (brand) => ({ text: `Names rivals, not ${brand}`, pill: 'p-down' }),
  names_you: (brand) => ({ text: `Names ${brand}`, pill: 'p-up' }),
  no_rivals: (brand) => ({ text: `Names neither ${brand} nor a rival`, pill: 'p-flat' }),
  not_sure: () => ({ text: 'Not sure: check by hand', pill: 'p-dash' }),
  not_checked: () => ({ text: METRIC_STATE_LABELS.not_checked, pill: 'p-dash' }),
};

export interface PageLine {
  readonly id: string;
  readonly title: string | null;
  readonly url: string;
  readonly address: string;
  readonly answers: number;
  readonly prompts: number;
  readonly engines: number;
  readonly found: string;
  readonly pill: string;
  /** The day it was read. */
  readonly checked: string | null;
}

export const pageLines = (pages: readonly CountedPage[], brand: string): PageLine[] =>
  pages.map((page) => {
    const found = page.verdict === null ? PAGE_WORDS.not_checked(brand) : PAGE_WORDS[page.verdict](brand);
    return {
      id: page.id,
      title: page.title === null ? null : ownTitle(page.title, page.site),
      url: page.url,
      address: shortUrl(page.url),
      answers: page.answers,
      prompts: page.prompt_ids.length,
      engines: page.engines.length,
      found: found.text,
      pill: found.pill,
      checked: page.checked_at === null ? null : formatDate(page.checked_at),
    };
  });

export interface OwnLine {
  readonly id: string;
  readonly url: string;
  readonly address: string;
  readonly answers: number;
  readonly prompts: number;
  readonly engines: number;
  /** "+22", "−3" or "0". */
  readonly change: string;
  readonly direction: 'up' | 'down' | 'none';
  /** The change in words (DR-02): "within normal swing", "too early to tell". */
  readonly verdict: string;
}

export const ownLines = (pages: readonly CountedPage[]): OwnLine[] =>
  pages.map((page) => {
    const change = page.answers - (page.previous_answers ?? 0);
    return {
      id: page.id,
      url: page.url,
      address: shortUrl(page.url),
      answers: page.answers,
      prompts: page.prompt_ids.length,
      engines: page.engines.length,
      change: `${change > 0 ? '+' : change < 0 ? '−' : ''}${formatCount(Math.abs(change))}`,
      direction: page.change_verdict !== 'real_change' ? 'none' : change > 0 ? 'up' : 'down',
      verdict: page.change_verdict === null ? '' : VERDICT_LABELS[page.change_verdict],
    };
  });

/** A client that is tracked is counted every week, and a check can take a day or two to close. */
const COUNTED_WITHIN_MS = 10 * 86_400_000;

/**
 * The days the counts cover: "last 30 days", or "30 days to 5 Dec 2026" once they stand still, as they
 * do for a client nobody checks any more (S12-43).
 */
export function daysWords(snapshot: Pick<SourceSnapshotRow, 'window_to'> | null, now: Date): string {
  if (!snapshot) return `last ${SOURCE_DAYS} days`;
  const end = Date.parse(snapshot.window_to);
  return now.getTime() - end < COUNTED_WITHIN_MS
    ? `last ${SOURCE_DAYS} days`
    : `${SOURCE_DAYS} days to ${formatDate(new Date(end - 86_400_000))}`;
}

/** How many answers each of the two windows had, which a change is read against (S12-01). */
export const windowsWords = ({
  answers,
  previous_answers,
}: Pick<SourceSnapshotRow, 'answers' | 'previous_answers'>): string =>
  previous_answers === 0
    ? 'There are no answers from the 30 days before to compare with yet.'
    : `These 30 days have ${formatCount(answers)} valid answers and the 30 before had ${formatCount(previous_answers)}, so a change is tested on a page’s share of them.`;

export interface CitationShare {
  /** "9.3%", or why there is no number. */
  readonly value: string;
  readonly basis: string;
}

/** The client's share of all citations in the latest week, from F2's stored row (F2-10). */
export function citationShareView(row: MetricRow | undefined, brand: string): CitationShare {
  if (!row) return { value: METRIC_STATE_LABELS.not_checked, basis: 'No week has been counted yet' };
  const { value, numerator, denominator } = row.result;
  return {
    value: formatMetric('citation_share', row.result),
    basis:
      value === null
        ? `In the week of ${formatDate(row.week)}`
        : `${formatCount(numerator ?? 0)} of ${formatCount(denominator ?? 0)} citations go to ${brand}’s pages, week of ${formatDate(row.week)}`,
  };
}
