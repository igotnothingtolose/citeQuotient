import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ENGINES, SENTIMENTS, type Sentiment } from '@cq/core';
import { verbatimForm, type Extraction, type ExtractionProject } from '@cq/extraction';
import { parseCsvRecords } from '@cq/fixture-tools';
import type { CsvRow } from '@cq/week1/csv';
import { seeded, shuffled } from './random';
import type { StoredAnswer } from './stored';

/*
 * The labelling sheets and the founders' labels (step 05 section 4.6, item 1).
 *
 * - The brand sheet has one row per answer: the brands.csv matches pre-filled in order, to be
 *   corrected into the true brands in order (brands.csv names for listed brands, the answer's own
 *   spelling for any other), and marked `checked` once read.
 * - The sentiment sheet samples about 200 brand mentions, 50 per engine, for a sentiment label each.
 *
 * Labels are committed as fixtures/labels/brands.csv and fixtures/labels/sentiment.csv. Only rows
 * marked checked (brands) or given a sentiment are scored: a row nobody has read is "not checked",
 * never an empty answer (SP-35).
 */

/** Names in a sheet cell, in order. */
export const NAME_SEPARATOR = '; ';

export const BRAND_SHEET_FIELDS = [
  'answer_id',
  'engine',
  'language',
  'prompt',
  'matched',
  'chatgpt_brands',
  'brands',
  'checked',
  'notes',
  'answer',
] as const;

export const SENTIMENT_SHEET_FIELDS = [
  'answer_id',
  'engine',
  'language',
  'brand',
  'excerpt',
  'sentiment',
  'notes',
] as const;

/** Mentions sampled per engine, and how many of them come from Hindi and Hinglish answers. */
export const SAMPLE_PER_ENGINE = 50;
export const SAMPLE_NON_ENGLISH = 20;
/** At most this many sampled mentions from one answer, so the sample spreads across answers. */
const SAMPLE_PER_ANSWER = 2;
const SAMPLE_SEED = 20261204;

/** The tracked brands an extraction names, in order of first mention (doubtful matches excluded). */
const namesOf = (extraction: Extraction | undefined) =>
  (extraction?.brands ?? []).filter((brand) => brand.role !== 'unknown').map((brand) => brand.name);

/** The brand sheet's rows, pre-filled from the alias stage. */
export function brandSheet(
  answers: readonly StoredAnswer[],
  aliasStage: ReadonlyMap<string, Extraction>,
): CsvRow[] {
  return answers.map((answer) => {
    const matched = namesOf(aliasStage.get(answer.id)).join(NAME_SEPARATOR);
    return {
      answer_id: answer.id,
      engine: answer.engine,
      language: answer.language,
      prompt: answer.prompt,
      matched,
      chatgpt_brands: answer.parsed.provider_brand_entities
        .map((entity) => entity.title)
        .join(NAME_SEPARATOR),
      brands: matched,
      checked: '',
      notes: '',
      answer: answer.parsed.markdown,
    };
  });
}

/**
 * The text around a mention for a sentiment label, on one line, with the mention marked «like this»:
 * its line (a paragraph or list item), and the lines after it until there is enough to judge by,
 * cut to `before` characters before the mention and `after` after it.
 */
export function excerpt(text: string, start: number, end: number, before = 200, after = 300): string {
  let from = text.lastIndexOf('\n', start - 1) + 1;
  let to = text.indexOf('\n', end);
  if (to === -1) to = text.length;
  while (to < text.length && to - from < 160) {
    const next = text.indexOf('\n', to + 1);
    to = next === -1 ? text.length : next;
  }
  const cutBefore = start - from > before;
  const cutAfter = to - end > after;
  if (cutBefore) from = start - before;
  if (cutAfter) to = end + after;
  const flat = (part: string) => part.replace(/\s+/g, ' ');
  return [
    cutBefore ? '…' : '',
    flat(text.slice(from, start)).trimStart(),
    `«${flat(text.slice(start, end))}»`,
    flat(text.slice(end, to)).trimEnd(),
    cutAfter ? '…' : '',
  ].join('');
}

interface Mention {
  readonly answer: StoredAnswer;
  readonly brand: string;
  readonly start: number;
  readonly end: number;
}

/**
 * About 200 brand mentions for sentiment labels: per engine, 50 brand-in-answer pairs found by the
 * alias stage, 20 of them from Hindi and Hinglish answers where there are enough, at most two from
 * one answer. Seeded, so the same sample comes out every time.
 */
