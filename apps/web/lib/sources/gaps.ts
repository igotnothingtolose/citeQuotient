import {
  ENGINE_LABELS,
  FIX_STATUS_LABELS,
  METRIC_STATE_LABELS,
  formatCount,
  formatPercent,
  pageCoverage,
  rankGaps,
  siteLabelOf,
  type MetricBasis,
} from '@cq/core';
import { readNamed } from '@cq/source-gaps/stored';
import {
  CHECK_BY_HAND,
  GAP_KIND_LABELS,
  gapKind,
  ownTitle,
  paymentWords,
  reasonWords,
  suggestedAction,
  titleOnlyWords,
} from '@cq/source-gaps/words';
import { formatDate, formatDays } from '../format';
import type { SourcePageRow, SourceSnapshotRow } from '../supabase/database';
import { listed } from '../tracking/overview';
import { shortUrl, type FixOfSource, type ReadPage, type RequestOfSource, type SiteOfAnswers } from './reads';

/*
 * "Pages that list rivals, not you" in words (step 12 sections 4.1 to 4.3 and 4.8; F5-05, F5-06,
 * F5-13, F5-14): pure functions over what the worker stored, so the screen and its tests agree. A claim
 * comes with its proof and its date, and what nobody could read or settle says so (SP-35).
 */

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${formatCount(count)} ${count === 1 ? one : many}`;

/** "9 answers, 6 prompts, 3 engines". */
export const citedWords = ({
  answers,
  prompt_ids,
  engines,
}: Pick<SourcePageRow, 'answers' | 'prompt_ids' | 'engines'>): string =>
  [plural(answers, 'answer'), plural(prompt_ids.length, 'prompt'), plural(engines.length, 'engine')].join(
    ', ',
  );

/** The model labels behind a count, by engine: "ChatGPT (gpt-6), Gemini (no model label disclosed)". */
export function modelsWords(basis: Pick<MetricBasis, 'model_labels'>): string {
  const labels = new Map<string, string[]>();
  for (const { engine, label } of basis.model_labels) {
    const name = ENGINE_LABELS[engine];
    labels.set(name, [...(labels.get(name) ?? []), ...(label === null ? [] : [label])]);
  }
  return listed(
    [...labels].map(
      ([engine, given]) => `${engine} (${given.length > 0 ? listed(given) : 'no model label disclosed'})`,
    ),
  );
}

/** What every count of the screen rests on (DR-02). */
export function basisLine({
  basis,
  window_from,
  window_to,
}: Pick<SourceSnapshotRow, 'basis' | 'window_from' | 'window_to'>): string {
  const models = modelsWords(basis);
  return `Counted from ${formatCount(basis.n_valid)} valid answers of ${formatCount(basis.n_requested)} to non-branded prompts, ${formatDays(window_from, window_to)}.${models === '' ? '' : ` ${models}.`}`;
}

// The cards -----------------------------------------------------------------------------------------

export interface FixPill {
  readonly id: string;
  /** "Fix: In progress". */
  readonly label: string;
}

export interface GapCard {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly address: string;
  /** "listicle", "review site", "community". */
  readonly kind: string;
  readonly state: 'gap' | 'not_sure' | 'not_checked';
  readonly citedIn: string;
  /** Whom it names; null when nobody could look. */
  readonly rivals: string | null;
  readonly names: 'No' | 'Not sure' | 'Not checked';
  /** The day it was read, or tried: "3 Dec 2026". */
  readonly checked: string;
  /** The passage that proves it, word for word. */
  readonly proof: string | null;
  /** Why it could not be read, or why nobody is sure. */
  readonly why: string | null;
  /** What else belongs beside the proof: only a title was read, or a place there may be paid for. */
  readonly notes: readonly string[];
  readonly suggested: string;
  readonly fix: FixPill | null;
  /** Whether "Create fix" is offered: not while a fix is under way for it. */
  readonly creates: boolean;
  readonly asked: Asked;
}

/** What became of the last request: it is still waiting, or could not be done, and why. */
export interface Asked {
  readonly waiting: boolean;
  readonly failure: string | null;
}

/** A failure is shown for two days, unless a check has worked since. */
const FAILURE_MS = 2 * 86_400_000;

/** What to say of the requests for a page, or for the client's own site, the newest first. */
export function askedOf(requests: readonly RequestOfSource[], checkedAt: string | null, now: Date): Asked {
  const [last] = requests;
  if (!last) return { waiting: false, failure: null };
  if (last.state === 'pending' || last.state === 'running') return { waiting: true, failure: null };
  const at = Date.parse(last.finished_at ?? last.created_at);
  const stands = now.getTime() - at < FAILURE_MS && !(checkedAt !== null && Date.parse(checkedAt) > at);
  return { waiting: false, failure: last.state === 'failed' && stands ? last.failure : null };
}

/** A request of the schedule's that failed is tried again by itself: only a person's says so (S12-23). */
const failedForNobody = ({ state, requested_by, fresh }: RequestOfSource): boolean =>
  state === 'failed' && requested_by === null && !fresh;

/** The fix to show beside a page or a finding: the one under way, else the last one won. */
export function fixPill(fixes: readonly FixOfSource[]): (FixPill & { readonly open: boolean }) | null {
  const fix = fixes.find(({ status }) => status !== 'won') ?? fixes[0];
  if (!fix) return null;
  return {
    id: fix.id,
    label: `Fix: ${FIX_STATUS_LABELS[fix.status]}`,
    open: fix.status !== 'won',
  };
}

/** Whether a fix still to be done has its brief: the next step for its page is to open it. */
const briefReady = (fixes: readonly FixOfSource[]): boolean =>
  fixes.some(({ status, brief_at }) => (status === 'todo' || status === 'in_progress') && brief_at !== null);

const NAMES = { gap: 'No', not_sure: 'Not sure', not_checked: 'Not checked' } as const;

function gapCard(page: ReadPage, { brand, software, fixes, requests, now }: GapContext): GapCard {
  const state =
    page.verdict === 'rivals_not_you' ? 'gap' : page.verdict === 'not_sure' ? 'not_sure' : 'not_checked';
  const named = readNamed(page.named).map((each) => each.name);
  const beside = state === 'not_checked' ? null : titleOnlyWords(page.page_kind);
  const own = fixes.filter((fix) => fix.source_page_id === page.id);
  const pill = fixPill(own);
  return {
    id: page.id,
    title: page.title === null ? shortUrl(page.url) : ownTitle(page.title, page.site),
    url: page.url,
    address: shortUrl(page.url),
    kind: GAP_KIND_LABELS[gapKind(page)],
    state,
    citedIn: citedWords(page),
    rivals: state === 'not_checked' ? null : named.length > 0 ? named.join(', ') : 'None found',
    names: NAMES[state],
    checked: page.checked_at === null ? METRIC_STATE_LABELS.not_checked : formatDate(page.checked_at),
    proof: page.snippet,
    why: state === 'gap' ? null : reasonWords(page.reason, brand),
    notes: [
      ...(beside === null ? [] : [beside]),
      ...(page.payment_note === null ? [] : [paymentWords(page.payment_note)]),
    ],
    suggested:
      state === 'gap'
        ? `${suggestedAction(page, software)}${briefReady(own) ? '; brief ready' : ''}`
        : state === 'not_sure'
          ? `${CHECK_BY_HAND}: mark it if it names ${brand}, or create a fix if it does not`
          : `${CHECK_BY_HAND}, and mark it if it names ${brand}`,
    fix: pill,
    creates: !(pill?.open ?? false),
    asked: askedOf(
      requests.filter((request) => request.page_id === page.id && !failedForNobody(request)),
      page.checked_at,
      now,
    ),
  };
}

export interface ResolvedGap {
  readonly id: string;
  readonly title: string;
  readonly site: string;
  readonly url: string;
  /** "Names Corvana since 14 Oct 2026 · fix confirmed as won on 13 Nov 2026". */
  readonly when: string;
  /** A person's word, which can be taken back (S12-10). */
  readonly marked: boolean;
  readonly fix: FixPill | null;
}

export interface GapContext {
  /** The client's name as a sentence uses it. */
  readonly brand: string;
  readonly software: boolean;
  readonly fixes: readonly FixOfSource[];
  readonly requests: readonly RequestOfSource[];
  readonly now: Date;
}

export interface GapsView {
  /** The strongest gaps, with what could not be checked where its score puts it (S12-03). */
  readonly shown: readonly GapCard[];
  readonly archived: readonly GapCard[];
  readonly gaps: number;
  readonly resolved: readonly ResolvedGap[];
  readonly coverage: Coverage;
}

/** Coverage of cited pages, beside the gap table (F5-13). */
export interface Coverage {
  /** "22.9%", or "Not checked" before any page is decided. */
  readonly value: string;
  readonly basis: string;
  readonly notChecked: number;
  readonly notSure: number;
}

export function gapsView(pages: readonly ReadPage[], context: GapContext): GapsView {
  const { brand, fixes } = context;
  const cited = pages.filter((page) => page.answers > 0);
  const listedPages = cited.filter(({ verdict }) =>
    ['rivals_not_you', 'not_sure', 'not_checked'].includes(verdict ?? ''),
  );
  const ranked = rankGaps(listedPages, (page) => page.verdict === 'rivals_not_you');
  const coverage = pageCoverage(cited.map((page) => page.verdict));
  const count = (verdict: string) => cited.filter((page) => page.verdict === verdict).length;
  return {
    shown: ranked.shown.map((page) => gapCard(page, context)),
    archived: ranked.archived.map((page) => gapCard(page, context)),
    gaps: count('rivals_not_you'),
    resolved: resolvedGaps(pages, brand, fixes),
    coverage: {
      value: coverage.value === null ? METRIC_STATE_LABELS.not_checked : formatPercent(coverage.value),
      basis:
        coverage.value === null
          ? 'No cited page has been read yet'
          : `${formatCount(coverage.numerator ?? 0)} of ${plural(coverage.denominator ?? 0, 'checked page')} ${coverage.denominator === 1 ? 'names' : 'name'} ${brand}`,
      notChecked: count('not_checked'),
      notSure: count('not_sure'),
    },
  };
}

/** The gaps that closed, and the pages a person said name the client, the newest first. */
function resolvedGaps(
  pages: readonly ReadPage[],
  brand: string,
  fixes: readonly FixOfSource[],
): ResolvedGap[] {
  return pages
    .flatMap((page) => {
      const since = page.resolved_at ?? page.names_us_at;
      return page.verdict === 'names_you' && since !== null ? [{ page, since }] : [];
    })
    .sort((a, b) => b.since.localeCompare(a.since) || a.page.id.localeCompare(b.page.id))
    .map(({ page, since }) => {
      const marked = page.names_us_at !== null;
      const own = fixes.filter((fix) => fix.source_page_id === page.id);
      const won = own.find((fix) => fix.won_at !== null);
      return {
        id: page.id,
        title: page.title === null ? shortUrl(page.url) : ownTitle(page.title, page.site),
        site: page.site,
        url: page.url,
        when: [
          marked
            ? `Marked as naming ${brand} on ${formatDate(since)}`
            : `Names ${brand} since ${formatDate(since)}`,
          ...(won?.won_at ? [`fix confirmed as won on ${formatDate(won.won_at)}`] : []),
        ].join(' · '),
        marked,
        fix: fixPill(own),
      };
    });
}

/**
 * The pages on Missing sites nobody has read yet: they may be gaps too, so the list says how many are
 * still to come (SP-35).
 */
export function pagesToCome(
  unread: readonly Pick<SourcePageRow, 'site'>[],
  sites: readonly Pick<SiteOfAnswers, 'site' | 'answers' | 'naming'>[],
): number {
  const missing = new Set(
    sites.filter((site) => siteLabelOf(site.answers, site.naming) === 'missing').map((site) => site.site),
  );
  return unread.filter((page) => missing.has(page.site)).length;
}
