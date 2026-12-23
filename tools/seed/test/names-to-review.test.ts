import { adapterFor } from '@cq/adapters';
import { metricAnswerOf, newBrandCounts } from '@cq/core';
import { ProjectExtractor, extractionRecord, readLlmRecord, type TrackedBrand } from '@cq/extraction';
import { describe, expect, it } from 'vitest';
import { REAL_DATA_CLIENTS } from '../src/data';
import { readRunFolder } from '../src/import';
import { readStoredSummary } from '../src/metrics';
import { withNames } from '../src/names-to-review';
import { REAL_DATA_DIR, realDataWorkspace } from '../src/real-data';

/*
 * The CRM demo project's new-brand queue (step 11 section 5): what extraction makes of the names
 * run_test.py left for review in the 120 stored CRM answers, brands and noise alike.
 */

const project = realDataWorkspace().projects.find((each) => each.brandName === REAL_DATA_CLIENTS.crm_india)!;
const extractor = new ProjectExtractor({
  brands: [project.client, ...project.rivals].map((brand, index): TrackedBrand => ({
    id: `brand-${index}`,
    name: brand.name,
    role: index === 0 ? 'client' : 'rival',
    aliases: brand.aliases.map((alias) => ({ alias, matchCase: brand.matchCase ?? false })),
  })),
  facts: [],
  ownDomains: [],
  rivalDomains: [],
  labels: [],
  ignored: [{ name: 'CRM Software', notABrand: true }],
});
const toReview = new Map(
  readStoredSummary().map((cell) => [`${cell.promptId} ${cell.engine}`, cell.toReview]),
);

/** The stored CRM answers extracted without a model, with or without the names. */
const answers = (names: boolean) =>
  readRunFolder(REAL_DATA_DIR)
    .answers.filter((answer) => answer.promptId.startsWith('B'))
    .map(({ promptId, engine, run, task }) => {
      const parsed = adapterFor('dataforseo', engine).parse(task);
      const answer = {
        engine,
        markdown: parsed.markdown,
        citations: parsed.citations,
        providerBrandEntities: parsed.provider_brand_entities,
      };
      const alone = extractor.finish(answer, extractor.prepare(answer), [], { unavailable: true });
      const found = toReview.get(`${promptId} ${engine}`) ?? [];
      const extraction = extractionRecord(
        names ? extractor.remap(answer, withNames(alone.llm, found), alone.status) : alone,
      );
      return { promptId, engine, run, status: parsed.status, answer, extraction };
    });

const countsOf = (from: ReturnType<typeof answers>) =>
  newBrandCounts(
    from.map(({ promptId, engine, run, status, extraction }) =>
      metricAnswerOf({ prompt_id: promptId, engine, run, status, model_label: null, extraction }),
    ),
  );

describe('names to review for the CRM demo project', () => {
  const named = answers(true);

  it('fill a queue that is empty without a model, with brands and noise', () => {
    const queued = (from: ReturnType<typeof answers>) =>
      countsOf(from)
        .names.filter((name) => name.queued)
        .map(({ name, answers: count, prompts }) => `${name}: ${count}, ${prompts}`);
    expect(queued(answers(false))).toEqual([]);
    const names = queued(named);
    expect(names.slice(0, 2)).toEqual(['AiSensy: 14, 3', 'CRM Platform: 8, 4']);
    expect(names).toEqual(expect.arrayContaining(['Kommo: 4, 2', 'Large sales team: 4, 2']));
    // An ignored name stays out, and marks are never names.
    expect(names.some((name) => /^crm software:/i.test(name) || !/[\p{L}\p{N}]/u.test(name))).toBe(false);
  });

  it('stay with the answer, labelled as read by no model, so a recompute finds them again', () => {
    const { answer, extraction } = named.find((each) => each.extraction.new_brands.length > 0)!;
    expect(extraction).toMatchObject({ status: 'llm_unavailable', llm_model: null, cost_micros: 0 });
    const stored = readLlmRecord(JSON.parse(JSON.stringify(extraction.llm)));
    expect(extractor.needsNewCall(answer, stored)).toBe(false);
    expect(extractionRecord(extractor.remap(answer, stored, extraction.status))).toEqual(extraction);
    // Tracked brands are found by their aliases alone, and nothing is said about them.
    for (const brand of extraction.brands.filter((each) => each.brand_id !== null))
      expect(brand).toMatchObject({ found_by: 'alias', sentiment: null, phrases: [] });
  });
});
