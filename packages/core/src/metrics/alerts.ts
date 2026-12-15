import { NOISE_BAND_SIGMAS } from './change';
import { Z_95, changeTest, type ChangeTest } from './stats';
import type { Tally } from './reports';

/*
 * The maths of F7's share-of-voice drop (step 06 section 4.3; the rule's settings, quiet hours and
 * messages are step 14's). Trials are brand mentions: x is the client's mentions, n all mentions.
 */

/** The drop must be at least 3 points. */
export const SOV_DROP_MIN_POINTS = 0.03;
/** μ is the mean of the previous 4 checks; fewer than that is the learning state (F7-08). */
export const SOV_DROP_PREVIOUS_CHECKS = 4;

export type SovDropOutcome = 'fires' | 'no_alert' | 'learning';

export interface SovDrop {
  readonly outcome: SovDropOutcome;
  /** μ, the mean share of voice over the previous checks. */
  readonly mu: number | null;
  /** This check's share of voice. */
  readonly x: number | null;
  /** Δ = μ − x: positive for a drop. */
  readonly delta: number | null;
  /** The test of this check against the previous checks pooled. */
  readonly test: ChangeTest | null;
  /** 2σ_repeat, or null while σ is unknown. */
  readonly band: number | null;
}

/**
 * Fires when Δ ≥ 3 points, z_eff ≥ 1.96 and Δ > 2σ_repeat. Learning while fewer than 4 previous
 * checks have a value or σ is not yet measured. Daily prompts need two drops in a row (step 14).
 */
export function sovDrop(input: {
  readonly previous: readonly Tally[];
  readonly current: Tally;
  readonly deff: number;
  readonly sigma: number | null;
}): SovDrop {
  const previous = input.previous.filter((check) => check.n > 0).slice(-SOV_DROP_PREVIOUS_CHECKS);
  const x = input.current.n > 0 ? input.current.x / input.current.n : null;
  const mu =
    previous.length === 0
      ? null
      : previous.reduce((total, check) => total + check.x / check.n, 0) / previous.length;
  const delta = mu === null || x === null ? null : mu - x;
  const band = input.sigma === null ? null : NOISE_BAND_SIGMAS * input.sigma;
  const pooled = previous.reduce((total, check) => ({ x: total.x + check.x, n: total.n + check.n }), {
    x: 0,
    n: 0,
  });
  const test = x === null || pooled.n === 0 ? null : changeTest(pooled, input.current, input.deff);
  if (previous.length < SOV_DROP_PREVIOUS_CHECKS || band === null || delta === null)
    return { outcome: 'learning', mu, x, delta, test, band };
  const fires = delta >= SOV_DROP_MIN_POINTS - 1e-12 && test !== null && test.z_eff >= Z_95 && delta > band;
  return { outcome: fires ? 'fires' : 'no_alert', mu, x, delta, test, band };
}
