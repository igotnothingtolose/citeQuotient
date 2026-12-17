import type { Engine } from '@cq/core';
import { ProjectExtractor, extractionRecord } from '@cq/extraction';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  EvidenceBody,
  evidenceCard,
  processedCsv,
  type EvidenceCard,
  type EvidenceRecord,
  type ProcessedRun,
} from '../src';
import { categoryBrands, expectSafe, html, storedAnswers, type StoredAnswer } from './support';

/*
 * Step 09 section 5: every one of the 360 stored answers opens as a card, extracted the way step 05
 * stores it (the alias stage and source classification; no model is called). The Devanagari and
 * Hinglish answers render; the 22 Gemini and 8 ChatGPT answers without sources show the badge;
 * AI Overview and AI Mode business-profile references show as profiles; all 90 ChatGPT answers
 * show their fan-out queries. The same answers in the processed CSV carry none of their text
 * (section 4.7, acceptance criterion 7).
 */

const CLIENTS: Readonly<Record<string, string>> = {
  agency_noida: 'ROI Hunt',
  crm_india: 'Zoho CRM',
  skincare_india: 'Minimalist',
};

interface Opened {
  readonly answer: StoredAnswer;
  readonly record: EvidenceRecord;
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
    opened.push({ answer, record, card: evidenceCard(record) });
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

/**
 * An answer's sentences of six words or more, as a person would copy them: without markdown, link
 * targets or bare addresses (the CSV lists the sources' addresses on purpose).
 */
function sentences(markdown: string): string[] {
  return markdown
    .replace(/\]\([^)]*\)/g, '] ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_`#>|[\]]/g, ' ')
    .split(/[.!?।\n]+/)
    .map((sentence) => sentence.replace(/\s+/g, ' ').trim())
    .filter((sentence) => sentence.split(' ').length >= 6);
}

/** Words of three or more, the shortest text that would be quoting rather than naming. */
const quotable = (text: string | null | undefined): text is string =>
  typeof text === 'string' && text.trim().split(/\s+/).length >= 3;

describe('the 360 stored answers in the processed CSV (section 4.7, SP-33)', () => {
  it('carry their brands, labels, sources and flags, and never the answer’s text or raw JSON', () => {
    const run = ({ record }: Opened): ProcessedRun => ({
      week: '2026-11-30',
      checkedOn: '2026-12-04',
      prompt: record.prompt.text,
      branded: false,
      intent: 'Discovery',
      language: record.prompt.language,
      country: record.prompt.country,
      engine: record.link.engine,
      run: '1 of 3',
      modelLabel: record.answer?.model_label ?? null,
      capturedAt: record.answer?.captured_at ?? null,
      status: record.answer?.status ?? null,
      extraction: record.extraction,
      card: `https://app.example/answers/${record.link.id}`,
    });
    let checked = 0;
    for (const [category, client] of Object.entries(CLIENTS)) {
      const mine = opened.filter(({ answer }) => answer.category === category);
      const csv = processedCsv(mine.map(run), { client });
      const flat = csv.replace(/""/g, '"').replace(/\s+/g, ' ');
      // One line per answer after the header; no field holds a line break.
      expect(csv.split('\r\n')).toHaveLength(mine.length + 2);
      // No DataForSEO JSON: no objects, no keys.
      expect(csv).not.toMatch(/[{}]|":/);
      // A positive control: the search finds what the file does carry, such as every prompt.
      for (const { record } of mine) expect(flat.includes(record.prompt.text), record.link.id).toBe(true);
      // What the file names on purpose, for any of its answers: the prompts, the brands found and the
      // business profiles cited. A "sentence" that is only one of these (a heading that is a business's
      // full name) is that name.
      const names = mine
        .flatMap(({ record }) => [
          record.prompt.text,
          ...(record.extraction?.brands ?? []).map((brand) => brand.name),
          ...(record.extraction?.citations ?? []).flatMap((citation) =>
            citation.kind === 'business_profile' && citation.title ? [citation.title] : [],
          ),
        ])
        .map((name) => name.toLowerCase());
      const named = (text: string) => names.some((name) => name.includes(text.toLowerCase()));
      for (const { answer, record } of mine) {
        for (const sentence of sentences(answer.parsed.markdown)) {
          if (named(sentence)) continue;
          expect(flat.includes(sentence), `${answer.id}: “${sentence}”`).toBe(false);
          checked++;
        }
        for (const brand of record.extraction?.brands ?? [])
          for (const phrase of brand.phrases.filter(quotable))
            if (!named(phrase)) expect(flat.includes(phrase), `${answer.id}: phrase “${phrase}”`).toBe(false);
        for (const citation of record.extraction?.citations ?? [])
          if (citation.kind === 'website' && quotable(citation.title) && !named(citation.title))
            expect(flat.includes(citation.title), `${answer.id}: title “${citation.title}”`).toBe(false);
        for (const query of (record.answer?.fanout_queries ?? []).filter(quotable))
          if (!named(query)) expect(flat.includes(query), `${answer.id}: search “${query}”`).toBe(false);
      }
    }
    // Every answer's sentences were searched for: thousands of them, not a handful.
    expect(checked).toBeGreaterThan(3000);
  });
});
