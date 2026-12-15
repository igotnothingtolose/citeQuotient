import { EXTRACTION_BUDGET_MICROS } from '@cq/core';
import type { Extraction } from '@cq/extraction';
import { beforeAll, describe, expect, it } from 'vitest';
import type { BrandLabel, Labels, SentimentLabel } from '../src/labels';
import { runModel } from '../src/run';
import { gates, phraseCheck, score, suggestModel, type EngineScore } from '../src/score';
import { EvalSet, type RunLine } from '../src/set';
import { INVENTED_PHRASE, ReaderModel } from './fake-model';

const set = new EvalSet();
let aliasStage: Map<string, Extraction>;
let reader: Map<string, Extraction>;
let readerModel: ReaderModel;

/** The reader fake's run over all 360 answers, kept in memory. */
async function fakeRun(model: ReaderModel): Promise<Map<string, Extraction>> {
  const lines: RunLine[] = [];
  const result = await runModel(
    set,
    set.answers.map((answer) => answer.id),
    new Set(),
    (line) => lines.push(line),
    {
      model,
      concurrency: 8,
      now: () => new Date('2026-12-15T10:00:00Z'),
    },
  );
  expect(result).toEqual({ ran: 360, kept: 0, gaveUp: [] });
  return set.fromRun(lines);
}

beforeAll(async () => {
  aliasStage = await set.aliasStage();
  readerModel = new ReaderModel({ invalidFirst: 'Techmagnate' });
  reader = await fakeRun(readerModel);
});

const names = (extraction: Extraction | undefined) => (extraction?.brands ?? []).map((brand) => brand.name);
const labelsOf = (entries: [string, string[]][], sentiment: SentimentLabel[] = []): Labels => ({
  brands: new Map(
    entries.map(([answerId, brands]): [string, BrandLabel] => [answerId, { answerId, brands }]),
  ),
  sentiment,
});
const row = (scores: readonly EngineScore[], engine: string, group = 'all') => {
  const found = scores.find((s) => s.engine === engine && s.group === group);
  if (!found) throw new Error(`${engine} ${group}`);
  return found;
};

describe('brand precision, recall and order', () => {
  it('counts brands found and missed against the labels, in labelled answers only', () => {
    const a = 'A01_chatgpt_r1';
    const b = 'A01_chatgpt_r2';
    const truthA = names(aliasStage.get(a));
    const truthB = names(aliasStage.get(b));
    expect(truthA.length).toBeGreaterThan(2);
    // A: one listed brand the matcher missed (by another of its names), one unknown brand; B: as found.
    const labels = labelsOf([
      [a, [...truthA, 'Promotion Adda', 'Some Agency'].filter((name, i, all) => all.indexOf(name) === i)],
      [b, truthB],
    ]);
    const s = row(score(set, aliasStage, labels), 'chatgpt');
    const extra = truthA.includes('PromotionAdda') ? 1 : 2;
    expect(s.labelled).toBe(2);
    expect(s.precision).toEqual({ count: truthA.length + truthB.length, of: truthA.length + truthB.length });
    expect(s.recall).toEqual({
      count: truthA.length + truthB.length,
      of: truthA.length + truthB.length + extra,
    });
    // brands.csv brands alone leave the unknown brand out.
    expect(s.trackedRecall.of).toBe(truthA.length + truthB.length + extra - 1);
    const pairs = (n: number) => (n * (n - 1)) / 2;
    expect(s.order).toEqual({
      count: pairs(truthA.length) + pairs(truthB.length),
      of: pairs(truthA.length) + pairs(truthB.length),
    });
  });

  it('counts pairs in the wrong order', () => {
    const a = 'A01_chatgpt_r1';
    const truth = names(aliasStage.get(a));
    const s = row(score(set, aliasStage, labelsOf([[a, [...truth].reverse()]])), 'chatgpt');
    expect(s.order.count).toBe(0);
    expect(s.order.of).toBe((truth.length * (truth.length - 1)) / 2);
  });

  it('says "not checked" without labels, never zero', () => {
    const s = row(score(set, aliasStage, labelsOf([])), 'gemini');
    expect(s.precision).toEqual({ count: 0, of: 0 });
    expect(gates(s)).toEqual({ brands: 'not checked', sentiment: 'not checked' });
  });

  it('reports Hindi and Hinglish apart from English', () => {
    const scores = score(set, aliasStage, labelsOf([]));
    expect(row(scores, 'ai_mode', 'all').answers).toBe(90);
    expect(row(scores, 'ai_mode', 'en').answers).toBe(54);
    expect(row(scores, 'ai_mode', 'hi').answers).toBe(36);
  });
});

