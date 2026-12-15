import { AnthropicModel } from './anthropic';
import { GeminiModel } from './gemini';
import type { ExtractionModelId, LanguageModel } from './types';

export * from './types';
export * from './pricing';
export * from './anthropic';
export * from './gemini';

export interface ModelKeys {
  readonly anthropicApiKey?: string | undefined;
  readonly geminiApiKey?: string | undefined;
  /** For tests: a fake transport. */
  readonly fetch?: typeof fetch;
}

/**
 * The extraction model chosen by configuration (D7), or null when its provider's key is not set:
 * extraction then stores the alias stage alone, labelled "LLM unavailable", and never guesses.
 */
export function createExtractionModel(id: ExtractionModelId, keys: ModelKeys): LanguageModel | null {
  const transport = keys.fetch ? { fetch: keys.fetch } : {};
  if (id === 'haiku-5.5') {
    return keys.anthropicApiKey ? new AnthropicModel({ apiKey: keys.anthropicApiKey, ...transport }) : null;
  }
  return keys.geminiApiKey ? new GeminiModel({ apiKey: keys.geminiApiKey, ...transport }) : null;
}
