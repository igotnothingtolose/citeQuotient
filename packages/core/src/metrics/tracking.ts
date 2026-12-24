import { CITATION_CLASSES, type CitationClass, type SourceSubtype } from '../citations';
import { ENGINES, type Engine } from '../scope';
import type { Sentiment } from '../extraction';
import { answersState, basisOf, brandsOnce, isReturned, isValid, namedIn, type MetricAnswer } from './input';
import {
  BOOTSTRAP_MIN_PROMPTS,
  DEFAULT_RHO,
  bootstrapRatio,
  designEffect,
  momentsOf,
  wilsonWithDesignEffect,
  type Moments,
} from './stats';
import { numberValue, stateValue, type Interval, type MetricState, type MetricValue } from './value';

/*
 * F2's tracking metrics and F3's evidence metrics (step 06 section 4.3; F2-09, F2-10, F2-18,
 * F2-19, F3-11). Each takes the answers in scope (one prompt on one engine for a cell, or every
 * prompt of a roll-up) and returns a MetricValue: the value with its range across the 3 runs, the
 * prompt-level bootstrap interval for totals over 20 or more prompts, the Wilson interval with the
 * design effect for rates, and what it is based on; or a named state.
 */

/** ρ per engine (section 4.4); engines not yet measured use the requirements' default. */
export type RhoByEngine = Partial<Readonly<Record<Engine, number>>>;

export interface MetricOptions {
  readonly rho?: RhoByEngine;
  /** False skips the prompt-level bootstrap (for internal estimates that only need the value). */
  readonly bootstrap?: boolean;
}

/** The design effect for answers from several engines: each engine's DEFF, weighted by its valid answers. */
export function designEffectFor(answers: readonly MetricAnswer[], rho: RhoByEngine = {}): number {
  const valid = answers.filter(isValid);
  return designEffectOf(
    Object.fromEntries(
      ENGINES.map((engine) => [engine, valid.filter((answer) => answer.engine === engine).length]),
    ),
    rho,
  );
}

/** The same from each engine's count of valid answers, which is what the stored rows hold (step 14). */
export function designEffectOf(valid: Partial<Record<Engine, number>>, rho: RhoByEngine = {}): number {
  const all = ENGINES.reduce((total, engine) => total + (valid[engine] ?? 0), 0);
  if (all === 0) return designEffect(DEFAULT_RHO);
  return (
    ENGINES.reduce(
      (total, engine) => total + (valid[engine] ?? 0) * designEffect(rho[engine] ?? DEFAULT_RHO),
      0,
    ) / all
  );
}

/** One answer's part of a ratio; null when the answer is not in the ratio's base. */
interface Part {
  readonly numerator: number;
  readonly denominator: number;
}

interface RatioSpec {
  readonly part: (answer: MetricAnswer) => Part | null;
  /** The state when no answer is in the base. */
  readonly empty: MetricState;
  /** A share of trials, which gets a Wilson interval; averages do not. */
  readonly proportion: boolean;
  /** Overrides the empty state, for example "not enough mentions" under a minimum base. */
  readonly minimum?: { readonly base: number; readonly state: MetricState };
}

function addPart<K>(sums: Map<K, Part>, key: K, part: Part): void {
  const known = sums.get(key);
  sums.set(key, {
    numerator: (known?.numerator ?? 0) + part.numerator,
    denominator: (known?.denominator ?? 0) + part.denominator,
  });
}

function ratioMetric(answers: readonly MetricAnswer[], spec: RatioSpec, options: MetricOptions): MetricValue {
  const basis = basisOf(answers);
  const state = answersState(answers);
  if (state) return stateValue(state, basis);

  const byRun = new Map<number, Part>();
  const byPrompt = new Map<string, Part>();
  let numerator = 0;
  let denominator = 0;
  let base = 0;
  for (const answer of answers) {
    if (!isValid(answer)) continue;
    const part = spec.part(answer);
    if (!part) continue;
    base += 1;
    numerator += part.numerator;
    denominator += part.denominator;
    addPart(byRun, answer.run, part);
    addPart(byPrompt, answer.prompt_id, part);
  }
  if (denominator <= 0) return stateValue(spec.empty, basis);
  if (spec.minimum && base < spec.minimum.base) return stateValue(spec.minimum.state, basis);

  const value = numerator / denominator;
  const runValues = [...byRun.values()]
    .filter((sums) => sums.denominator > 0)
    .map((sums) => sums.numerator / sums.denominator);
  const clusters = [...byPrompt.values()];
  const bootstrap =
    options.bootstrap !== false && clusters.length >= BOOTSTRAP_MIN_PROMPTS ? bootstrapRatio(clusters) : null;
  const range: Interval | null =
    runValues.length > 0 ? [Math.min(...runValues), Math.max(...runValues)] : null;
  return numberValue(
    {
      value,
      numerator,
      denominator,
      range,
      bootstrap,
      interval: spec.proportion
        ? wilsonWithDesignEffect(value, denominator, designEffectFor(answers, options.rho))
        : null,
    },
    basis,
  );
}