describe('the gates', () => {
  const at = (precision: [number, number], recall: [number, number], sentiment: [number, number]) =>
    gates({
      precision: { count: precision[0], of: precision[1] },
      recall: { count: recall[0], of: recall[1] },
      sentiment: { count: sentiment[0], of: sentiment[1] },
    } as EngineScore);

  it('meets the bars at exactly 95% precision, 90% recall and 80% agreement, judged before rounding', () => {
    expect(at([95, 100], [90, 100], [80, 100])).toEqual({ brands: 'meets', sentiment: 'meets' });
    expect(at([949, 1000], [90, 100], [799, 1000])).toEqual({ brands: 'below', sentiment: 'below' });
    expect(at([95, 100], [899, 1000], [0, 0])).toEqual({ brands: 'below', sentiment: 'not checked' });
  });
});

describe('a model run, scored', () => {
  it('scores sentiment against the labels where the model gave one', () => {
    const answer = set.answers.find(
      (a) => a.engine === 'gemini' && (reader.get(a.id)?.brands.length ?? 0) >= 2,
    );
    const brands = reader.get(answer?.id ?? '')?.brands ?? [];
    const [first, second] = brands;
    if (!answer || !first?.sentiment || !second?.sentiment) throw new Error('no answer to label');
    const other =
      (['positive', 'neutral', 'negative'] as const).find((value) => value !== second.sentiment) ?? 'neutral';
    const labels = labelsOf(
      [],
      [
        { answerId: answer.id, brand: first.name, sentiment: first.sentiment },
        { answerId: answer.id, brand: second.name, sentiment: other },
        { answerId: answer.id, brand: 'A brand it never named', sentiment: 'positive' },
      ],
    );
    const s = row(score(set, reader, labels), 'gemini');
    expect(s.sentiment).toEqual({ count: 1, of: 2 });
    expect(s.sentimentLabels).toBe(3);
  });

  it('measures phrase validity, valid JSON, latency, tokens and cost per answer', () => {
    const scores = score(set, reader, labelsOf([]));
    const all = scores.filter((s) => s.group === 'all');
    const sent = all.reduce((n, s) => n + s.sent, 0);
    const skipped = all.reduce((n, s) => n + s.skipped, 0);
    // Every stored answer names a listed brand, so the skip rule (ChatGPT only) never holds here.
    expect(sent + skipped).toBe(360);
    expect(all.every((s) => s.engine === 'chatgpt' || s.skipped === 0)).toBe(true);
    // The made-up phrase never passes the verbatim rule; the copied ones do.
    const phrases = all.reduce((r, s) => ({ count: r.count + s.phrases.count, of: r.of + s.phrases.of }), {
      count: 0,
      of: 0,
    });
    expect(phrases.count).toBeGreaterThan(0);
    expect(phrases.count).toBeLessThan(phrases.of);
    // Answers naming Techmagnate got one invalid output before a valid one.
    const json = all.reduce((r, s) => ({ count: r.count + s.json.count, of: r.of + s.json.of }), {
      count: 0,
      of: 0,
    });
    expect(json.count).toBe(sent);
    expect(json.of).toBe(readerModel.requests.length);
    expect(json.of).toBeGreaterThan(json.count);
    const gemini = row(scores, 'gemini');
    expect(gemini.latency).toEqual({ median: 800, p90: 800 });
    expect(gemini.tokens).toEqual({ prompt: 2100, cached: 900, output: 150 });
    // 1200 × $0.10 + 900 × $0.01 + 150 × $0.50 per million tokens = 204 millionths a call; a batch costs half.
    expect(gemini.costMicros).toBe(204 * gemini.calls);
    expect(gemini.batchCostMicros).toBe(102 * gemini.calls);
    expect(gemini.costMicros / gemini.sent).toBeLessThan(EXTRACTION_BUDGET_MICROS);
  });

  it('keeps no phrase that is not in its answer, over all 360 answers (the verbatim check)', () => {
    const { checked, problems } = phraseCheck(set.answers, reader);
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(300);
    const kept = [...reader.values()].flatMap((extraction) =>
      extraction.brands.flatMap((brand) => brand.phrases),
    );
    expect(kept).not.toContain(INVENTED_PHRASE);
    // Devanagari answers keep their phrases too.
    const hindi = set.answers.filter((answer) => answer.language === 'hi');
    expect(
      hindi.some((answer) =>
        reader.get(answer.id)?.brands.some((brand) => /[ऀ-ॿ]/.test(brand.phrases.join(''))),
      ),
    ).toBe(true);
  });

  it('finds a phrase that is not in its answer', () => {
    const [id, extraction] = [...reader].find(([, e]) => e.brands.length > 0) ?? [];
    if (!id || !extraction) throw new Error('no extraction');
    const [brand, ...rest] = extraction.brands;
    if (!brand) throw new Error('no brand');
    const tampered = {
      ...extraction,
      brands: [{ ...brand, phrases: ['words this answer never says'] }, ...rest],
    };
    const { problems } = phraseCheck(set.answers, new Map([[id, tampered]]));
    expect(problems).toEqual([{ answerId: id, brand: brand.name, phrase: 'words this answer never says' }]);
  });
});

