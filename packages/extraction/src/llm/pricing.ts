import type { LlmTiming } from '@cq/core';
import type { LlmUsage } from './types';

/**
 * List prices, in US dollars per million tokens (which is millionths of a dollar per token), as
 * the pre-development brief and the providers' pricing pages give them (checked 15 December
 * 2026). The batch APIs charge half; Gemini's cached tokens cost the same in a batch.
 */
export interface TokenPrices {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

interface ModelPrices {
  readonly realtime: TokenPrices;
  readonly batch: TokenPrices;
  /** A higher rate card for prompts longer than `above` tokens (Claude Haiku 5.5). */
  readonly long?: { readonly above: number; readonly realtime: TokenPrices; readonly batch: TokenPrices };
}

function half(prices: TokenPrices): TokenPrices {
  return {
    input: prices.input / 2,
    output: prices.output / 2,
    cacheRead: prices.cacheRead / 2,
    cacheWrite: prices.cacheWrite / 2,
  };
}

const HAIKU: TokenPrices = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 };
const HAIKU_LONG: TokenPrices = { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 };
const SONNET: TokenPrices = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };

export const PRICES: Readonly<Record<string, ModelPrices>> = {
  'claude-haiku-5-5': {
    realtime: HAIKU,
    batch: half(HAIKU),
    long: { above: 100_000, realtime: HAIKU_LONG, batch: half(HAIKU_LONG) },
  },
  'claude-sonnet-5-5': { realtime: SONNET, batch: half(SONNET) },
  'gemini-2.5-flash-lite': {
    // Implicit caching has no write charge.
    realtime: { input: 0.1, output: 0.4, cacheRead: 0.01, cacheWrite: 0 },
    batch: { input: 0.05, output: 0.2, cacheRead: 0.01, cacheWrite: 0 },
  },
};

/** The per-answer budget the step holds the extraction model to (SP-24), kept in the metric layer. */
export { EXTRACTION_BUDGET_MICROS } from '@cq/core';

/**
 * What a call cost, in millionths of a dollar, rounded to a whole millionth. A model the table does
 * not know (a new label the provider returned) is priced as the model asked for.
 */
export function costMicros(model: string, requested: string, timing: LlmTiming, usage: LlmUsage): number {
  const prices = PRICES[model] ?? PRICES[requested];
  if (!prices) throw new Error(`no prices for model ${model}`);
  const prompt = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  const card = prices.long && prompt > prices.long.above ? prices.long[timing] : prices[timing];
  const cost =
    usage.inputTokens * card.input +
    usage.outputTokens * card.output +
    usage.cacheReadTokens * card.cacheRead +
    usage.cacheWriteTokens * card.cacheWrite;
  return Math.round(cost);
}
