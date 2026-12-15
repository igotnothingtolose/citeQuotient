/**
 * The vocabulary of the common answer record (step 04 section 4.2, SP-13), shared by the
 * adapters, the database schema and every screen that shows an answer.
 */

/** Answer providers. A second provider for one engine is one more adapter (SP-17). */
export const PROVIDERS = ['dataforseo'] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * What came back. `no_answer`, `no_ai_overview` and `error` are visible states, never zeros (SP-35):
 * - `ok`: an answer with text;
 * - `no_answer`: the engine answered nothing (DataForSEO 40102, or an empty answer);
 * - `no_ai_overview`: Google showed no AI Overview for the search (AI Overviews only);
 * - `error`: the task failed and will not be retried.
 */
export const ANSWER_STATUSES = ['ok', 'no_answer', 'no_ai_overview', 'error'] as const;
export type AnswerStatus = (typeof ANSWER_STATUSES)[number];

/** A cited website, or a Google Business Profile (a google.com reference with a business name). */
export const CITATION_KINDS = ['website', 'business_profile'] as const;
export type CitationKind = (typeof CITATION_KINDS)[number];

/** DataForSEO's queues: standard (priority 1) for tracking, priority (2) for audits, Live for stragglers. */
export const PROVIDER_QUEUES = ['standard', 'priority', 'live'] as const;
export type ProviderQueue = (typeof PROVIDER_QUEUES)[number];

/** Desktop at launch (decision D6); the mobile test may add mobile later. */
export const DEVICES = ['desktop', 'mobile'] as const;
export type Device = (typeof DEVICES)[number];
