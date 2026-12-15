import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Engine, MetricAnswer, MetricBrand, MetricCitation } from '../../src';

/** Builders for the metric tests: answers in the shape the metric layer reads. */

export const CLIENT = 'b-corvana';
export const PIPELOOP = 'b-pipeloop';
export const BRISKLY = 'b-briskly';
export const SALESMINT = 'b-salesmint';

const NAMES: Record<string, string> = {
  [CLIENT]: 'Corvana',
  [PIPELOOP]: 'PipeLoop',
  [BRISKLY]: 'Briskly',
  [SALESMINT]: 'Salesmint',
};

/** A brand named in an answer at a position. Keys starting `name:` are untracked brands. */
export function named(key: string, position = 1, extra: Partial<MetricBrand> = {}): MetricBrand {
  const untracked = key.startsWith('name:');
  return {
    key,
    brand_id: untracked ? null : key,
    name: NAMES[key] ?? key.replace(/^name:/, ''),
    role: untracked ? 'unknown' : key === CLIENT ? 'client' : 'rival',
    position,
    sentiment: null,
    ...extra,
  };
}

export function cited(site: string, extra: Partial<MetricCitation> = {}): MetricCitation {
  return { kind: 'website', class: 'third_party', subtype: null, site, brand_id: null, ...extra };
}

export const ownCitation = (site = 'corvana.com'): MetricCitation =>
  cited(site, { class: 'own', brand_id: CLIENT });

export function answer(over: Partial<MetricAnswer> = {}): MetricAnswer {
  return {
    prompt_id: 'p1',
    engine: 'chatgpt',
    run: 1,
    status: 'ok',
    extraction: 'complete',
    model_label: 'gpt-6',
    brands: [],
    citations: [],
    ...over,
  };
}

/** n answers, the i-th made by `make(i)`. */
export const times = <T>(n: number, make: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => make(i));

/** Spreads n answers over prompts and runs: answer i is prompt i mod prompts, run (i mod 3) + 1. */
export function spread(n: number, make: (i: number) => Partial<MetricAnswer>, prompts = 1): MetricAnswer[] {
  return times(n, (i) => answer({ prompt_id: `p${i % prompts}`, run: (i % 3) + 1, ...make(i) }));
}

/** One cell: per run, the brands named and their positions (null: not named). */
export function cellAnswers(
  engine: Engine,
  positions: Readonly<Record<string, readonly (number | null)[]>>,
  prompt = 'p1',
): MetricAnswer[] {
  return [1, 2, 3].map((run) =>
    answer({
      prompt_id: prompt,
      engine,
      run,
      brands: Object.entries(positions)
        .map(([key, list]) => ({ key, position: list[run - 1] ?? null }))
        .filter((entry): entry is { key: string; position: number } => entry.position !== null)
        .map(({ key, position }) => named(key, position)),
    }),
  );
}

export interface WorkedExample {
  readonly id: string;
  readonly input: Record<string, unknown>;
  readonly expected: Record<string, unknown>;
}

const EXAMPLES = path.join(import.meta.dirname, '../../../../fixtures/spec-examples/worked-examples.json');

/** The worked examples of the requirements (fixtures/spec-examples). */
export function workedExample(id: string): WorkedExample {
  const all = (JSON.parse(readFileSync(EXAMPLES, 'utf8')) as { examples: WorkedExample[] }).examples;
  const found = all.find((example) => example.id === id);
  if (!found) throw new Error(`no worked example ${id}`);
  return found;
}

export const allExampleIds = (): string[] =>
  (JSON.parse(readFileSync(EXAMPLES, 'utf8')) as { examples: WorkedExample[] }).examples.map((e) => e.id);

/** A rate as a percentage to one decimal, the way the examples state them. */
export const pct = (value: number | null | undefined, decimals = 1): number | null =>
  value === null || value === undefined ? null : Number((value * 100).toFixed(decimals));

export const round = (value: number | null | undefined, decimals: number): number | null =>
  value === null || value === undefined ? null : Number(value.toFixed(decimals));