describe('the D7 rule', () => {
  const scores = (precision: number, recall: number, engines = 4): EngineScore[] =>
    Array.from(
      { length: engines },
      (_, i) =>
        ({
          engine: (['chatgpt', 'gemini', 'ai_overview', 'ai_mode'] as const)[i] ?? 'chatgpt',
          group: 'all',
          precision: { count: precision, of: 1000 },
          recall: { count: recall, of: 1000 },
          sentiment: { count: 0, of: 0 },
        }) as unknown as EngineScore,
    );

  it('picks the model with more engines through the brand bars', () => {
    const pick = suggestModel(
      new Map([
        ['haiku-5.5', scores(940, 950)],
        ['gemini-2.5-flash-lite', scores(960, 920)],
      ]),
    );
    expect(pick?.model).toBe('gemini-2.5-flash-lite');
    expect(pick?.reason).toMatch(/more engines/);
  });

  it('then the higher brand F1, and gives a tie to Claude Haiku 5.5', () => {
    expect(
      suggestModel(
        new Map([
          ['haiku-5.5', scores(900, 880)],
          ['gemini-2.5-flash-lite', scores(930, 920)],
        ]),
      )?.model,
    ).toBe('gemini-2.5-flash-lite');
    const tie = suggestModel(
      new Map([
        ['haiku-5.5', scores(900, 880)],
        ['gemini-2.5-flash-lite', scores(905, 885)],
      ]),
    );
    expect(tie?.model).toBe('haiku-5.5');
    expect(tie?.reason).toMatch(/tie/);
  });

  it('suggests nothing until both models have labelled scores', () => {
    expect(suggestModel(new Map([['haiku-5.5', scores(900, 880)]]))).toBeUndefined();
    expect(
      suggestModel(
        new Map([
          ['haiku-5.5', scores(900, 880)],
          ['gemini-2.5-flash-lite', scores(0, 0).map((s) => ({ ...s, precision: { count: 0, of: 0 } }))],
        ]),
      ),
    ).toBeUndefined();
  });
});
