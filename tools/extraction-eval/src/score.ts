import { ENGINES, EXTRACTION_GATES, type Engine } from '@cq/core';
import {
  appearsIn,
  costMicros,
  readingText,
  verbatimForm,
  type Extraction,
  type ExtractionModelId,
} from '@cq/extraction';
import { BrandNames, type Labels } from './labels';
import type { EvalSet } from './set';
import type { StoredAnswer } from './stored';

/*
 * The model test's scores per engine (step 05 section 4.6, item 3), each a count over a count so
 * the report can say how many it rests on (DR-02). A score with nothing to count is "not checked",
 * never zero (SP-35).
 */

/** English answers, the Hindi and Hinglish answers (prompts A07–A10, B07–B10, C07–C10), and all. */
export const GROUPS = [
  { key: 'all', label: 'All', has: () => true },
  { key: 'en', label: 'English', has: (answer: StoredAnswer) => answer.language === 'en' },
  { key: 'hi', label: 'Hindi and Hinglish', has: (answer: StoredAnswer) => answer.language !== 'en' },
] as const;
export type Group = (typeof GROUPS)[number]['key'];

export interface Ratio {
  readonly count: number;
  readonly of: number;
}

const ratio = (count: number, of: number): Ratio => ({ count, of });
const add = (a: Ratio, b: Ratio): Ratio => ratio(a.count + b.count, a.of + b.of);
export const share = (r: Ratio): number | undefined => (r.of === 0 ? undefined : r.count / r.of);

export interface EngineScore {
  readonly engine: Engine;
  readonly group: Group;
  readonly answers: number;
  /** Answers the model was asked about (not skipped by SP-23, not empty). */
  readonly sent: number;
  /** Answers the skip rule kept from the model. */
  readonly skipped: number;
  /** Answers left with the alias stage only: "LLM failed" or "LLM unavailable". */
  readonly aliasOnly: number;
  /** Answers with checked brand labels. */
  readonly labelled: number;
  /** Brands extracted that the labels hold, over brands extracted (labelled answers only). */
  readonly precision: Ratio;
  /** Labelled brands extracted, over labelled brands. */
  readonly recall: Ratio;
  /** The same for brands.csv's brands alone, as the simple matcher sees them. */
  readonly trackedPrecision: Ratio;
  readonly trackedRecall: Ratio;
  /** Pairs of correctly found brands in the labelled order, over such pairs. */
  readonly order: Ratio;
  /** Sentiment labels the model agrees with, over labels it gave a sentiment for. */
  readonly sentiment: Ratio;
  /** Sentiment labels in this group, compared or not. */
  readonly sentimentLabels: number;
  /** The model's phrases that pass the verbatim rule (SP-20), over all its phrases. */
  readonly phrases: Ratio;
  /** Calls whose output was valid JSON matching the schema, over calls. */
  readonly json: Ratio;
  readonly calls: number;
  /** Milliseconds per real-time call; null without calls. */
  readonly latency: { readonly median: number; readonly p90: number } | null;
  /** Tokens per call: the prompt (cached or not) and the output (thinking included). */
  readonly tokens: { readonly prompt: number; readonly cached: number; readonly output: number } | null;
  /** What the calls cost at real-time prices, and what the same calls cost through a batch. */
  readonly costMicros: number;
  readonly batchCostMicros: number;
}

/** Median and 90th percentile, nearest rank. */
function percentiles(values: readonly number[]): { median: number; p90: number } | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0;
  return { median: at(0.5), p90: at(0.9) };
}

/** Brands extracted, as scored: every brand named (tracked or not), in order of first mention. */
const extracted = (extraction: Extraction) =>
  [...extraction.brands].sort((a, b) => a.position - b.position).map((brand) => brand.name);

/** Each category's brand names, built once per scoring. */
function namesBy(set: EvalSet): (answer: StoredAnswer) => BrandNames {
  const cache = new Map<string, BrandNames>();
  return (answer) => {
    let names = cache.get(answer.category);
    if (!names) {
      const project = set.projects.get(answer.category);
      if (!project) throw new Error(`${answer.id}: no project for category "${answer.category}"`);
      names = new BrandNames(project);
      cache.set(answer.category, names);
    }
    return names;
  };
}

