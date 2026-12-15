/** How an answer presents a brand (SP-20). */
export const SENTIMENTS = ['positive', 'neutral', 'negative'] as const;
export type Sentiment = (typeof SENTIMENTS)[number];

/** The fields of a client's facts sheet that answers are checked against (`facts.field`). */
export const FACT_FIELDS = ['price', 'plan', 'location', 'service', 'founding_year', 'other'] as const;
export type FactField = (typeof FACT_FIELDS)[number];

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
