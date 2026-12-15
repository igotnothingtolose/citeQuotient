import { RUNS_PER_CHECK } from '../scope';
import type { Interval } from './value';

/*
 * The statistics behind every range, interval and verdict (step 06 section 4.3; F2-18, F2-19).
 * Pure functions on counts; rates are fractions from 0 to 1.
 */

/** The two-sided 95% critical value used everywhere (Wilson, change test, MDC). */
export const Z_95 = 1.96;

/**
 * ρ, how alike the 3 runs of one prompt are, until the 4-week repeat measures it per engine
 * (section 4.4): the requirements' examples use 0.6, so DEFF = 1 + (3 − 1) × 0.6 = 2.2.
 */
export const DEFAULT_RHO = 0.6;

/** Project totals with at least this many prompts get the prompt-level bootstrap as their range (F2-19). */
export const BOOTSTRAP_MIN_PROMPTS = 20;
export const BOOTSTRAP_RESAMPLES = 1000;
/** Fixed, so the same answers always give the same interval (acceptance criterion 4). */
export const BOOTSTRAP_SEED = 20_261_204;

/** DEFF = 1 + (m − 1)ρ, with m runs per prompt. */
export function designEffect(rho: number = DEFAULT_RHO, runs: number = RUNS_PER_CHECK): number {
  if (!(rho >= 0 && rho <= 1)) throw new RangeError('ρ must be between 0 and 1');
  if (!(runs >= 1)) throw new RangeError('a prompt has at least one run');
  return 1 + (runs - 1) * rho;
}

/** n_eff = n ÷ DEFF. */
export const effectiveN = (n: number, deff: number): number => n / deff;

/** The Wilson score interval for x successes in n trials, n may be fractional (an effective n). */
export function wilson(p: number, n: number, z: number = Z_95): Interval | null {
  if (!(n > 0)) return null;
  const pHat = Math.min(1, Math.max(0, p));
  const z2 = z * z;
  const centre = pHat + z2 / (2 * n);
  const spread = z * Math.sqrt((pHat * (1 - pHat)) / n + z2 / (4 * n * n));
  const scale = 1 + z2 / n;
  return [Math.max(0, (centre - spread) / scale), Math.min(1, (centre + spread) / scale)];
}

/** The Wilson interval with the design effect: the same formula on n ÷ DEFF. */
export const wilsonWithDesignEffect = (p: number, n: number, deff: number): Interval | null =>
  wilson(p, effectiveN(n, deff));

export interface ChangeTest {
  /** p̂₂ − p̂₁: positive when the later value is higher. */
  readonly delta: number;
  readonly z: number;
  /** z ÷ √DEFF. */
  readonly z_eff: number;
}

/**
 * The clustered two-proportion z-test (section 4.3): z = (p̂₁ − p̂₂) ÷ √(p̄(1 − p̄)(1/n₁ + 1/n₂))
 * with the pooled p̄, then z_eff = z ÷ √DEFF. Returned as the size of the move; `delta` keeps
 * its sign. Null when either side has no trials or both are 0% or 100% (no variance to test).
 */
export function changeTest(
  before: { readonly x: number; readonly n: number },
  after: { readonly x: number; readonly n: number },
  deff: number,
): ChangeTest | null {
  if (!(before.n > 0 && after.n > 0)) return null;
  const p1 = before.x / before.n;
  const p2 = after.x / after.n;
  const pooled = (before.x + after.x) / (before.n + after.n);
  const variance = pooled * (1 - pooled) * (1 / before.n + 1 / after.n);
  if (!(variance > 0)) return null;
  const z = Math.abs(p1 - p2) / Math.sqrt(variance);
  return { delta: p2 - p1, z, z_eff: z / Math.sqrt(deff) };
}

/** Sums that describe a set of numbers, so means and variances can be pooled and compared. */
export interface Moments {
  readonly count: number;
  readonly sum: number;
  readonly sum_sq: number;
}

export const momentsOf = (values: readonly number[]): Moments => ({
  count: values.length,
  sum: values.reduce((total, value) => total + value, 0),
  sum_sq: values.reduce((total, value) => total + value * value, 0),
});

/** The sample variance (n − 1); 0 for fewer than two values. */
export function varianceOf(moments: Moments): number {
  if (moments.count < 2) return 0;
  const mean = moments.sum / moments.count;
  return Math.max(0, (moments.sum_sq - moments.count * mean * mean) / (moments.count - 1));
}

