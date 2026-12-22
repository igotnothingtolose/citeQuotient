import { describe, expect, it } from 'vitest';
import {
  brandKey,
  citationSite,
  isReturned,
  isValid,
  metricAnswerOf,
  type StoredBrand,
  type StoredCitation,
} from '../../src';

const brand = (over: Partial<StoredBrand>): StoredBrand => ({
  position: 1,
  brand_id: null,
  name: 'Corvana',
  role: 'unknown',
  first_offset: 0,
  mention_count: 1,
  spans: [],
  sentiment: null,
  phrases: [],
  found_by: 'alias',
  ...over,
});

const citation = (over: Partial<StoredCitation>): StoredCitation => ({
  position: 1,
  kind: 'website',
  title: null,
  url: 'https://www.g2.com/products/x',
  source_url: null,
  host: 'www.g2.com',
  site: 'g2.com',
  class: 'third_party',
  brand_id: null,
  subtype: 'review_site',
  by: 'source_list',
  review_brand_ids: null,
  ...over,
});

describe('a stored run as the metric layer reads it', () => {
  it('keeps a run that never came back as requested but not returned', () => {
    const answer = metricAnswerOf({
      prompt_id: 'p1',
      engine: 'gemini',
      run: 2,
      status: null,
      model_label: null,
      extraction: null,
    });
    expect(answer).toMatchObject({ status: 'missing', extraction: 'missing', brands: [], citations: [] });
    expect(isReturned(answer)).toBe(false);
    expect(isValid(answer)).toBe(false);
  });

  it('reads an empty model label as none (the Google engines disclose none, S04-01)', () => {
    const answer = metricAnswerOf({
      prompt_id: 'p1',
      engine: 'ai_mode',
      run: 1,
      status: 'ok',
      model_label: '',
      extraction: { status: 'complete', brands: [], citations: [] },
    });
    expect(answer.model_label).toBeNull();
    expect(isValid(answer)).toBe(true);
  });

  it('keys tracked brands by id and untracked ones by name, and keeps position and sentiment', () => {
    const answer = metricAnswerOf({
      prompt_id: 'p1',
      engine: 'chatgpt',
      run: 1,
      status: 'ok',
      model_label: 'gpt-6',
      extraction: {
        status: 'complete',
        brands: [
          brand({ brand_id: 'b-client', name: 'Corvana', role: 'client', sentiment: 'positive' }),
          brand({ position: 2, name: '  Pipe   Loop ' }),
        ],
        citations: [],
      },
    });
    expect(answer.brands.map((b) => [b.key, b.position, b.sentiment])).toEqual([
      ['b-client', 1, 'positive'],
      ['name:pipe loop', 2, null],
    ]);
    expect(brandKey(null, 'PIPE loop')).toBe('name:pipe loop');
  });

  it('counts a website by its site and a business profile by its name', () => {
    expect(citationSite(citation({}))).toBe('g2.com');
    expect(
      citationSite(
        citation({ kind: 'business_profile', title: 'Corvana  CRM', site: null, host: null, url: null }),
      ),
    ).toBe('profile:corvana crm');
    const answer = metricAnswerOf({
      prompt_id: 'p1',
      engine: 'ai_overview',
      run: 3,
      status: 'ok',
      model_label: null,
      extraction: { status: 'llm_failed', brands: [], citations: [citation({})] },
    });
    expect(answer.citations).toEqual([
      {
        kind: 'website',
        class: 'third_party',
        subtype: 'review_site',
        site: 'g2.com',
        brand_id: null,
        listicle: false,
      },
    ]);
    expect(answer.extraction).toBe('llm_failed');
  });
});
