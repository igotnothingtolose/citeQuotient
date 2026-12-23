/**
 * Phase 1 scope as code (SC-01 to SC-04). Every screen, worker and report reads these lists.
 * Changing one needs a founder decision recorded in docs/decisions.md first.
 */

/** The four engines measured in Phase 1 (SC-02). Keys match the fixture file names. */
export const ENGINES = ['chatgpt', 'gemini', 'ai_overview', 'ai_mode'] as const;
export type Engine = (typeof ENGINES)[number];

/** Display names, as the prototype shows them. */
export const ENGINE_LABELS: Readonly<Record<Engine, string>> = {
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  ai_overview: 'AI Overviews',
  ai_mode: 'AI Mode',
};

/** Engines decided out of Phase 1 on 7 December 2026 (SC-04). */
export const OUT_OF_SCOPE_ENGINES = ['perplexity'] as const;

/** Markets (SC-03), measured at country level only: no city targeting (SC-04). */
export const MARKETS = ['IN', 'US', 'UK'] as const;
export type Market = (typeof MARKETS)[number];

export const MARKET_LABELS: Readonly<Record<Market, string>> = {
  IN: 'India',
  US: 'United States',
  UK: 'United Kingdom',
};

/** The market's own clock: the times a report prints, and what a new recipient of one starts with. */
export const MARKET_TIME_ZONES: Readonly<Record<Market, string>> = {
  IN: 'Asia/Kolkata',
  US: 'America/New_York',
  UK: 'Europe/London',
};

/** DataForSEO country-level location codes for each market. */
export const MARKET_LOCATION_CODES: Readonly<Record<Market, number>> = {
  IN: 2356,
  US: 2840,
  UK: 2826,
};

/** Prompt languages (SC-03). */
export const LANGUAGES = ['en', 'hi', 'hinglish'] as const;
export type Language = (typeof LANGUAGES)[number];

export const LANGUAGE_LABELS: Readonly<Record<Language, string>> = {
  en: 'English',
  hi: 'Hindi',
  hinglish: 'Hinglish',
};

/** Every prompt runs this many times on each engine per check (F2-19). */
export const RUNS_PER_CHECK = 3;

/**
 * Agency Growth's daily prompts run once a day on each engine (FD-05, decision D5; SP-37). The one
 * place to change it: the scheduler, the volume and cost figures and the daily range rule read it.
 */
export const DAILY_RUNS_PER_CHECK = 1;

export function isEngine(value: string): value is Engine {
  return (ENGINES as readonly string[]).includes(value);
}

export function isMarket(value: string): value is Market {
  return (MARKETS as readonly string[]).includes(value);
}

export function isLanguage(value: string): value is Language {
  return (LANGUAGES as readonly string[]).includes(value);
}
