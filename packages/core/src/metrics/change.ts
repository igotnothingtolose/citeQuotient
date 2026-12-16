import { Z_95, changeTest, meanChangeTest, type ChangeTest, type Moments } from './stats';
import type { Verdict } from './value';

/*
 * Changes in words (F2-11, DR-02; step 06 sections 4.3 and 4.7): the clustered z-test against last
 * week, and the empirical noise band from the 4-week repeat around the mean of the previous four
 * weeks. "Real change" only when both agree.
 */

/** The noise band is 2σ_repeat (section 4.4). */
export const NOISE_BAND_SIGMAS = 2;

/** The previous weeks a value is compared with for the noise band (section 4.7). */
export const BAND_WEEKS = 4;

export interface VerdictInput {
  /** This week's value and last week's, in the metric's unit (rates as fractions). */
  readonly value: number;
  readonly previous: number;
  /** The test of this week against last week; null when it cannot be run (no trials or no spread). */
  readonly test: ChangeTest | null;
  /**
   * The values of the previous weeks, most recent last; up to 4 are used. The band is centred on
   * their mean. Defaults to last week alone.
   */
  readonly history?: readonly number[];
  /** σ_repeat for this engine and metric, in the metric's unit; null until the repeat has measured it. */
  readonly sigma: number | null;
}

export interface VerdictResult {
  readonly verdict: Verdict;
  /** This week minus the mean of the previous weeks, the move the band is checked against. */
  readonly move: number;
  /** 2σ, or null when σ is not known yet. */
  readonly band: number | null;
}

/**
 * The verdict rule. Not significant (z_eff ≤ 1.96) is within normal swing whatever σ is. A
 * significant move is a real change only when it also exceeds the noise band; until the repeat
 * has measured σ it reads "baseline" (decision S06-05).
 */
export function changeVerdict(input: VerdictInput): VerdictResult {
  const history = (input.history && input.history.length > 0 ? input.history : [input.previous]).slice(
    -BAND_WEEKS,
  );
  const centre = history.reduce((total, value) => total + value, 0) / history.length;
  const move = input.value - centre;
  const band = input.sigma === null ? null : NOISE_BAND_SIGMAS * input.sigma;
  if (!input.test || input.test.z_eff <= Z_95) return { verdict: 'within_normal_swing', move, band };
  if (band === null) return { verdict: 'baseline', move, band };
  return { verdict: Math.abs(move) > band ? 'real_change' : 'within_normal_swing', move, band };
}

/** A rate this week against last week, with its counts. */
export function rateVerdict(input: {
  readonly current: { readonly x: number; readonly n: number };
  readonly previous: { readonly x: number; readonly n: number };
  readonly deff: number;
  readonly history?: readonly number[];
  readonly sigma: number | null;
}): VerdictResult & { readonly test: ChangeTest | null } {
  if (!(input.current.n > 0 && input.previous.n > 0)) throw new RangeError('both weeks need trials');
  const test = changeTest(input.previous, input.current, input.deff);
  const result = changeVerdict({
    value: input.current.x / input.current.n,
    previous: input.previous.x / input.previous.n,
    test,
    ...(input.history ? { history: input.history } : {}),
    sigma: input.sigma,
  });
  return { ...result, test };
}

/** A mean (average position) this week against last week. */
export function meanVerdict(input: {
  readonly current: Moments;
  readonly previous: Moments;
  readonly deff: number;
  readonly history?: readonly number[];
  readonly sigma: number | null;
}): VerdictResult & { readonly test: ChangeTest | null } {
  if (!(input.current.count > 0 && input.previous.count > 0)) throw new RangeError('both weeks need values');
  const test = meanChangeTest(input.previous, input.current, input.deff);
  const result = changeVerdict({
    value: input.current.sum / input.current.count,
    previous: input.previous.sum / input.previous.count,
    test,
    ...(input.history ? { history: input.history } : {}),
    sigma: input.sigma,
  });
  return { ...result, test };
}
