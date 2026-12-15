import type { LlmProvider } from '@cq/core';
import type { ExtractionModelId, LanguageModel, ModelKeys } from '@cq/extraction';
import type { ExtractionModels } from './project';

/** The model each provider serves for extraction (D7 picks one of them as current). */
const BY_PROVIDER: Record<LlmProvider, ExtractionModelId> = {
  anthropic: 'haiku-5.5',
  google: 'gemini-2.5-flash-lite',
};

export interface ModelEnv {
  readonly EXTRACTION_MODEL?: string | undefined;
  readonly ANTHROPIC_API_KEY?: string | undefined;
  readonly GEMINI_API_KEY?: string | undefined;
}

/**
 * The extraction models the worker's environment allows: the one EXTRACTION_MODEL names (default
 * Haiku 5.5), or none without its key; and each provider with a key, to read batches it holds.
 */
export function extractionModels(
  env: ModelEnv,
  create: (id: ExtractionModelId, keys: ModelKeys) => LanguageModel | null,
  transport: Pick<ModelKeys, 'fetch'> = {},
): ExtractionModels {
  const keys: ModelKeys = {
    anthropicApiKey: env.ANTHROPIC_API_KEY,
    geminiApiKey: env.GEMINI_API_KEY,
    ...transport,
  };
  const byProvider: Partial<Record<LlmProvider, LanguageModel>> = {};
  for (const [provider, id] of Object.entries(BY_PROVIDER) as Array<[LlmProvider, ExtractionModelId]>) {
    const model = create(id, keys);
    if (model) byProvider[provider] = model;
  }
  const wanted: LlmProvider = env.EXTRACTION_MODEL === BY_PROVIDER.google ? 'google' : 'anthropic';
  return { current: byProvider[wanted] ?? null, byProvider };
}
