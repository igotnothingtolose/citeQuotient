import { VARIABLES } from '@cq/config';
import {
  EXTRACTION_MODELS,
  createExtractionModel,
  type ExtractionModelId,
  type ModelKeys,
} from '@cq/extraction';
import { describe, expect, it } from 'vitest';
import { extractionModels } from '../src/extract/models';
import { FakeModel } from './fake-model';

// Which models the worker builds from its environment (step 05 section 4.5, D7). No call is made.

const never: typeof fetch = () => Promise.reject(new Error('no network in tests'));

describe('extractionModels', () => {
  it('builds no model without a key: extraction then stores the alias stage alone', () => {
    expect(extractionModels({}, createExtractionModel, { fetch: never })).toEqual({
      current: null,
      byProvider: {},
    });
  });

  it('uses Haiku 5.5 by default, and Gemini when EXTRACTION_MODEL names it', () => {
    const keys = { ANTHROPIC_API_KEY: 'test-anthropic', GEMINI_API_KEY: 'test-gemini' };
    const byDefault = extractionModels(keys, createExtractionModel, { fetch: never });
    expect(byDefault.current?.provider).toBe('anthropic');
    expect(Object.keys(byDefault.byProvider).sort()).toEqual(['anthropic', 'google']);
    const gemini = extractionModels(
      { ...keys, EXTRACTION_MODEL: 'gemini-2.5-flash-lite' },
      createExtractionModel,
      { fetch: never },
    );
    expect(gemini.current?.provider).toBe('google');
    expect(gemini.current?.model).toBe('gemini-2.5-flash-lite');
  });

  it("keeps a model without its key unset, but still reads the other provider's batches", () => {
    const models = extractionModels(
      { EXTRACTION_MODEL: 'gemini-2.5-flash-lite', ANTHROPIC_API_KEY: 'test-anthropic' },
      createExtractionModel,
      { fetch: never },
    );
    expect(models.current).toBeNull();
    expect(models.byProvider.anthropic?.model).toBe('claude-haiku-5-5');
  });

  it('passes each key to its own provider only', () => {
    const seen: Array<[ExtractionModelId, ModelKeys]> = [];
    extractionModels({ ANTHROPIC_API_KEY: 'a-key', GEMINI_API_KEY: 'g-key' }, (id, keys) => {
      seen.push([id, keys]);
      return new FakeModel();
    });
    expect(seen.map(([id, keys]) => [id, keys.anthropicApiKey, keys.geminiApiKey])).toEqual([
      ['haiku-5.5', 'a-key', 'g-key'],
      ['gemini-2.5-flash-lite', 'a-key', 'g-key'],
    ]);
  });

  it('accepts exactly the extraction candidates as EXTRACTION_MODEL', () => {
    for (const id of EXTRACTION_MODELS)
      expect(VARIABLES.EXTRACTION_MODEL.schema.safeParse(id).success).toBe(true);
    expect(VARIABLES.EXTRACTION_MODEL.schema.safeParse('gpt-4o').success).toBe(false);
  });
});
