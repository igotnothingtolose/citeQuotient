import type { AnswerStatus, CitationKind } from '../answers';
import { readsLikeListicle, type CitationClass, type SourceSubtype } from '../citations';
import type {
  ExtractionStatus,
  Sentiment,
  StoredBrand,
  StoredCitation,
  StoredNewBrand,
  StoredReviewItem,
} from '../extraction';
import type { Engine } from '../scope';
import { EMPTY_BASIS, type MetricBasis, type MetricState, type ModelLabel } from './value';

/*
 * What the metric layer reads: one record per requested answer (section 4.2's unit: one prompt, on
 * one engine, in one run, on one date), built from an answer and its extraction for one project.
 * A run that never came back is still a record, with status "missing", so coverage can count it.
 */

/** client: the project's own brand; rival: a tracked rival; unknown: a brand the project does not track. */
export type BrandRole = 'client' | 'rival' | 'unknown';

/** One brand an answer names, once per answer however often it is repeated. */
export interface MetricBrand {
  /** The tracked brand's id, or `name:<name in lower case>` for a brand the project does not track. */
  readonly key: string;
  readonly brand_id: string | null;
  readonly name: string;
  readonly role: BrandRole;
  /** 1-based rank of its first mention by character offset, among every brand the answer names (F3-11). */
  readonly position: number;
  /** Null where no sentiment was checked (the LLM failed, was unavailable, or had none). */
  readonly sentiment: Sentiment | null;
  /** Up to three phrases the answer uses about the brand, word for word (F2-13, SP-20). */
  readonly phrases?: readonly string[];
}

/** One cited source of an answer, classed for the project (step 05). */
export interface MetricCitation {
  readonly kind: CitationKind;
  readonly class: CitationClass;
  readonly subtype: SourceSubtype | null;
  /** What "a domain counted once per answer" counts: the site of a website, `profile:<name>` for a business profile. */
  readonly site: string;
  readonly brand_id: string | null;
  /** A ranked list ("10 best CRMs") on a site no list names: one of F4's source types (S11-04). */
  readonly listicle?: boolean;
}

/** A name for the new-brand queue (F4-07), once per answer. */
export interface MetricNewBrand {
  /** As `brandKey` gives an untracked brand: the name in lower case, its spaces collapsed. */
  readonly key: string;
  readonly name: string;
  readonly seen_by: StoredNewBrand['seen_by'];
  /** The tracked brand its answers count for today, because the name contains one of that brand's. */
  readonly counts_for: string | null;
}

/** A name that may be a tracked brand's and counts for none until a person decides (F4-12, S05-03). */
export interface MetricReviewItem {
  /** As `brandKey` gives an untracked brand. */
  readonly key: string;
  readonly name: string;
  readonly brand_id: string;
  /** None of its context words stands near it, or two brands go by it. */
  readonly reason: StoredReviewItem['reason'];
}

/** Requested, but no answer came back (refused, never returned, or the check closed without it). */
export const MISSING = 'missing';

export interface MetricAnswer {
  /** The prompt the answer belongs to; history across prompt versions is the caller's choice. */
  readonly prompt_id: string;
  readonly engine: Engine;
  /** 1-based run index within its check. */
  readonly run: number;
  readonly status: AnswerStatus | typeof MISSING;
  /** The extraction for this project; "missing" until the extract job has run. */
  readonly extraction: ExtractionStatus | typeof MISSING;
  readonly model_label: string | null;
  readonly brands: readonly MetricBrand[];
  readonly citations: readonly MetricCitation[];
  /** The names it uses that match no tracked brand's (step 11's queue). */
  readonly new_brands?: readonly MetricNewBrand[];
  /** The names in it that wait for a person. */
  readonly review?: readonly MetricReviewItem[];
}

