import type { AnswerStatus, CitationKind, Device, Engine, Provider } from '@cq/core';

export {
  ANSWER_STATUSES,
  CITATION_KINDS,
  DEVICES,
  PROVIDER_QUEUES,
  PROVIDERS,
  type AnswerStatus,
  type CitationKind,
  type Device,
  type Provider,
  type ProviderQueue,
} from '@cq/core';

/**
 * The common answer record (step 04 section 4.2, SP-13). Every engine's adapter turns a raw
 * provider response into this one shape, so extraction, metrics, evidence and reports all read
 * the same fields whatever engine or provider the answer came from (SP-17).
 */

export interface Citation {
  readonly url: string | null;
  /** Lower case, without a leading `www.`; null for a business profile without a link. */
  readonly domain: string | null;
  readonly title: string | null;
  readonly kind: CitationKind;
  /** 1-based order in which the answer lists the citation, after duplicates are dropped. */
  readonly position: number;
}

/** A brand ChatGPT itself names in the answer, with its category (local_business, software ...). */
export interface ProviderBrandEntity {
  readonly title: string;
  readonly category: string | null;
}

/** A business ChatGPT shows in a local-business list. */
export interface LocalBusiness {
  readonly title: string;
  readonly domain: string | null;
  readonly url: string | null;
  readonly address: string | null;
  readonly phone: string | null;
  readonly rating: number | null;
  readonly reviews_count: number | null;
}

/** One question to one engine, as it is asked: the parts of the cache key except the hour. */
export interface AnswerRequest {
  readonly engine: Engine;
  /** The exact prompt text; leading and trailing spaces are trimmed before it is sent or keyed. */
  readonly prompt_text: string;
  /** DataForSEO location code: country level only (SC-03, SC-04). */
  readonly location_code: number;
  /** DataForSEO language code (see `providerLanguageCode`). */
  readonly language_code: string;
  readonly device: Device;
}

/**
 * The answer record an adapter writes from one raw response. The pipeline adds the ids, the cache
 * key, the run index, the raw file's key and size, and the cost.
 */
export interface ParsedAnswer {
  readonly provider: Provider;
  readonly engine: Engine;
  /** The model the provider reports, such as "gpt-6"; null when it reports none (both Google engines). */
  readonly model_label: string | null;
  readonly location_code: number | null;
  readonly language_code: string | null;
  readonly device: string | null;
  /** When the engine answered, as an ISO time in UTC; null if the response does not say. */
  readonly captured_at: string | null;
  readonly prompt_text: string | null;
  readonly status: AnswerStatus;
  /** The provider's status code and message for the task, kept for the evidence view and support. */
  readonly status_code: number | null;
  readonly status_message: string | null;
  readonly markdown: string;
  readonly citations: readonly Citation[];
  /** The searches ChatGPT ran to answer (ChatGPT only; empty for the other engines). */
  readonly fanout_queries: readonly string[];
  /** ChatGPT's own brand list (ChatGPT only). Brand positions per project come from step 05. */
  readonly provider_brand_entities: readonly ProviderBrandEntity[];
  /** Businesses in ChatGPT's local-business lists (ChatGPT only). */
  readonly local_businesses: readonly LocalBusiness[];
  /** Domains ChatGPT searched, cited or not (ChatGPT only), as `run_test.py` reads them. */
  readonly searched_domains: readonly string[];
  /** The provider's link to the same question in the engine (ChatGPT and the Google engines). */
  readonly check_url: string | null;
}
