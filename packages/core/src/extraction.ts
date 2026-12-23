import type { CitationKind } from './answers';
import type { CitationClass, SourceSubtype } from './citations';
import type { Engine } from './scope';

/** How an answer presents a brand (SP-20). */
export const SENTIMENTS = ['positive', 'neutral', 'negative'] as const;
export type Sentiment = (typeof SENTIMENTS)[number];

/** The fields of a client's facts sheet that answers are checked against (`facts.field`). */
export const FACT_FIELDS = ['price', 'plan', 'location', 'service', 'founding_year', 'other'] as const;
export type FactField = (typeof FACT_FIELDS)[number];

/** What each field is called on the facts sheet (step 07, F8-05). */
export const FACT_FIELD_LABELS: Readonly<Record<FactField, string>> = {
  price: 'Price',
  plan: 'Plan',
  location: 'Location',
  service: 'Service',
  founding_year: 'Founded',
  other: 'Other',
};

/**
 * Where an answer's extraction stands (step 05 section 4.4):
 * `pending_llm` while a weekly answer waits for its batch (the row holds the alias stage only and
 * no metric reads it), `complete` once the LLM pass ran or was rightly skipped (SP-23),
 * `llm_failed` after two invalid model outputs (alias-only result, labelled "LLM failed"), and
 * `llm_unavailable` when no model is configured (alias-only result, labelled as such).
 */
export const EXTRACTION_STATUSES = ['pending_llm', 'complete', 'llm_failed', 'llm_unavailable'] as const;
export type ExtractionStatus = (typeof EXTRACTION_STATUSES)[number];

/** How an LLM call was made: in real time (daily prompts, audits) or through a batch (weekly checks, F2-19). */
export const LLM_TIMINGS = ['realtime', 'batch'] as const;
export type LlmTiming = (typeof LLM_TIMINGS)[number];

/** The providers behind the extraction model interface (SP-24). */
export const LLM_PROVIDERS = ['anthropic', 'google'] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];

/**
 * The accuracy bars extraction must pass per engine before its numbers reach a customer (step 05
 * section 4.7, Gate 1): brand precision and recall on the 360 labelled answers (SP-21), and
 * sentiment agreement with the founders' labels (SP-22). Hindi and Hinglish are reported
 * separately. An engine below a brand bar falls under decision D8; one below the sentiment bar
 * keeps its phrases and holds its labels (SP-22).
 */
export const EXTRACTION_GATES = {
  brandPrecision: 0.95,
  brandRecall: 0.9,
  sentimentAgreement: 0.8,
} as const;

/** Where an engine stands against the sentiment gate (`sentimentAgreement`). */
export type GateResult = 'passed' | 'failed' | 'not_checked';

/**
 * Each engine against step 05's sentiment gate, from `docs/data/extraction-accuracy.md` (F2-13):
 * an engine that failed it shows its phrases without sentiment labels. Every engine reads "not
 * checked" until the founders' model test runs (S05-04); labels show meanwhile, as step 05 left them.
 */
export const SENTIMENT_GATE: Readonly<Record<Engine, GateResult>> = {
  chatgpt: 'not_checked',
  gemini: 'not_checked',
  ai_overview: 'not_checked',
  ai_mode: 'not_checked',
};

/** What the extraction model may cost per answer, in millionths of a US dollar ($0.0005, SP-24). */
export const EXTRACTION_BUDGET_MICROS = 500;

// The extraction as the `extractions` row stores it --------------------------------------------
// JSON in snake_case, like every other column, so a row read through the Data API (screens, step 06)
// has the same shape as the one the extract worker wrote. Offsets count UTF-16 code units of the
// answer's markdown, as JavaScript strings do.

/** One place an answer names a brand. */
export interface StoredSpan {
  /** The alias that matched, or the name as the LLM gave it. */
  readonly alias: string;
  readonly start: number;
  readonly end: number;
}

/** A brand the answer names, in order of first mention (F3-11). */
export interface StoredBrand {
  /** 1-based rank among every brand the answer names, unknown brands included. */
  readonly position: number;
  /** The tracked brand; null for a brand the project does not track. */
  readonly brand_id: string | null;
  readonly name: string;
  readonly role: 'client' | 'rival' | 'unknown';
  readonly first_offset: number;
  readonly mention_count: number;
  readonly spans: readonly StoredSpan[];
  /** Null when not checked: no LLM result, or the LLM did not describe the brand (SP-35). */
  readonly sentiment: Sentiment | null;
  /** Up to three phrases, word for word from the answer (SP-20). */
  readonly phrases: readonly string[];
  /** Which stage found it; `chatgpt` for a brand of ChatGPT's own list in an answer the LLM skips (SP-23). */
  readonly found_by: 'alias' | 'llm' | 'both' | 'chatgpt';
}

/** A doubtful alias match waiting for a person; never in metrics. */
export interface StoredReviewItem extends StoredSpan {
  readonly brand_id: string;
  readonly reason: 'no_context_word' | 'shared_alias';
}

/** A brand for step 11's new-brand queue (F4-11). */
export interface StoredNewBrand {
  readonly name: string;
  readonly first_offset: number | null;
  readonly seen_by: readonly ('llm' | 'chatgpt')[];
  /**
   * The tracked brand this answer counts for, because the name contains one of that brand's: "PipeLoop
   * CRM" counts for PipeLoop until a person decides (F4-12). Null, or absent on rows from before step
   * 11, for a name that matches no tracked brand's.
   */
  readonly counts_for?: string | null;
}

/** A statement about the client checked against its facts sheet; `contradicts` is a wrong fact. */
export interface StoredClaim {
  readonly fact_field: FactField;
  readonly claimed_value: string;
  readonly contradicts: boolean;
  /** The sentence, word for word from the answer. */
  readonly quote: string;
}

/** Which rule classified a citation (section 4.3). */
export type ClassifiedBy =
  | 'label'
  | 'own_domain'
  | 'rival_domain'
  | 'community_list'
  | 'profile'
  | 'source_list'
  | 'learned'
  | 'default';

/** One citation of the answer, classified for the project (F3-05). */
export interface StoredCitation {
  readonly position: number;
  readonly kind: CitationKind;
  readonly title: string | null;
  /** The cleaned URL: tracking parameters and redirect wrappers removed. */
  readonly url: string | null;
  /** The URL as the engine gave it, when cleaning changed it. */
  readonly source_url: string | null;
  readonly host: string | null;
  readonly site: string | null;
  readonly class: CitationClass;
  readonly brand_id: string | null;
  readonly subtype: SourceSubtype | null;
  readonly by: ClassifiedBy;
  /** A business profile that may be one of these brands, waiting for review. */
  readonly review_brand_ids: readonly string[] | null;
}

/** A cited website, once per host, class and brand however many of its URLs the answer cites (F3-06). */
export interface StoredDomain {
  readonly host: string;
  readonly site: string;
  readonly class: CitationClass;
  readonly brand_id: string | null;
  readonly subtype: SourceSubtype | null;
  readonly urls: number;
}
