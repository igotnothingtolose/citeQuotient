import { ENGINES, type Engine } from '../scope';
import { isValid, type MetricAnswer } from './input';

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
