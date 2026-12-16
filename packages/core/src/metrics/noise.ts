import { ENGINES, type Engine } from '../scope';
import { brandsOnce, isValid, type MetricAnswer } from './input';
import { DEFAULT_RHO, designEffect, standardDeviation } from './stats';
import { averagePosition, citationRate, citationShare, mentionRate, shareOfVoice } from './tracking';
import type { MetricValue } from './value';

/*
 * Noise parameters (step 06 section 4.4; F7-10): ρ per engine, the intraclass correlation of
 * run-level brand presence within prompt, engine and week; σ_repeat per engine and metric, the
 * standard deviation of week-to-week changes of a project-level value across the repeat. Estimated
 * first from the 4-week repeat, then monthly as repeat data grows. Until then DEFF is 2.2 and
 * share-of-voice alerts stay in their learning state.
 */

/** The metrics whose week-to-week noise is measured: the four headline tiles and citation share. */
export const NOISE_METRICS = [
  'mention_rate',
  'share_of_voice',
  'average_position',
  'citation_rate',
  'citation_share',
] as const;
export type NoiseMetric = (typeof NOISE_METRICS)[number];

/** Noise parameters for one engine, or for every engine together ("all"). */
export type NoiseEngine = Engine | 'all';

/** Weeks of data before an estimate is stored (section 4.4: first estimated after week 4). */
export const NOISE_MIN_WEEKS = 4;

/** One estimate, as `noise_params` stores it. */
export interface NoiseEstimate {
  readonly engine: NoiseEngine;
  readonly metric: NoiseMetric;
  /** ρ for the engine (the same for each of its metrics); null when too few clusters. */
  readonly rho: number | null;
  /** σ_repeat in the metric's own unit (rates as fractions, position in places); null when too few changes. */
  readonly sigma: number | null;
  /** Clusters behind ρ and week-to-week changes behind σ. */
  readonly rho_clusters: number;
  readonly sigma_changes: number;
  readonly weeks: number;
}

/**
 * One-way ANOVA intraclass correlation ICC(1) for clusters of 0/1 outcomes (or any numbers):
 * ρ = (MSB − MSW) ÷ (MSB + (n₀ − 1)·MSW), with n₀ the adjusted mean cluster size. Clipped to
 * 0–1. Null with fewer than 2 clusters of at least 2 values, or no variation at all.
 */
export function intraclassCorrelation(clusters: readonly (readonly number[])[]): number | null {
  const groups = clusters.filter((cluster) => cluster.length >= 2);
  const k = groups.length;
  if (k < 2) return null;
  const total = groups.reduce((sum, cluster) => sum + cluster.length, 0);
  const grand = groups.reduce((sum, cluster) => sum + cluster.reduce((a, b) => a + b, 0), 0) / total;
  let between = 0;
  let within = 0;
  for (const cluster of groups) {
    const clusterMean = cluster.reduce((a, b) => a + b, 0) / cluster.length;
    between += cluster.length * (clusterMean - grand) ** 2;
    for (const value of cluster) within += (value - clusterMean) ** 2;
  }
  const msb = between / (k - 1);
  const msw = total - k > 0 ? within / (total - k) : 0;
  const n0 = (total - groups.reduce((sum, cluster) => sum + cluster.length ** 2, 0) / total) / (k - 1);
  const denominator = msb + (n0 - 1) * msw;
  if (!(denominator > 0)) return null;
  return Math.min(1, Math.max(0, (msb - msw) / denominator));
}

/**
 * σ of week-to-week changes, pooled over several weekly series (one per project and brand):
 * the sample standard deviation of every change between consecutive weeks that both have a value.
 */
export function sigmaOfChanges(series: readonly (readonly (number | null)[])[]): {
  readonly sigma: number | null;
  readonly changes: number;
} {
  const changes: number[] = [];
  for (const values of series) {
    for (let i = 1; i < values.length; i++) {
      const before = values[i - 1];
      const after = values[i];
      if (before !== null && before !== undefined && after !== null && after !== undefined)
        changes.push(after - before);
    }
  }
  return { sigma: standardDeviation(changes), changes: changes.length };
}