/** A brand's key: its id when tracked, else its name in lower case with spaces collapsed. */
export function brandKey(brandId: string | null, name: string): string {
  return brandId ?? `name:${name.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

/** What a citation counts as for "each domain once per answer": its site, or the profile's name. */
export function citationSite(citation: StoredCitation): string {
  if (citation.kind === 'business_profile')
    return `profile:${(citation.title ?? '').trim().toLowerCase().replace(/\s+/g, ' ')}`;
  return citation.site ?? citation.host ?? citation.url ?? `citation:${citation.position}`;
}

/** One requested run of a check as the database holds it, with the project's extraction of its answer. */
export interface StoredRun {
  readonly prompt_id: string;
  readonly engine: Engine;
  readonly run: number;
  /** Null when no answer came back for the run. */
  readonly status: AnswerStatus | null;
  readonly model_label: string | null;
  /** Null until the extract job has run for this project. */
  readonly extraction: {
    readonly status: ExtractionStatus;
    readonly brands: readonly StoredBrand[];
    readonly citations: readonly StoredCitation[];
    readonly new_brands?: readonly StoredNewBrand[];
    readonly review?: readonly StoredReviewItem[];
  } | null;
}

/**
 * The metric layer's record of a stored run: brands once each, in order of first mention, and the
 * citations with the site each counts as. The Google engines disclose no model (S04-01): an empty
 * label reads as none.
 */
export function metricAnswerOf(run: StoredRun): MetricAnswer {
  const extraction = run.extraction;
  return {
    prompt_id: run.prompt_id,
    engine: run.engine,
    run: run.run,
    status: run.status ?? MISSING,
    extraction: extraction?.status ?? MISSING,
    model_label: run.model_label === null || run.model_label.trim() === '' ? null : run.model_label,
    brands: (extraction?.brands ?? []).map((brand) => ({
      key: brandKey(brand.brand_id, brand.name),
      brand_id: brand.brand_id,
      name: brand.name,
      role: brand.role,
      position: brand.position,
      sentiment: brand.sentiment,
      phrases: brand.phrases ?? [],
    })),
    citations: (extraction?.citations ?? []).map((citation) => ({
      kind: citation.kind,
      class: citation.class,
      subtype: citation.subtype,
      site: citationSite(citation),
      brand_id: citation.brand_id,
      listicle:
        citation.kind === 'website' &&
        citation.class === 'third_party' &&
        citation.subtype === null &&
        readsLikeListicle(citation.title, citation.url),
    })),
    new_brands: (extraction?.new_brands ?? []).map((brand) => ({
      key: brandKey(null, brand.name),
      name: brand.name,
      seen_by: brand.seen_by,
      counts_for: brand.counts_for ?? null,
    })),
    review: (extraction?.review ?? []).map((item) => ({
      key: brandKey(null, item.alias),
      name: item.alias,
      brand_id: item.brand_id,
      reason: item.reason,
    })),
  };
}

/** The engine returned something: an answer, or a clear "no answer" or "no AI Overview". */
export const isReturned = (answer: MetricAnswer): boolean =>
  answer.status === 'ok' || answer.status === 'no_answer' || answer.status === 'no_ai_overview';

/**
 * Valid (section 4.2): the engine returned an answer and it has been extracted. "No answer" and
 * "no AI Overview" leave every denominator; answers waiting for their LLM pass are left out until
 * it lands (step 05 hand-off); answers extracted without the LLM count, with a note.
 */
export const isValid = (answer: MetricAnswer): boolean =>
  answer.status === 'ok' &&
  (answer.extraction === 'complete' ||
    answer.extraction === 'llm_failed' ||
    answer.extraction === 'llm_unavailable');

/** Returned, but its extraction has not finished yet. */
export const isPending = (answer: MetricAnswer): boolean =>
  answer.status === 'ok' && (answer.extraction === 'pending_llm' || answer.extraction === MISSING);

/** The brands of one answer, each counted once (by key, keeping its first position). */
export function brandsOnce(answer: MetricAnswer): MetricBrand[] {
  const seen = new Map<string, MetricBrand>();
  for (const brand of answer.brands) {
    const known = seen.get(brand.key);
    if (!known || brand.position < known.position) seen.set(brand.key, brand);
  }
  return [...seen.values()];
}

export const namedIn = (answer: MetricAnswer, key: string): MetricBrand | undefined =>
  brandsOnce(answer).find((brand) => brand.key === key);

const compareLabels = (a: ModelLabel, b: ModelLabel): number =>
  a.engine.localeCompare(b.engine) || (a.label ?? '').localeCompare(b.label ?? '');

/** The model labels behind a set of answers, one entry per engine and label (SP-36). */
export function modelLabelsOf(answers: readonly MetricAnswer[]): ModelLabel[] {
  const seen = new Map<string, ModelLabel>();
  for (const answer of answers) {
    if (!isValid(answer)) continue;
    seen.set(`${answer.engine}\u0000${answer.model_label ?? ''}`, {
      engine: answer.engine,
      label: answer.model_label,
    });
  }
  return [...seen.values()].sort(compareLabels);
}

/** What every metric of these answers is based on. */
export function basisOf(answers: readonly MetricAnswer[]): MetricBasis {
  if (answers.length === 0) return EMPTY_BASIS;
  const valid = answers.filter(isValid);
  return {
    runs: new Set(valid.map((answer) => answer.run)).size,
    n_valid: valid.length,
    n_requested: answers.length,
    coverage: answers.filter(isReturned).length / answers.length,
    model_labels: modelLabelsOf(valid),
    llm_failed: valid.filter((answer) => answer.extraction === 'llm_failed').length,
    llm_unavailable: valid.filter((answer) => answer.extraction === 'llm_unavailable').length,
    pending: answers.filter(isPending).length,
  };
}

/**
 * The basis of sets of answers that share none, taken together, such as a matrix's cells (DR-02).
 * `runs` is the most any of them has.
 */
export function mergedBasis(bases: readonly MetricBasis[]): MetricBasis {
  const sum = (count: (basis: MetricBasis) => number) =>
    bases.reduce((total, basis) => total + count(basis), 0);
  const requested = sum((basis) => basis.n_requested);
  const labels = new Map(
    bases.flatMap((basis) =>
      basis.model_labels.map((entry) => [`${entry.engine}\u0000${entry.label ?? ''}`, entry] as const),
    ),
  );
  return {
    runs: Math.max(0, ...bases.map((basis) => basis.runs)),
    n_valid: sum((basis) => basis.n_valid),
    n_requested: requested,
    coverage: requested === 0 ? null : sum((basis) => (basis.coverage ?? 0) * basis.n_requested) / requested,
    model_labels: [...labels.values()].sort(compareLabels),
    llm_failed: sum((basis) => basis.llm_failed),
    llm_unavailable: sum((basis) => basis.llm_unavailable),
    pending: sum((basis) => basis.pending),
  };
}

/** Fewer valid runs than this gives "not enough runs" instead of a number (F2-20). */
export const MIN_VALID_RUNS = 2;

/**
 * The state of a set of answers before any metric is computed (SP-35, F2-20), or null when it
 * can carry a value: nothing came back or nothing is extracted yet → not checked; only "no answer"
 * or "no AI Overview" → that state; fewer than 2 runs with a valid answer → not enough runs.
 */
export function answersState(answers: readonly MetricAnswer[]): MetricState | null {
  const valid = answers.filter(isValid);
  if (new Set(valid.map((answer) => answer.run)).size >= MIN_VALID_RUNS) return null;
  if (valid.length === 0) {
    const noAnswer = answers.filter((answer) => answer.status === 'no_answer').length;
    const noOverview = answers.filter((answer) => answer.status === 'no_ai_overview').length;
    if (answers.some(isPending) || noAnswer + noOverview === 0) return 'not_checked';
    if (noAnswer + noOverview === answers.filter(isReturned).length)
      return noOverview > noAnswer ? 'no_ai_overview' : 'no_answer';
  }
  if (
    answers.some(isPending) &&
    new Set([...valid, ...answers.filter(isPending)].map((a) => a.run)).size >= 2
  )
    return 'not_checked';
  return 'not_enough_runs';
}
