import { ENGINES, type Engine } from '../scope';
import { isValid, type MetricAnswer } from './input';
import type { MetricRow } from './materialise';
import { Z_95, changeTest } from './stats';

/*
 * Model labels (SP-36; step 06 section 4.5): every result lists the labels behind it; when one
 * engine shows two labels in the same week its metrics are split by label and the change is
 * annotated, and screens, reports and alerts read the same annotation.
 */

export const MODEL_ANNOTATION_KINDS = ['two_labels', 'label_changed'] as const;
export type ModelAnnotationKind = (typeof MODEL_ANNOTATION_KINDS)[number];

export interface ModelAnnotation {
  readonly engine: Engine;
  readonly kind: ModelAnnotationKind;
  /** This week's labels. */
  readonly labels: readonly string[];
  /** Last week's labels, for a change between weeks. */
  readonly previous: readonly string[];
}

/** The disclosed labels each engine showed in valid answers, sorted. Engines that disclose none are left out. */
export function labelsByEngine(answers: readonly MetricAnswer[]): Map<Engine, string[]> {
  const byEngine = new Map<Engine, Set<string>>();
  for (const answer of answers) {
    if (!isValid(answer) || answer.model_label === null) continue;
    const labels = byEngine.get(answer.engine) ?? new Set<string>();
    labels.add(answer.model_label);
    byEngine.set(answer.engine, labels);
  }
  return new Map(
    ENGINES.filter((engine) => byEngine.has(engine)).map((engine) => [
      engine,
      [...(byEngine.get(engine) ?? [])].sort(),
    ]),
  );
}

/** Engines whose metrics must be split this week: two or more labels among their valid answers. */
export function splitEngines(answers: readonly MetricAnswer[]): Map<Engine, string[]> {
  return new Map([...labelsByEngine(answers)].filter(([, labels]) => labels.length > 1));
}

/**
 * The annotations for a week: two labels within the week, and a change from last week's labels
 * (a change point). Engines without a disclosed label (AI Overviews, AI Mode) never get one.
 */
export function modelAnnotations(
  current: ReadonlyMap<Engine, readonly string[]>,
  previous: ReadonlyMap<Engine, readonly string[]>,
): ModelAnnotation[] {
  const annotations: ModelAnnotation[] = [];
  for (const engine of ENGINES) {
    const labels = current.get(engine) ?? [];
    const before = previous.get(engine) ?? [];
    if (labels.length > 1) annotations.push({ engine, kind: 'two_labels', labels, previous: before });
    const changed =
      labels.length > 0 &&
      before.length > 0 &&
      (labels.length !== before.length || labels.some((l, i) => l !== before[i]));
    if (changed) annotations.push({ engine, kind: 'label_changed', labels, previous: before });
  }
  return annotations;
}

// Whether an engine changed its model ------------------------------------------------------------------

/**
 * How many of a week's valid answers each of an engine's labels gave, from the stored rows; empty where
 * it discloses none. A week is split by label only when there are two or more (S06-14).
 */
export function storedLabelCounts(
  rows: readonly MetricRow[],
  week: string,
  engine: Engine,
): Map<string, number> {
  const own = rows.filter(
    (row) =>
      row.grain === 'week' &&
      row.week === week &&
      row.engine === engine &&
      !row.branded &&
      row.intent === null &&
      row.language === null,
  );
  const split = own.filter((row) => row.metric === 'mention_rate' && row.model_label !== null);
  if (split.length > 0) return new Map(split.map((row) => [row.model_label ?? '', row.result.n_valid]));
  const whole = own.find((row) => row.metric === 'coverage' && row.model_label === null);
  const labels = whole?.detail?.labels;
  const only: unknown = Array.isArray(labels) && labels.length === 1 ? labels[0] : null;
  return new Map(whole && typeof only === 'string' ? [[only, whole.result.n_valid]] : []);
}

/** An engine that answers with another model than the week before. */
export interface ModelShift {
  /** The label whose part of the answers grew most, and that part now and the week before. */
  readonly label: string;
  readonly now: number;
  readonly before: number;
  /** The label most of the week before's answers had. */
  readonly previous: string;
}

/** From this part of its answers on, an engine that moves to another model has changed (S14-08). */
export const MODEL_SHIFT_MIN_SHARE = 0.1;

/**
 * Whether an engine changed its model since the week before (F7-09). Two labels in one week are not
 * enough: on 4 December 2026 Gemini gave one client's answers from two models side by side, and a steady
 * mix is how that engine answers. It has changed when no label is left of the week before, or when one
 * grew by a tenth of the answers and beyond chance.
 */
export function modelShift(
  now: ReadonlyMap<string, number>,
  before: ReadonlyMap<string, number>,
  deff: number,
): ModelShift | null {
  const total = (counts: ReadonlyMap<string, number>): number =>
    [...counts.values()].reduce((sum, count) => sum + count, 0);
  const [n, m] = [total(now), total(before)];
  if (n === 0 || m === 0) return null;
  const another = [...now.keys()].every((label) => !before.has(label));
  const [most] = [...now]
    .flatMap(([label, x]) => {
      const was = before.get(label) ?? 0;
      const grown = x / n - was / m;
      const test = changeTest({ x: was, n: m }, { x, n }, deff);
      const real = grown >= MODEL_SHIFT_MIN_SHARE - 1e-12 && test !== null && test.z_eff >= Z_95;
      return another || real ? [{ label, now: x / n, before: was / m }] : [];
    })
    .sort((a, b) => b.now - b.before - (a.now - a.before) || a.label.localeCompare(b.label));
  const [previous] = [...before].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  return most && previous ? { ...most, previous: previous[0] } : null;
}