/** A group of answers tracked together: one project (or one repeat category) and its brands. */
export interface NoiseGroup {
  readonly id: string;
  /** The client's key; its citation rate and share follow the group's own-domain classes. */
  readonly clientKey: string | null;
  /** Every tracked brand whose series count: the client and its rivals. */
  readonly brandKeys: readonly string[];
}

/** One answer of the repeat, with the group and week it belongs to. */
export interface NoiseAnswer {
  readonly group: string;
  /** The week's Monday, `YYYY-MM-DD`. */
  readonly week: string;
  /** Branded prompts are left out, as in the headline numbers (F2-04). */
  readonly branded: boolean;
  readonly answer: MetricAnswer;
}

const valueOf = (metric: MetricValue): number | null => metric.value;

/** Internal estimates need only the value, not the bootstrap range. */
const QUICK = { bootstrap: false } as const;

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * ρ's clusters for one group: one per prompt, engine, week and tracked brand, holding the brand's
 * presence (0 or 1) in each valid run. Only brands named at least once on that prompt and engine
 * during the period count, so the brands a prompt never brings up do not inflate ρ.
 */
function rhoClusters(answers: readonly NoiseAnswer[], group: NoiseGroup): number[][] {
  const cells = new Map<string, { readonly place: string; readonly answers: MetricAnswer[] }>();
  const named = new Map<string, Set<string>>();
  for (const entry of answers) {
    if (!isValid(entry.answer)) continue;
    const place = `${entry.answer.prompt_id}\u0000${entry.answer.engine}`;
    const brands = named.get(place) ?? new Set<string>();
    for (const brand of brandsOnce(entry.answer)) brands.add(brand.key);
    named.set(place, brands);
    if (entry.branded) continue;
    const key = `${place}\u0000${entry.week}`;
    const cell = cells.get(key);
    if (cell) cell.answers.push(entry.answer);
    else cells.set(key, { place, answers: [entry.answer] });
  }
  const clusters: number[][] = [];
  for (const cell of cells.values()) {
    const seen = named.get(cell.place) ?? new Set<string>();
    for (const key of group.brandKeys) {
      if (!seen.has(key)) continue;
      clusters.push(
        cell.answers.map((answer) => (brandsOnce(answer).some((brand) => brand.key === key) ? 1 : 0)),
      );
    }
  }
  return clusters;
}

const metricValueOf = (metric: NoiseMetric, answers: readonly MetricAnswer[], key: string): number | null => {
  switch (metric) {
    case 'mention_rate':
      return valueOf(mentionRate(answers, key, QUICK));
    case 'share_of_voice':
      return valueOf(shareOfVoice(answers, key, QUICK));
    case 'average_position':
      return valueOf(averagePosition(answers, key, QUICK));
    case 'citation_rate':
      return valueOf(citationRate(answers, QUICK));
    case 'citation_share':
      return valueOf(citationShare(answers, QUICK));
  }
};

/**
 * σ's weekly series for one group and metric: one per tracked brand, or for citations one for the
 * client. A series with no value above zero in the period (a brand never named, a client never
 * cited) says nothing about how values move, so it is left out.
 */
function weeklySeries(
  answers: readonly NoiseAnswer[],
  group: NoiseGroup,
  weeks: readonly string[],
  metric: NoiseMetric,
): (number | null)[][] {
  const byWeek = new Map<string, MetricAnswer[]>();
  for (const entry of answers) if (!entry.branded) pushTo(byWeek, entry.week, entry.answer);
  const weekly = weeks.map((week) => byWeek.get(week) ?? []);
  const citations = metric === 'citation_rate' || metric === 'citation_share';
  const keys = citations ? (group.clientKey === null ? [] : [group.clientKey]) : group.brandKeys;
  const series: (number | null)[][] = [];
  for (const key of keys) {
    const values = weekly.map((week) => (week.length === 0 ? null : metricValueOf(metric, week, key)));
    if (values.some((value) => value !== null && value > 0)) series.push(values);
  }
  return series;
}

/** What one group adds to the estimates: per engine, its ρ clusters and its weekly series per metric. */
export interface NoiseParts {
  readonly clusters: ReadonlyMap<Engine, readonly (readonly number[])[]>;
  /** Keyed by engine (or "all") and metric. */
  readonly series: ReadonlyMap<string, readonly (readonly (number | null)[])[]>;
}

