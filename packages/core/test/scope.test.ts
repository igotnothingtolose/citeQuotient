import { describe, expect, it } from 'vitest';
import {
  ENGINE_LABELS,
  ENGINES,
  LANGUAGES,
  MARKET_LOCATION_CODES,
  MARKETS,
  OUT_OF_SCOPE_ENGINES,
  QUEUE_PURPOSE,
  QUEUES,
  RUNS_PER_CHECK,
  isEngine,
  isLanguage,
  isMarket,
} from '../src';

describe('Phase 1 scope guardrails', () => {
  it('measures exactly the four Phase 1 engines (SC-02)', () => {
    expect(ENGINES).toEqual(['chatgpt', 'gemini', 'ai_overview', 'ai_mode']);
    expect(Object.values(ENGINE_LABELS)).toEqual(['ChatGPT', 'Gemini', 'AI Overviews', 'AI Mode']);
  });

  it('keeps out-of-scope engines out (SC-04)', () => {
    for (const engine of OUT_OF_SCOPE_ENGINES) {
      expect(isEngine(engine)).toBe(false);
    }
  });

  it('covers India, the US and the UK at country level (SC-03)', () => {
    expect(MARKETS).toEqual(['IN', 'US', 'UK']);
    expect(MARKET_LOCATION_CODES).toEqual({ IN: 2356, US: 2840, UK: 2826 });
    expect(isMarket('IN')).toBe(true);
    expect(isMarket('Noida')).toBe(false);
  });

  it('supports English, Hindi and Hinglish prompts (SC-03)', () => {
    expect(LANGUAGES).toEqual(['en', 'hi', 'hinglish']);
    expect(isLanguage('hinglish')).toBe(true);
    expect(isLanguage('ta')).toBe(false);
  });

  it('runs every prompt 3 times per engine (F2-19)', () => {
    expect(RUNS_PER_CHECK).toBe(3);
  });
});

describe('worker queues (SP-08)', () => {
  it('defines the eight queues the requirements name', () => {
    expect(QUEUES).toEqual([
      'submit',
      'collect',
      'extract',
      'metrics',
      'fetch',
      'report',
      'alert',
      'billing-sync',
    ]);
  });

  it('documents the purpose of every queue', () => {
    expect(Object.keys(QUEUE_PURPOSE).sort()).toEqual([...QUEUES].sort());
  });
});