/** MR = valid answers naming the brand ÷ valid answers. */
export function mentionRate(
  answers: readonly MetricAnswer[],
  brandKey: string,
  options: MetricOptions = {},
): MetricValue {
  return ratioMetric(
    answers,
    {
      part: (answer) => ({ numerator: namedIn(answer, brandKey) ? 1 : 0, denominator: 1 }),
      empty: 'not_checked',
      proportion: true,
    },
    options,
  );
}

/**
 * SoV_b = M_b ÷ Σ M_k, each brand counted at most once per answer, every brand the answers name
 * included (untracked ones too). The position-weighted variant counts a mention at position p as
 * 1/p. "Not mentioned" when the answers name no brand at all.
 */
export function shareOfVoice(
  answers: readonly MetricAnswer[],
  brandKey: string,
  options: MetricOptions & { readonly weighted?: boolean } = {},
): MetricValue {
  const weight = (position: number): number => (options.weighted ? 1 / position : 1);
  return ratioMetric(
    answers,
    {
      part: (answer) => {
        const brands = brandsOnce(answer);
        const brand = brands.find((entry) => entry.key === brandKey);
        return {
          numerator: brand ? weight(brand.position) : 0,
          denominator: brands.reduce((total, entry) => total + weight(entry.position), 0),
        };
      },
      empty: 'not_mentioned',
      proportion: !options.weighted,
    },
    options,
  );
}

/**
 * The share of voice of every brand not listed (F1-14): a report's "Other brands" row, from the same
 * mentions as `shareOfVoice`, so the rows of a table add up to the whole.
 */
export function otherBrandsShare(
  answers: readonly MetricAnswer[],
  listedKeys: readonly string[],
  options: MetricOptions = {},
): MetricValue {
  const listed = new Set(listedKeys);
  return ratioMetric(
    answers,
    {
      part: (answer) => {
        const brands = brandsOnce(answer);
        return {
          numerator: brands.filter((brand) => !listed.has(brand.key)).length,
          denominator: brands.length,
        };
      },
      empty: 'not_mentioned',
      proportion: true,
    },
    options,
  );
}

/**
 * Average position over the answers that name the brand (F2-18): shown only beside mention rate;
 * "not mentioned" when no answer names it, never zero.
 */
export function averagePosition(
  answers: readonly MetricAnswer[],
  brandKey: string,
  options: MetricOptions = {},
): MetricValue {
  return ratioMetric(
    answers,
    {
      part: (answer) => {
        const brand = namedIn(answer, brandKey);
        return brand ? { numerator: brand.position, denominator: 1 } : null;
      },
      empty: 'not_mentioned',
      proportion: false,
    },
    options,
  );
}

/** The positions behind an average position, for its change test. */
export function positionMoments(answers: readonly MetricAnswer[], brandKey: string): Moments {
  return momentsOf(
    answers
      .filter(isValid)
      .map((answer) => namedIn(answer, brandKey)?.position)
      .filter((position): position is number => position !== undefined),
  );
}

const citesOwn = (answer: MetricAnswer): boolean =>
  answer.citations.some((citation) => citation.class === 'own');

/**
 * Citation rate = answers citing an own URL or the client's business profile ÷ answers showing
 * sources. Answers without sources leave the base; "not checked" when none showed any.
 */
export function citationRate(answers: readonly MetricAnswer[], options: MetricOptions = {}): MetricValue {
  return ratioMetric(
    answers,
    {
      part: (answer) =>
        answer.citations.length === 0 ? null : { numerator: citesOwn(answer) ? 1 : 0, denominator: 1 },
      empty: 'not_checked',
      proportion: true,
    },
    options,
  );
}

/** Citation share = citations of own URLs and the client's profile ÷ all citations. */
export function citationShare(answers: readonly MetricAnswer[], options: MetricOptions = {}): MetricValue {
  return ratioMetric(
    answers,
    {
      part: (answer) =>
        answer.citations.length === 0
          ? null
          : {
              numerator: answer.citations.filter((citation) => citation.class === 'own').length,
              denominator: answer.citations.length,
            },
      empty: 'not_checked',
      proportion: true,
    },
    options,
  );
}

