import type { Engine } from '@cq/core';
import { ProjectExtractor, extractionRecord } from '@cq/extraction';
import { beforeAll, describe, expect, it } from 'vitest';
import { EvidenceBody, evidenceCard, type EvidenceCard, type EvidenceRecord } from '../src';
import { categoryBrands, expectSafe, html, storedAnswers, type StoredAnswer } from './support';

/*
 * Step 09 section 5: every one of the 360 stored answers opens as a card, extracted the way step 05
 * stores it (the alias stage and source classification; no model is called). The Devanagari and
 * Hinglish answers render; the 22 Gemini and 8 ChatGPT answers without sources show the badge;
 * AI Overview and AI Mode business-profile references show as profiles; all 90 ChatGPT answers
 * show their fan-out queries.
 */

const CLIENTS: Readonly<Record<string, string>> = {
  agency_noida: 'ROI Hunt',
  crm_india: 'Zoho CRM',
  skincare_india: 'Minimalist',
};

interface Opened {
  readonly answer: StoredAnswer;
  readonly card: EvidenceCard;
}

let opened: Opened[] = [];

beforeAll(async () => {
  const extractors = new Map(
    [...categoryBrands()].map(([category, brands]) => [
      category,
      new ProjectExtractor({
        brands: brands.map((brand) => ({
          ...brand,
          role: brand.name === CLIENTS[category] ? ('client' as const) : ('rival' as const),
        })),
        facts: [],
        ownDomains: [],
        rivalDomains: [],
        labels: [],
      }),
    ]),
  );
  opened = [];
  for (const answer of storedAnswers()) {
    const extractor = extractors.get(answer.category);
    if (!extractor) throw new Error(`no brands for ${answer.category}`);
    const { parsed } = answer;
    const stored = extractionRecord(
      await extractor.extractNow(
        {
          engine: answer.engine,
          markdown: parsed.markdown,
          citations: parsed.citations,
          providerBrandEntities: parsed.provider_brand_entities,
          capturedOn: parsed.captured_at?.slice(0, 10) ?? null,
        },
        null,
      ),
    );
    const client = CLIENTS[answer.category] ?? '';
    const record: EvidenceRecord = {
      link: {
        id: answer.id,
        workspace_id: 'w',
        project_id: answer.category,
        prompt_version_id: answer.promptId,
        check_id: null,
        audit_id: null,
        engine: answer.engine,
        run_index: 1,
        answer_id: answer.id,
        answered_at: parsed.captured_at,
      },
      prompt: {
        id: answer.promptId,
        text: parsed.prompt_text ?? '',
        intent: 'discovery',
        language: answer.language as EvidenceRecord['prompt']['language'],
        country: 'IN',
        schedule: 'weekly',
        is_branded: false,
      },
      check: null,
      project: { id: answer.category, name: client, market: 'IN' },
      client: { id: client, name: client },
      answer: {
        status: parsed.status,
        model_label: parsed.model_label,
        captured_at: parsed.captured_at,
        markdown: parsed.markdown,
        fanout_queries: parsed.fanout_queries,
      },
      extraction: {
        status: stored.status,
        brands: stored.brands,
        new_brands: stored.new_brands,
        citations: stored.citations,
        no_sources: stored.no_sources,
        cited_not_named: stored.cited_not_named,
        named_not_cited: stored.named_not_cited,
        extracted_at: '2026-12-05T00:00:00Z',
      },
    };
    opened.push({ answer, card: evidenceCard(record) });
  }
});

const on = (engine: Engine) => opened.filter((each) => each.answer.engine === engine);

describe('the 360 stored answers as evidence cards', () => {
  it('open and render safely, in the right script', () => {
    expect(opened).toHaveLength(360);
    for (const { answer, card } of opened) {
      expect(card.state, answer.id).toBe('answer');
      const markup = html(<EvidenceBody card={card} />);
      expectSafe(markup);
      expect(markup).toContain(
        `<div class="ans" lang="${{ en: 'en', hi: 'hi', hinglish: 'hi-Latn' }[answer.language]}">`,
      );
    }
    // Prompts A10, B10 and C10 are in Devanagari.
    const hindi = opened.filter(({ answer }) => answer.language === 'hi');
    expect(new Set(hindi.map(({ answer }) => answer.promptId))).toEqual(new Set(['A10', 'B10', 'C10']));
    expect(hindi.every(({ card }) => /[ऀ-ॿ]/.test(card.markdown))).toBe(true);
  });

  it('show the no-sources badge on the 22 Gemini and 8 ChatGPT answers without sources', () => {
    const badge = (engine: Engine) =>
      on(engine).filter(({ card }) => card.flags.some((flag) => flag.kind === 'no_sources'));
    expect(badge('gemini')).toHaveLength(22);
    expect(badge('chatgpt')).toHaveLength(8);
    for (const { card } of [...badge('gemini'), ...badge('chatgpt')]) {
      expect(card.sources).toEqual([]);
      expect(html(<EvidenceBody card={card} />)).toContain(
        'No sources shown. This answer is left out of citation rate.',
      );
    }
  });

  it('show AI Overview and AI Mode business-profile references as profiles, the client’s or a rival’s when the name matches', () => {
    for (const engine of ['ai_overview', 'ai_mode'] as const) {
      const profiles = on(engine).flatMap(({ card }) =>
        (card.sources ?? []).filter((source) => source.label.startsWith('Google Business Profile: ')),
      );
      const types = new Map<string, number>();
      for (const profile of profiles) types.set(profile.type, (types.get(profile.type) ?? 0) + 1);
      // AI Overviews: 91 of 596 references; AI Mode: 110 of 261 (stored answers, 4 December 2026).
      expect(Object.fromEntries(types)).toEqual(
        engine === 'ai_overview'
          ? { 'Rival profile': 39, 'Client profile': 13, 'Business profile': 39 }
          : { 'Rival profile': 63, 'Client profile': 7, 'Business profile': 40 },
      );
      for (const profile of profiles) expect(profile.site).toBeNull();
    }
  });

  it('show ChatGPT’s fan-out queries on all 90 ChatGPT answers, and on no other engine', () => {
    expect(on('chatgpt').filter(({ card }) => (card.fanout?.length ?? 0) > 0)).toHaveLength(90);
    for (const engine of ['gemini', 'ai_overview', 'ai_mode'] as const)
      expect(on(engine).every(({ card }) => card.fanout === null)).toBe(true);
  });
});
