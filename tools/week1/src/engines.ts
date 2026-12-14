import type { Engine } from '@cq/core';

/** DataForSEO's queues: the standard queue (priority 1), the priority queue (priority 2) and Live mode. */
export type Queue = 'standard' | 'priority' | 'live';

export interface EngineEndpoints {
  readonly post: string;
  readonly get: (taskId: string) => string;
  readonly live: string;
  /** The free list of languages the engine accepts (`language_name`, `language_code`). */
  readonly languages: string;
  /** Fields every request for this engine carries, as in `run_test.py`. */
  readonly extra: Readonly<Record<string, unknown>>;
  /** The Google engines accept `device`; the LLM scrapers document no device setting. */
  readonly acceptsDevice: boolean;
}

export const ENDPOINTS: Readonly<Record<Engine, EngineEndpoints>> = {
  chatgpt: {
    post: '/v3/ai_optimization/chat_gpt/llm_scraper/task_post',
    get: (id) => `/v3/ai_optimization/chat_gpt/llm_scraper/task_get/advanced/${encodeURIComponent(id)}`,
    live: '/v3/ai_optimization/chat_gpt/llm_scraper/live/advanced',
    languages: '/v3/ai_optimization/chat_gpt/llm_scraper/languages',
    extra: { force_web_search: true },
    acceptsDevice: false,
  },
  gemini: {
    post: '/v3/ai_optimization/gemini/llm_scraper/task_post',
    get: (id) => `/v3/ai_optimization/gemini/llm_scraper/task_get/advanced/${encodeURIComponent(id)}`,
    live: '/v3/ai_optimization/gemini/llm_scraper/live/advanced',
    languages: '/v3/ai_optimization/gemini/llm_scraper/languages',
    extra: {},
    acceptsDevice: false,
  },
  ai_overview: {
    post: '/v3/serp/google/organic/task_post',
    get: (id) => `/v3/serp/google/organic/task_get/advanced/${encodeURIComponent(id)}`,
    live: '/v3/serp/google/organic/live/advanced',
    languages: '/v3/serp/google/languages',
    extra: { load_async_ai_overview: true, depth: 10 },
    acceptsDevice: true,
  },
  ai_mode: {
    post: '/v3/serp/google/ai_mode/task_post',
    get: (id) => `/v3/serp/google/ai_mode/task_get/advanced/${encodeURIComponent(id)}`,
    live: '/v3/serp/google/ai_mode/live/advanced',
    languages: '/v3/serp/google/ai_mode/languages',
    extra: {},
    acceptsDevice: true,
  },
};

/**
 * Price of one task in hundredths of a cent ($0.0001), so estimates add up exactly. From
 * DataForSEO's pricing pages (December 2026): LLM scrapers and AI Mode $0.0012 standard, $0.0024
 * priority, $0.004 Live; Google Organic $0.0006, $0.0012 and $0.002, doubled by the asynchronous
 * AI Overview the AI Overview engine loads. Fetching results is free.
 */
export const PRICE_UNITS: Readonly<Record<Queue, Readonly<Record<Engine, number>>>> = {
  standard: { chatgpt: 12, gemini: 12, ai_overview: 12, ai_mode: 12 },
  priority: { chatgpt: 24, gemini: 24, ai_overview: 24, ai_mode: 24 },
  live: { chatgpt: 40, gemini: 40, ai_overview: 40, ai_mode: 40 },
};

/** Dollars from hundredths of a cent, for display: 7200 -> "$0.72". */
export function dollars(units: number): string {
  const cents = units / 100;
  return `$${(cents / 100).toFixed(units % 100 === 0 ? 2 : 4)}`;
}

/** DataForSEO accepts at most 100 tasks in one task_post call. */
export const POST_BATCH = 100;

/** task_get answers these while a task is still queued or running: "Task Handed", "Task In Queue". */
export const PENDING_CODES: ReadonlySet<number> = new Set([40601, 40602]);
export const TASK_CREATED = 20100;
export const OK = 20000;
