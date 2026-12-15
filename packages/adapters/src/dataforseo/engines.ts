import type { Engine, Language } from '@cq/core';
import type { ProviderQueue } from '../types';

/**
 * DataForSEO's endpoints for the four engines (step 04 section 4.1), as `run_test.py` and step
 * 02's `tools/week1` call them.
 */
export interface EngineEndpoints {
  /** The API section, which also names the account error log: `/v3/{api}/errors`. */
  readonly api: 'ai_optimization' | 'serp';
  readonly post: string;
  readonly get: (providerTaskId: string) => string;
  readonly live: string;
  /** Fields every request for this engine carries. */
  readonly extra: Readonly<Record<string, unknown>>;
  /** The Google engines accept `device`; the LLM scrapers document no device setting. */
  readonly acceptsDevice: boolean;
}

export const ENDPOINTS: Readonly<Record<Engine, EngineEndpoints>> = {
  chatgpt: {
    api: 'ai_optimization',
    post: '/v3/ai_optimization/chat_gpt/llm_scraper/task_post',
    get: (id) => `/v3/ai_optimization/chat_gpt/llm_scraper/task_get/advanced/${encodeURIComponent(id)}`,
    live: '/v3/ai_optimization/chat_gpt/llm_scraper/live/advanced',
    extra: { force_web_search: true },
    acceptsDevice: false,
  },
  gemini: {
    api: 'ai_optimization',
    post: '/v3/ai_optimization/gemini/llm_scraper/task_post',
    get: (id) => `/v3/ai_optimization/gemini/llm_scraper/task_get/advanced/${encodeURIComponent(id)}`,
    live: '/v3/ai_optimization/gemini/llm_scraper/live/advanced',
    extra: {},
    acceptsDevice: false,
  },
  ai_overview: {
    api: 'serp',
    post: '/v3/serp/google/organic/task_post',
    get: (id) => `/v3/serp/google/organic/task_get/advanced/${encodeURIComponent(id)}`,
    live: '/v3/serp/google/organic/live/advanced',
    extra: { load_async_ai_overview: true, depth: 10 },
    acceptsDevice: true,
  },
  ai_mode: {
    api: 'serp',
    post: '/v3/serp/google/ai_mode/task_post',
    get: (id) => `/v3/serp/google/ai_mode/task_get/advanced/${encodeURIComponent(id)}`,
    live: '/v3/serp/google/ai_mode/live/advanced',
    extra: {},
    acceptsDevice: true,
  },
};

/** The two API sections our engines use, each with its own error log. */
export const ERROR_LOG_APIS = ['ai_optimization', 'serp'] as const;
export type ErrorLogApi = (typeof ERROR_LOG_APIS)[number];

/** DataForSEO's `priority` field: 1 normal (tracking), 2 high (audits, at double the price). */
export const PRIORITY: Readonly<Record<Exclude<ProviderQueue, 'live'>, 1 | 2>> = {
  standard: 1,
  priority: 2,
};

/**
 * The price of one task in millionths of a dollar (decision S04-02): LLM scrapers and AI Mode
 * $0.0012 standard, $0.0024 priority, $0.004 Live; AI Overviews is Organic SERP's $0.0006 doubled
 * by `load_async_ai_overview`, billed even when no AI Overview appears. Used for estimates; the
 * cost recorded on a task is the one DataForSEO returns.
 */
export const PRICE_MICROS: Readonly<Record<ProviderQueue, Readonly<Record<Engine, number>>>> = {
  standard: { chatgpt: 1200, gemini: 1200, ai_overview: 1200, ai_mode: 1200 },
  priority: { chatgpt: 2400, gemini: 2400, ai_overview: 2400, ai_mode: 2400 },
  live: { chatgpt: 4000, gemini: 4000, ai_overview: 4000, ai_mode: 4000 },
};

/**
 * Content Parsing, the page fetcher's fallback (step 04 section 4.10, SP-26): $0.00015 a page,
 * $0.0015 with JavaScript, in millionths of a dollar. The cost recorded is the one DataForSEO
 * returns; these list prices stand in only when a response carries none.
 */
export const CONTENT_PARSING_MICROS = { plain: 150, javascript: 1500 } as const;

/** DataForSEO accepts at most 100 tasks in one task_post call (SP-10). */
export const POST_BATCH = 100;

/**
 * The language code each prompt language is sent with. Hindi and Hinglish go out with `en`, as
 * in the stored test, until the founders decide D13 after step 02's Hindi-code test; the engines
 * already answer Hindi prompts in Devanagari with `en` (docs/data/week1-report.md section 3).
 */
export const PROVIDER_LANGUAGE_CODES: Readonly<Record<Language, string>> = {
  en: 'en',
  hi: 'en',
  hinglish: 'en',
};

export function providerLanguageCode(language: Language): string {
  return PROVIDER_LANGUAGE_CODES[language];
}

/** Dollars from millionths of a dollar (1200 -> "$0.0012"); one formatter, in the metric layer (SP-34). */
export { formatMicros } from '@cq/core';

/** Millionths of a dollar from a dollar amount DataForSEO returns (a JSON number such as 0.0012). */
export function microsFromDollars(dollars: unknown): number {
  if (typeof dollars !== 'number' || !Number.isFinite(dollars) || dollars < 0) return 0;
  return Math.round(dollars * 1_000_000);
}
