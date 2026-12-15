import { describe, expect, it } from 'vitest';
import { EXTRACTION_BUDGET_MICROS, EXTRACTION_GATES } from '../src';

describe('the extraction gates (step 05 section 4.7)', () => {
  it('holds brands to 95% precision and 90% recall, and sentiment to 80% agreement, per engine', () => {
    expect(EXTRACTION_GATES).toEqual({ brandPrecision: 0.95, brandRecall: 0.9, sentimentAgreement: 0.8 });
  });

  it('holds the extraction model to $0.0005 an answer (SP-24)', () => {
    expect(EXTRACTION_BUDGET_MICROS / 1_000_000).toBe(0.0005);
  });
});