/** Scores one engine and language group. */
function scoreGroup(
  namesFor: (answer: StoredAnswer) => BrandNames,
  answers: readonly StoredAnswer[],
  extractions: ReadonlyMap<string, Extraction>,
  labels: Labels,
  engine: Engine,
  group: Group,
): EngineScore {
  let precision = ratio(0, 0);
  let recall = ratio(0, 0);
  let trackedPrecision = ratio(0, 0);
  let trackedRecall = ratio(0, 0);
  let order = ratio(0, 0);
  let sentiment = ratio(0, 0);
  let phrases = ratio(0, 0);
  let json = ratio(0, 0);
  let sent = 0;
  let skipped = 0;
  let aliasOnly = 0;
  let labelled = 0;
  let sentimentLabels = 0;
  let cost = 0;
  let batchCost = 0;
  const latencies: number[] = [];
  const prompt: number[] = [];
  const cached: number[] = [];
  const output: number[] = [];

  for (const answer of answers) {
    const extraction = extractions.get(answer.id);
    if (!extraction) continue;
    const names = namesFor(answer);
    const { llm } = extraction;

    if (llm.skipped) skipped += 1;
    else if (llm.calls.length > 0) sent += 1;
    if (extraction.status === 'llm_failed' || extraction.status === 'llm_unavailable') aliasOnly += 1;
    json = add(json, ratio(llm.answeredBy === null ? 0 : 1, llm.calls.length));
    for (const call of llm.calls) {
      cost += call.costMicros;
      batchCost += costMicros(call.model, call.model, 'batch', call.usage);
      if (call.latencyMs !== null) latencies.push(call.latencyMs);
      prompt.push(call.usage.inputTokens + call.usage.cacheReadTokens + call.usage.cacheWriteTokens);
      cached.push(call.usage.cacheReadTokens);
      output.push(call.usage.outputTokens);
    }
    if (llm.output) {
      const normalised = verbatimForm(readingText(answer.parsed.markdown));
      for (const phrase of llm.output.brands.flatMap((brand) => brand.phrases)) {
        phrases = add(phrases, ratio(appearsIn(normalised, phrase.trim()) ? 1 : 0, 1));
      }
    }

    const label = labels.brands.get(answer.id);
    if (label) {
      labelled += 1;
      const predicted = [...new Set(extracted(extraction).map((name) => names.key(name)))];
      const truth = [...new Set(label.brands.map((name) => names.key(name)))];
      const isTracked = (key: string) => names.tracked(key);
      const hits = predicted.filter((key) => truth.includes(key));
      precision = add(precision, ratio(hits.length, predicted.length));
      recall = add(recall, ratio(hits.length, truth.length));
      const trackedPredicted = predicted.filter(isTracked);
      const trackedTruth = truth.filter(isTracked);
      const trackedHits = trackedPredicted.filter((key) => trackedTruth.includes(key));
      trackedPrecision = add(trackedPrecision, ratio(trackedHits.length, trackedPredicted.length));
      trackedRecall = add(trackedRecall, ratio(trackedHits.length, trackedTruth.length));
      for (let i = 0; i < hits.length; i += 1) {
        for (let j = i + 1; j < hits.length; j += 1) {
          // `hits` follows the extraction's order: the pair agrees when the labels have it the same way.
          const a = truth.indexOf(hits[i] ?? '');
          const b = truth.indexOf(hits[j] ?? '');
          order = add(order, ratio(a < b ? 1 : 0, 1));
        }
      }
    }

    for (const item of labels.sentiment.filter((candidate) => candidate.answerId === answer.id)) {
      sentimentLabels += 1;
      const brand = extraction.brands.find(
        (candidate) => names.key(candidate.name) === names.key(item.brand),
      );
      if (brand?.sentiment) sentiment = add(sentiment, ratio(brand.sentiment === item.sentiment ? 1 : 0, 1));
    }
  }

  const mean = (values: readonly number[]) =>
    values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
  return {
    engine,
    group,
    answers: answers.filter((answer) => extractions.has(answer.id)).length,
    sent,
    skipped,
    aliasOnly,
    labelled,
    precision,
    recall,
    trackedPrecision,
    trackedRecall,
    order,
    sentiment,
    sentimentLabels,
    phrases,
    json,
    calls: prompt.length,
    latency: percentiles(latencies),
    tokens: prompt.length === 0 ? null : { prompt: mean(prompt), cached: mean(cached), output: mean(output) },
    costMicros: cost,
    batchCostMicros: batchCost,
  };
}

/** Every engine's scores, in each language group. */
export function score(
  set: EvalSet,
  extractions: ReadonlyMap<string, Extraction>,
  labels: Labels,
): EngineScore[] {
  const namesFor = namesBy(set);
  return ENGINES.flatMap((engine) =>
    GROUPS.map((group) =>
      scoreGroup(
        namesFor,
        set.answers.filter((answer) => answer.engine === engine && group.has(answer)),
        extractions,
        labels,
        engine,
        group.key,
      ),
    ),
  );
}

