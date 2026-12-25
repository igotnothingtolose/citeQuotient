import { adapterFor } from '@cq/adapters';
import {
  brandKey,
  cellsOf,
  metricAnswerOf,
  newBrandCounts,
  shareOfVoice,
  winnerOf,
  type MetricAnswer,
} from '@cq/core';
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
const tracked = [project.client, ...project.rivals].map((brand, index): TrackedBrand => ({
  id: `brand-${index}`,
  name: brand.name,
  role: index === 0 ? 'client' : 'rival',
  aliases: brand.aliases.map((alias) => ({ alias, matchCase: brand.matchCase ?? false })),
}));
const extractorOf = (brands: readonly TrackedBrand[], ignored: readonly string[]) =>
  new ProjectExtractor({
    brands,
    facts: [],
    ownDomains: [],
    rivalDomains: [],
    labels: [],
    ignored: ignored.map((name) => ({ name, notABrand: true })),
  });
const extractor = extractorOf(tracked, ['CRM Software']);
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

type Answers = ReturnType<typeof answers>;

const metricAnswers = (from: Answers) =>
  from.map(({ promptId, engine, run, status, extraction }) =>
    metricAnswerOf({ prompt_id: promptId, engine, run, status, model_label: null, extraction }),
  );
const countsOf = (from: Answers) => newBrandCounts(metricAnswers(from));

describe('names to review for the CRM demo project', () => {
  const named = answers(true);

  it('fill a queue that is empty without a model, with brands and noise', () => {
    const queued = (from: Answers) =>
      countsOf(from)
        .names.filter((name) => name.queued)
        .map(({ name, answers: count, prompts }) => `${name}: ${count}, ${prompts}`);
    expect(queued(answers(false))).toEqual([]);
    const names = queued(named);
    expect(names.slice(0, 2)).toEqual(['AiSensy: 14, 3', 'CRM Platform: 8, 4']);
    expect(names).toEqual(expect.arrayContaining(['Kommo: 4, 2', 'Large sales team: 4, 2']));
    // An ignored name stays out, and marks are never names.
    expect(names.some((name) => /^crm software:/i.test(name) || !/[\p{L}\p{N}]/u.test(name))).toBe(false);
    // Reads every stored answer of the project twice: 1 s on a laptop, up to 5 s on a busy CI runner.
  }, 30_000);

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

  it('can be worked through: a name added, one merged and one ignored reach the matrix and the share of voice (section 8, instruction 3)', () => {
    const queued = countsOf(named)
      .names.filter((name) => name.queued)
      .map((name) => name.name);
    expect(queued).toEqual(expect.arrayContaining(['Antoc', 'Starter Suite', '[Highlight start]']));

    /** A question's answers as stored, and read again as a recompute does: from what is stored. */
    const decide = (promptId: string, brands: readonly TrackedBrand[], ignored: readonly string[] = []) => {
      const stored = named.filter((each) => each.promptId === promptId);
      const decided = extractorOf(brands, ['CRM Software', ...ignored]);
      const again = stored.map((each) => ({
        ...each,
        extraction: extractionRecord(
          decided.remap(each.answer, readLlmRecord(each.extraction.llm), each.extraction.status),
        ),
      }));
      return [metricAnswers(stored), metricAnswers(again)] as const;
    };
    /** Who wins the question on an engine: a cell of the matrix. */
    const winner = (from: readonly MetricAnswer[], engine: string) =>
      winnerOf(cellsOf(from).find((cell) => cell.engine === engine)!)!.brands.map((brand) => [
        brand.name,
        brand.role,
      ]);
    /** A brand's mentions and every brand's: the two halves of its share of voice. */
    const share = (from: readonly MetricAnswer[], key: string) => {
      const { numerator, denominator } = shareOfVoice(from, key);
      return [numerator, denominator];
    };
    const names = (from: readonly MetricAnswer[]) => newBrandCounts(from).names.map((name) => name.name);

    // Add: the question a brand nobody tracked won is a rival's now.
    const antoc: TrackedBrand = {
      id: 'antoc',
      name: 'Antoc',
      role: 'rival',
      aliases: [{ alias: 'Antoc', matchCase: false }],
    };
    const [before, added] = decide('B02', [...tracked, antoc]);
    expect(winner(before, 'ai_mode')).toEqual([['Antoc', 'unknown']]);
    expect(winner(added, 'ai_mode')).toEqual([['Antoc', 'rival']]);
    // Its name is found in 3 answers more than the 3 whose names were kept for review.
    expect(share(before, brandKey(null, 'Antoc'))).toEqual([3, 85]);
    expect(share(added, 'antoc')).toEqual([6, 88]);
    expect(names(added)).not.toContain('Antoc');

    // Merge: the three answers that name Salesforce's plan name Salesforce too, and count it once.
    const salesforce = tracked.find((brand) => brand.name === 'Salesforce')!;
    const [apart, merged] = decide(
      'B01',
      tracked.map((brand) =>
        brand === salesforce
          ? { ...brand, aliases: [...brand.aliases, { alias: 'Starter Suite', matchCase: false }] }
          : brand,
      ),
    );
    expect(names(apart)).toContain('Starter Suite');
    expect(names(merged)).not.toContain('Starter Suite');
    expect(share(apart, salesforce.id)).toEqual([7, 97]);
    expect(share(merged, salesforce.id)).toEqual([7, 94]);

    // Ignore: a piece of mark-up "won" a question; now the brand below it does.
    const [marked, ignored] = decide('B06', tracked, ['[Highlight start]']);
    expect(winner(marked, 'ai_overview')).toEqual([['[Highlight start]', 'unknown']]);
    expect(winner(ignored, 'ai_overview')).toEqual([['Zoho CRM', 'rival']]);
    const zoho = tracked.find((brand) => brand.name === 'Zoho CRM')!.id;
    expect(share(marked, zoho)).toEqual([12, 94]);
    expect(share(ignored, zoho)).toEqual([12, 91]);
    expect(names(ignored)).not.toContain('[Highlight start]');
  }, 30_000);
});