/** Sentiment shares need this many mentions with a sentiment; below it they read "not enough mentions". */
export const SENTIMENT_MIN_MENTIONS = 20;

/**
 * Sentiment share = mentions labelled with the sentiment ÷ mentions of the brand that carry a
 * sentiment. "Not mentioned" when no answer names the brand; "not checked" when none of its
 * mentions has a sentiment (the LLM failed or was unavailable); "not enough mentions" under 20.
 */
export function sentimentShare(
  answers: readonly MetricAnswer[],
  brandKey: string,
  sentiment: Sentiment,
  options: MetricOptions = {},
): MetricValue {
  const mentioned = answers.some((answer) => isValid(answer) && namedIn(answer, brandKey));
  return ratioMetric(
    answers,
    {
      part: (answer) => {
        const label = namedIn(answer, brandKey)?.sentiment;
        return label ? { numerator: label === sentiment ? 1 : 0, denominator: 1 } : null;
      },
      empty: mentioned ? 'not_checked' : 'not_mentioned',
      proportion: true,
      minimum: { base: SENTIMENT_MIN_MENTIONS, state: 'not_enough_mentions' },
    },
    options,
  );
}

/** A phrase and how many valid answers use it about a brand. */
export interface PhraseCount {
  readonly text: string;
  readonly count: number;
}

/** How many phrases a brand's description keeps (F2-13): the most used first. */
export const TOP_PHRASES = 10;

/**
 * The phrases answers use about a brand (F2-13), most used first: each counted once per valid
 * answer that uses it. Phrases are word for word (SP-20); the same words in other capitals count
 * together, written as most answers write them.
 */
export function phraseCounts(
  answers: readonly MetricAnswer[],
  brandKey: string,
  limit: number = TOP_PHRASES,
): PhraseCount[] {
  const counts = new Map<string, { count: number; forms: Map<string, number> }>();
  for (const answer of answers) {
    if (!isValid(answer)) continue;
    const used = new Map<string, string>();
    for (const brand of answer.brands) {
      if (brand.key !== brandKey) continue;
      for (const phrase of brand.phrases ?? []) {
        const text = phrase.trim().replace(/\s+/g, ' ');
        if (text !== '' && !used.has(text.toLowerCase())) used.set(text.toLowerCase(), text);
      }
    }
    for (const [key, text] of used) {
      const entry = counts.get(key) ?? { count: 0, forms: new Map<string, number>() };
      entry.count += 1;
      entry.forms.set(text, (entry.forms.get(text) ?? 0) + 1);
      counts.set(key, entry);
    }
  }
  const written = (forms: ReadonlyMap<string, number>): string =>
    [...forms].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0]?.[0] ?? '';
  return [...counts.values()]
    .map((entry) => ({ text: written(entry.forms), count: entry.count }))
    .sort((a, b) => b.count - a.count || a.text.localeCompare(b.text))
    .slice(0, limit);
}

/**
 * Cited but not named = answers citing an own URL without naming the brand ÷ answers citing an
 * own URL (F3-11). "Not checked" when no answer cites an own URL.
 */
export function citedNotNamed(
  answers: readonly MetricAnswer[],
  clientKey: string,
  options: MetricOptions = {},
): MetricValue {
  return ratioMetric(
    answers,
    {
      part: (answer) =>
        citesOwn(answer) ? { numerator: namedIn(answer, clientKey) ? 0 : 1, denominator: 1 } : null,
      empty: 'not_checked',
      proportion: true,
    },
    options,
  );
}

/** Coverage = answers returned ÷ answers requested (F2-18); "not checked" when nothing was requested. */
export function coverage(answers: readonly MetricAnswer[]): MetricValue {
  const basis = basisOf(answers);
  if (answers.length === 0) return stateValue('not_checked', basis);
  const returned = answers.filter(isReturned).length;
  const byRun = new Map<number, { returned: number; requested: number }>();
  for (const answer of answers) {
    const sums = byRun.get(answer.run) ?? { returned: 0, requested: 0 };
    byRun.set(answer.run, {
      returned: sums.returned + (isReturned(answer) ? 1 : 0),
      requested: sums.requested + 1,
    });
  }
  const runs = [...byRun.values()].map((sums) => sums.returned / sums.requested);
  return numberValue(
    {
      value: returned / answers.length,
      numerator: returned,
      denominator: answers.length,
      range: [Math.min(...runs), Math.max(...runs)],
    },
    basis,
  );
}