export function sentimentSample(
  answers: readonly StoredAnswer[],
  aliasStage: ReadonlyMap<string, Extraction>,
  seed = SAMPLE_SEED,
): CsvRow[] {
  const random = seeded(seed);
  const picked: Mention[] = [];
  for (const engine of ENGINES) {
    const mentions = answers
      .filter((answer) => answer.engine === engine)
      .flatMap((answer) =>
        (aliasStage.get(answer.id)?.brands ?? [])
          .filter((brand) => brand.role !== 'unknown' && brand.spans.length > 0)
          .map((brand): Mention => {
            const first = brand.spans.reduce((a, b) => (b.start < a.start ? b : a));
            return { answer, brand: brand.name, start: first.start, end: first.end };
          }),
      );
    const perAnswer = new Map<string, number>();
    const take = (pool: readonly Mention[], limit: number) => {
      const out: Mention[] = [];
      for (const mention of pool) {
        if (out.length >= limit) break;
        const seen = perAnswer.get(mention.answer.id) ?? 0;
        if (seen >= SAMPLE_PER_ANSWER || picked.includes(mention) || out.includes(mention)) continue;
        perAnswer.set(mention.answer.id, seen + 1);
        out.push(mention);
      }
      return out;
    };
    const other = shuffled(
      mentions.filter((mention) => mention.answer.language !== 'en'),
      random,
    );
    const english = shuffled(
      mentions.filter((mention) => mention.answer.language === 'en'),
      random,
    );
    const first = take(other, SAMPLE_NON_ENGLISH);
    const rest = take(english, SAMPLE_PER_ENGINE - first.length);
    picked.push(...first, ...rest, ...take(other, SAMPLE_PER_ENGINE - first.length - rest.length));
  }
  return picked
    .sort((a, b) => a.answer.id.localeCompare(b.answer.id) || a.start - b.start)
    .map((mention) => ({
      answer_id: mention.answer.id,
      engine: mention.answer.engine,
      language: mention.answer.language,
      brand: mention.brand,
      excerpt: excerpt(mention.answer.parsed.markdown, mention.start, mention.end),
      sentiment: '',
      notes: '',
    }));
}

// ---------------------------------------------------------------------------------------------
// Reading the labels
// ---------------------------------------------------------------------------------------------

/**
 * A brand name as labels and extractions are compared: any of a listed brand's names becomes that
 * brand's brands.csv name; any other name stays as written. Compared in the folded form the
 * verbatim rule uses (case, accents and markdown ignored).
 */
export class BrandNames {
  private readonly byAlias = new Map<string, string>();

  constructor(project: ExtractionProject) {
    for (const brand of project.brands) {
      for (const alias of [brand.name, ...brand.aliases.map((entry) => entry.alias)]) {
        const key = verbatimForm(alias);
        if (!this.byAlias.has(key)) this.byAlias.set(key, brand.name);
      }
    }
  }

  /** The name a label or extraction is scored under. */
  canonical(name: string): string {
    return this.byAlias.get(verbatimForm(name)) ?? name.trim();
  }

  /** Whether the name is one of a listed brand's names. */
  tracked(name: string): boolean {
    return this.byAlias.has(verbatimForm(name));
  }

  /** The comparison key. */
  key(name: string): string {
    return verbatimForm(this.canonical(name));
  }
}

export interface BrandLabel {
  readonly answerId: string;
  /** The true brands in order of first mention, as the labeller wrote them. */
  readonly brands: readonly string[];
}

export interface SentimentLabel {
  readonly answerId: string;
  readonly brand: string;
  readonly sentiment: Sentiment;
}

export interface Labels {
  /** Answers whose brands a person checked, by answer id. */
  readonly brands: ReadonlyMap<string, BrandLabel>;
  readonly sentiment: readonly SentimentLabel[];
}

export const NO_LABELS: Labels = { brands: new Map(), sentiment: [] };

const splitNames = (cell: string | undefined) =>
  (cell ?? '')
    .split(';')
    .map((name) => name.trim())
    .filter((name) => name !== '');

const isYes = (cell: string | undefined) =>
  ['yes', 'y', 'true', '1', 'x'].includes((cell ?? '').trim().toLowerCase());

/** brands.csv labels: rows marked checked; others are not read. */
export function readBrandLabels(text: string, known: ReadonlySet<string>): Map<string, BrandLabel> {
  const out = new Map<string, BrandLabel>();
  for (const [index, row] of parseCsvRecords(text).entries()) {
    const answerId = (row.answer_id ?? '').trim();
    if (!isYes(row.checked)) continue;
    if (!known.has(answerId))
      throw new Error(`labels/brands.csv row ${index + 2}: unknown answer "${answerId}"`);
    if (out.has(answerId))
      throw new Error(`labels/brands.csv row ${index + 2}: ${answerId} is labelled twice`);
    out.set(answerId, { answerId, brands: splitNames(row.brands) });
  }
  return out;
}

/** sentiment.csv labels: rows with a sentiment; anything but positive, neutral or negative is an error. */
export function readSentimentLabels(text: string, known: ReadonlySet<string>): SentimentLabel[] {
  const out: SentimentLabel[] = [];
  for (const [index, row] of parseCsvRecords(text).entries()) {
    const sentiment = (row.sentiment ?? '').trim().toLowerCase();
    if (sentiment === '') continue;
    const answerId = (row.answer_id ?? '').trim();
    const where = `labels/sentiment.csv row ${index + 2}`;
    if (!known.has(answerId)) throw new Error(`${where}: unknown answer "${answerId}"`);
    if (!(SENTIMENTS as readonly string[]).includes(sentiment))
      throw new Error(`${where}: sentiment "${sentiment}" is not positive, neutral or negative`);
    out.push({ answerId, brand: (row.brand ?? '').trim(), sentiment: sentiment as Sentiment });
  }
  return out;
}

/** The committed labels, or none where a file is not there yet. */
export function readLabels(dir: string, known: ReadonlySet<string>): Labels {
  const read = (file: string) => {
    const full = path.join(dir, file);
    return existsSync(full) ? readFileSync(full, 'utf8') : undefined;
  };
  const brands = read('brands.csv');
  const sentiment = read('sentiment.csv');
  return {
    brands: brands === undefined ? new Map() : readBrandLabels(brands, known),
    sentiment: sentiment === undefined ? [] : readSentimentLabels(sentiment, known),
  };
}