const partKey = (engine: NoiseEngine, metric: NoiseMetric): string => `${engine}\u0000${metric}`;

/**
 * One group's part of the estimates, so they can be built a project at a time and the monthly job
 * never holds every workspace's answers at once. `weeks` is the whole period's list of weeks.
 */
export function noisePartsOf(
  answers: readonly NoiseAnswer[],
  group: NoiseGroup,
  weeks: readonly string[],
): NoiseParts {
  const own = answers.filter((entry) => entry.group === group.id);
  const clusters = new Map<Engine, number[][]>();
  const series = new Map<string, (number | null)[][]>();
  for (const engine of [...ENGINES, 'all'] as const) {
    const scoped = engine === 'all' ? own : own.filter((entry) => entry.answer.engine === engine);
    if (engine !== 'all') clusters.set(engine, rhoClusters(scoped, group));
    for (const metric of NOISE_METRICS)
      series.set(partKey(engine, metric), weeklySeries(scoped, group, weeks, metric));
  }
  return { clusters, series };
}

/** The estimates from every group's part: ρ per engine (all engines' clusters for "all"), σ per engine and metric. */
export function estimatesFrom(parts: readonly NoiseParts[], weeks: number): NoiseEstimate[] {
  const estimates: NoiseEstimate[] = [];
  for (const engine of [...ENGINES, 'all'] as const) {
    const engines = engine === 'all' ? ENGINES : [engine];
    const clusters = parts.flatMap((part) => engines.flatMap((each) => part.clusters.get(each) ?? []));
    const rho = intraclassCorrelation(clusters);
    const rhoClusterCount = clusters.filter((cluster) => cluster.length >= 2).length;
    for (const metric of NOISE_METRICS) {
      const { sigma, changes } = sigmaOfChanges(
        parts.flatMap((part) => part.series.get(partKey(engine, metric)) ?? []),
      );
      estimates.push({
        engine,
        metric,
        rho,
        sigma,
        rho_clusters: rhoClusterCount,
        sigma_changes: changes,
        weeks,
      });
    }
  }
  return estimates;
}

/**
 * Every estimate for a set of answers: per engine and for all engines together, each metric's σ,
 * with the engine's ρ. The caller stores them once `weeks` reaches NOISE_MIN_WEEKS.
 */
export function estimateNoise(
  answers: readonly NoiseAnswer[],
  groups: readonly NoiseGroup[],
): NoiseEstimate[] {
  const weeks = [...new Set(answers.map((entry) => entry.week))].sort();
  return estimatesFrom(
    groups.map((group) => noisePartsOf(answers, group, weeks)),
    weeks.length,
  );
}

/** The stored parameters a computation reads: ρ per engine and σ per engine and metric. */
export interface NoiseParams {
  readonly rho: Partial<Readonly<Record<Engine, number>>>;
  readonly sigma: (engine: NoiseEngine, metric: string) => number | null;
}

/** Before any estimate: ρ is the default for every engine and no σ is known (learning state). */
export const DEFAULT_NOISE: NoiseParams = { rho: {}, sigma: () => null };

/** Builds the lookup from stored estimates; the latest estimate of each engine and metric wins. */
export function noiseParamsFrom(
  rows: readonly {
    readonly engine: NoiseEngine;
    readonly metric: string;
    readonly rho: number | null;
    readonly sigma: number | null;
  }[],
): NoiseParams {
  const rho: Partial<Record<Engine, number>> = {};
  const sigma = new Map<string, number>();
  for (const row of rows) {
    if (row.engine !== 'all' && row.rho !== null) rho[row.engine] = row.rho;
    if (row.sigma !== null) sigma.set(`${row.engine}\u0000${row.metric}`, row.sigma);
  }
  return { rho, sigma: (engine, metric) => sigma.get(`${engine}\u0000${metric}`) ?? null };
}

/** The design effect an engine's numbers use: measured ρ, or the default until then. */
export const engineDesignEffect = (params: NoiseParams, engine: Engine): number =>
  designEffect(params.rho[engine] ?? DEFAULT_RHO);