/** Coverage per engine, the way the screens show it. */
export const coverageByEngine = (answers: readonly MetricAnswer[]): Record<Engine, MetricValue> =>
  Object.fromEntries(
    ENGINES.map((engine) => [engine, coverage(answers.filter((answer) => answer.engine === engine))]),
  ) as Record<Engine, MetricValue>;

/** The source types of F3's source mix: business profiles apart, websites by class. */
export const SOURCE_TYPES = ['business_profile', ...CITATION_CLASSES] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export interface SourceMix {
  /** Domains counted, each once per answer. */
  readonly total: number;
  readonly byType: Readonly<Record<SourceType, number>>;
  /** Third-party domains by kind of source (F3-06), "other" for none. */
  readonly bySubtype: Readonly<Record<SourceSubtype | 'other', number>>;
  readonly shares: Readonly<Record<SourceType, number>> | null;
}

/**
 * Source mix = citations of each type ÷ all citations, a domain counted once per answer (F3-11).
 * Business profiles form their own type, as in F3's example; websites go by class.
 */
export function sourceMix(answers: readonly MetricAnswer[]): SourceMix {
  const byType: Record<SourceType, number> = {
    business_profile: 0,
    own: 0,
    rival: 0,
    community: 0,
    third_party: 0,
  };
  const bySubtype: Record<SourceSubtype | 'other', number> = {
    review_site: 0,
    news: 0,
    directory: 0,
    marketplace: 0,
    other: 0,
  };
  let total = 0;
  for (const answer of answers) {
    if (!isValid(answer)) continue;
    const seen = new Map<string, { kind: string; class: CitationClass; subtype: SourceSubtype | null }>();
    for (const citation of answer.citations) if (!seen.has(citation.site)) seen.set(citation.site, citation);
    for (const citation of seen.values()) {
      total += 1;
      const type: SourceType = citation.kind === 'business_profile' ? 'business_profile' : citation.class;
      byType[type] += 1;
      if (type === 'third_party') bySubtype[citation.subtype ?? 'other'] += 1;
    }
  }
  const shares =
    total === 0
      ? null
      : (Object.fromEntries(SOURCE_TYPES.map((type) => [type, byType[type] / total])) as Record<
          SourceType,
          number
        >);
  return { total, byType, bySubtype, shares };
}

/** J(A, B) = |A ∩ B| ÷ |A ∪ B|; null when both sets are empty. */
export function jaccard(a: Iterable<string>, b: Iterable<string>): number | null {
  const left = new Set(a);
  const right = new Set(b);
  const union = new Set([...left, ...right]);
  if (union.size === 0) return null;
  let both = 0;
  for (const item of left) if (right.has(item)) both += 1;
  return both / union.size;
}

export interface RunAgreement {
  /** Valid runs that name the brand: "named in k of 3 runs". */
  readonly k: number;
  /** Valid runs in the comparison. */
  readonly of: number;
  /** Mean Jaccard overlap of cited domains over every pair of valid runs that cite something. */
  readonly sourceOverlap: number | null;
}

/**
 * Run agreement for one prompt on one engine (F3-11): presence as k of 3, and source overlap. A run
 * that shows no sources is left out of the overlap, as it is out of citation denominators (F3-13):
 * pairing it with a run that cites something would read as 0% overlap, not as "no sources shown".
 */
export function runAgreement(answers: readonly MetricAnswer[], brandKey: string): RunAgreement {
  const valid = answers.filter(isValid);
  const domains = valid
    .map((answer) => answer.citations.map((citation) => citation.site))
    .filter((sites) => sites.length > 0);
  const overlaps: number[] = [];
  for (let i = 0; i < domains.length; i++) {
    for (let j = i + 1; j < domains.length; j++) {
      const overlap = jaccard(domains[i] ?? [], domains[j] ?? []);
      if (overlap !== null) overlaps.push(overlap);
    }
  }
  return {
    k: valid.filter((answer) => namedIn(answer, brandKey)).length,
    of: valid.length,
    sourceOverlap: overlaps.length === 0 ? null : overlaps.reduce((a, b) => a + b, 0) / overlaps.length,
  };
}

/** Positions by first mention (F3-11): rank by character offset, ties by name, as step 05 stores them. */
export function rankByFirstMention<T extends { readonly name: string; readonly first_offset: number }>(
  brands: readonly T[],
): (T & { readonly position: number })[] {
  return [...brands]
    .sort((a, b) => a.first_offset - b.first_offset || a.name.localeCompare(b.name))
    .map((brand, index) => ({ ...brand, position: index + 1 }));
}