export type Verdict = 'meets' | 'below' | 'not checked';

/** The gates of section 4.7, judged before rounding. */
export function gates(s: EngineScore): { brands: Verdict; sentiment: Verdict } {
  const p = share(s.precision);
  const r = share(s.recall);
  const a = share(s.sentiment);
  return {
    brands:
      p === undefined || r === undefined
        ? 'not checked'
        : p >= EXTRACTION_GATES.brandPrecision && r >= EXTRACTION_GATES.brandRecall
          ? 'meets'
          : 'below',
    sentiment: a === undefined ? 'not checked' : a >= EXTRACTION_GATES.sentimentAgreement ? 'meets' : 'below',
  };
}

/** Precision and recall's harmonic mean. */
const f1 = (precision: Ratio, recall: Ratio): number | undefined => {
  const p = share(precision);
  const r = share(recall);
  return p === undefined || r === undefined || p + r === 0 ? undefined : (2 * p * r) / (p + r);
};

/** Within this many points of brand F1, two models tie (D7: a tie goes to Claude Haiku 5.5). */
export const TIE_POINTS = 1;

export interface Suggestion {
  readonly model: ExtractionModelId;
  readonly reason: string;
}

/**
 * The rule D7 names, applied to the figures: the more accurate model, and on a tie Claude Haiku
 * 5.5. More accurate is more engines through both brand bars, then the higher brand F1 over all
 * labelled answers; within one point of F1 is a tie. Undefined until both models have labelled
 * scores. The decision stays the founders'.
 */
export function suggestModel(
  scores: ReadonlyMap<ExtractionModelId, readonly EngineScore[]>,
): Suggestion | undefined {
  const figures = [...scores].map(([model, list]) => {
    const all = list.filter((s) => s.group === 'all');
    const precision = all.reduce((sum, s) => add(sum, s.precision), ratio(0, 0));
    const recall = all.reduce((sum, s) => add(sum, s.recall), ratio(0, 0));
    return {
      model,
      passing: all.filter((s) => gates(s).brands === 'meets').length,
      f1: f1(precision, recall),
    };
  });
  if (figures.length < 2 || figures.some((figure) => figure.f1 === undefined)) return undefined;
  const [a, b] = [...figures].sort((x, y) => y.passing - x.passing || (y.f1 ?? 0) - (x.f1 ?? 0));
  if (!a || !b) return undefined;
  const points = 100 * ((a.f1 ?? 0) - (b.f1 ?? 0));
  if (a.passing === b.passing && points < TIE_POINTS) {
    return {
      model: 'haiku-5.5',
      reason: `a tie (${a.passing} engines through the brand bars each, brand F1 within ${TIE_POINTS} point): Claude Haiku 5.5, whose calls the plan's API credits pay`,
    };
  }
  return {
    model: a.model,
    reason:
      a.passing === b.passing
        ? `higher brand F1 (${(100 * (a.f1 ?? 0)).toFixed(1)}% against ${(100 * (b.f1 ?? 0)).toFixed(1)}%)`
        : `more engines through the brand bars (${a.passing} against ${b.passing})`,
  };
}

export interface PhraseProblem {
  readonly answerId: string;
  readonly brand: string;
  readonly phrase: string;
}

/**
 * The verbatim check (acceptance, SP-20): every phrase and claim quote an extraction keeps must
 * appear word for word in its answer. Returns the ones that do not; empty is a pass.
 */
export function phraseCheck(
  answers: readonly StoredAnswer[],
  extractions: ReadonlyMap<string, Extraction>,
): { readonly checked: number; readonly problems: readonly PhraseProblem[] } {
  let checked = 0;
  const problems: PhraseProblem[] = [];
  for (const answer of answers) {
    const extraction = extractions.get(answer.id);
    if (!extraction) continue;
    const normalised = verbatimForm(readingText(answer.parsed.markdown));
    const kept = [
      ...extraction.brands.flatMap((brand) => brand.phrases.map((phrase) => ({ brand: brand.name, phrase }))),
      ...extraction.claims.map((claim) => ({ brand: `claim: ${claim.factField}`, phrase: claim.quote })),
    ];
    for (const item of kept) {
      checked += 1;
      if (!appearsIn(normalised, item.phrase)) problems.push({ answerId: answer.id, ...item });
    }
  }
  return { checked, problems };
}