/**
 * The same clustered test for a change in a mean, such as average position (decision S06-07):
 * z = |x̄₁ − x̄₂| ÷ √(s₁²/n₁ + s₂²/n₂), z_eff = z ÷ √DEFF. Null without two values on each side
 * or without any spread.
 */
export function meanChangeTest(before: Moments, after: Moments, deff: number): ChangeTest | null {
  if (before.count < 2 || after.count < 2) return null;
  const m1 = before.sum / before.count;
  const m2 = after.sum / after.count;
  const variance = varianceOf(before) / before.count + varianceOf(after) / after.count;
  if (!(variance > 0)) return null;
  const z = Math.abs(m1 - m2) / Math.sqrt(variance);
  return { delta: m2 - m1, z, z_eff: z / Math.sqrt(deff) };
}

/** MDC ≈ 1.96 √(2p(1 − p) ÷ n_eff): the smallest change the test can tell from noise. */
export function minimumDetectableChange(p: number, nEff: number): number | null {
  if (!(nEff > 0)) return null;
  return Z_95 * Math.sqrt((2 * p * (1 - p)) / nEff);
}

export interface MdcInput {
  /** Non-branded prompts the client tracks. */
  readonly prompts: number;
  /** The rate the change is measured around; the requirements use 35%. */
  readonly p?: number;
  readonly engines?: number;
  readonly runs?: number;
  /** Share of requested answers that come back valid; the requirements use 98%. */
  readonly validShare?: number;
  readonly deff?: number;
}

/** Per client, from its own non-branded prompts (F2-05, F2-16): the change needed to count as real. */
export function mdcForPrompts(input: MdcInput): number | null {
  const n =
    input.prompts * (input.engines ?? 4) * (input.runs ?? RUNS_PER_CHECK) * (input.validShare ?? 0.98);
  return minimumDetectableChange(input.p ?? 0.35, effectiveN(n, input.deff ?? designEffect()));
}

/** A small, fast, seeded generator (mulberry32): the same seed gives the same sequence everywhere. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The value at a fraction of the way through sorted numbers, interpolating between neighbours. */
export function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) throw new RangeError('no values');
  const position = (sorted.length - 1) * fraction;
  const below = Math.floor(position);
  const above = Math.ceil(position);
  const low = sorted[below] ?? 0;
  const high = sorted[above] ?? low;
  return low + (high - low) * (position - below);
}

/** One cluster's contribution to a ratio: the sums over one prompt's answers. */
export interface RatioCluster {
  readonly numerator: number;
  readonly denominator: number;
}

/**
 * The prompt-level bootstrap (F2-19): resample the prompts with replacement, recompute the ratio
 * of sums each time, and take the 2.5th and 97.5th percentiles. Resamples whose denominator is 0
 * are skipped. Null when there are fewer clusters than the minimum or no resample has a ratio.
 */
export function bootstrapRatio(
  clusters: readonly RatioCluster[],
  options: { readonly resamples?: number; readonly seed?: number; readonly minClusters?: number } = {},
): Interval | null {
  const resamples = options.resamples ?? BOOTSTRAP_RESAMPLES;
  if (clusters.length < (options.minClusters ?? BOOTSTRAP_MIN_PROMPTS)) return null;
  const random = seededRandom(options.seed ?? BOOTSTRAP_SEED);
  const ratios: number[] = [];
  for (let i = 0; i < resamples; i++) {
    let numerator = 0;
    let denominator = 0;
    for (let j = 0; j < clusters.length; j++) {
      const cluster = clusters[Math.floor(random() * clusters.length)];
      if (!cluster) continue;
      numerator += cluster.numerator;
      denominator += cluster.denominator;
    }
    if (denominator > 0) ratios.push(numerator / denominator);
  }
  if (ratios.length === 0) return null;
  ratios.sort((a, b) => a - b);
  return [percentile(ratios, 0.025), percentile(ratios, 0.975)];
}

export const mean = (values: readonly number[]): number | null =>
  values.length === 0 ? null : values.reduce((total, value) => total + value, 0) / values.length;

/** The sample standard deviation (n − 1); null for fewer than two values. */
export function standardDeviation(values: readonly number[]): number | null {
  if (values.length < 2) return null;
  return Math.sqrt(varianceOf(momentsOf(values)));
}
