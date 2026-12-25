import type { Engine } from '../scope';
import type { StoredCell } from './cells';
import { NOISE_BAND_SIGMAS } from './change';
import { movedCells, type Tally } from './reports';
import { Z_95, changeTest, type ChangeTest } from './stats';

/*
 * The maths of F7's share-of-voice drop (step 06 section 4.3; step 14 section 4.2). Trials are brand
 * mentions: x is the client's mentions, n all mentions. `sovDrop` is the test itself; below it is what
 * a check may be compared with, and when it may not be judged at all. What is said about a drop, and
 * how often, is `@cq/alerts`'s.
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
 * checks have a value or σ is not yet measured. Daily prompts need two drops in a row (`judgeSov`).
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

// What a check is compared with ----------------------------------------------------------------------

/** One check of a project, as one of its five series sees it (one engine, or all of them). */
export interface SovCheck {
  /** The day it was asked on: for a week of prompts, the last of them. */
  readonly on: string;
  readonly tally: Tally;
  /** Valid answers, and the answers asked for. */
  readonly valid: number;
  readonly requested: number;
  /** Some of its answers never came back (F2-20). */
  readonly partial: boolean;
  /** The prompts it asked, as versions: an edited prompt is another one. */
  readonly prompts: readonly string[];
}

/**
 * How far back the 4 previous checks may lie. A check that came in partial, or without a mention, is
 * passed over rather than counted as one of them, and after a month's pause there is nothing recent
 * enough to call normal.
 */
export const SOV_LOOK_BACK_DAYS = 56;

/** Below this share of its normal valid answers a check says nothing about the client (section 4.7). */
export const COVERAGE_ALERT_SHARE = 0.8;

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string): number =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;

const samePrompts = (a: SovCheck, b: SovCheck): boolean => {
  const own = new Set(a.prompts);
  const others = new Set(b.prompts);
  return own.size === others.size && [...own].every((prompt) => others.has(prompt));
};

/** Whether a check can stand beside another: complete, with a value, and of the same prompts. */
const isUsable = (check: SovCheck, beside: SovCheck): boolean =>
  !check.partial && check.tally.n > 0 && samePrompts(check, beside);

/**
 * The earlier checks one can be compared with: complete, with a value, recent, and of the same prompts.
 * So when the prompt set changes the baseline starts again and the series is back in its learning state
 * (F7-09), and one week that missed a prompt breaks nothing. The last 4, oldest first.
 */
export const comparableChecks = (current: SovCheck, before: readonly SovCheck[]): SovCheck[] =>
  before
    .filter((check) => isUsable(check, current) && daysBetween(check.on, current.on) <= SOV_LOOK_BACK_DAYS)
    .slice(-SOV_DROP_PREVIOUS_CHECKS);

/** This check's share of valid answers against the mean of the checks it is compared with. */
export interface CoverageCheck {
  readonly now: number;
  /** Null when there is nothing to compare with yet. */
  readonly normal: number | null;
  /** Under 80% of normal: a matter for us, not for the client. */
  readonly low: boolean;
}

export function coverageOfCheck(current: SovCheck, earlier: readonly SovCheck[]): CoverageCheck {
  const share = (check: SovCheck): number => (check.requested === 0 ? 0 : check.valid / check.requested);
  const now = share(current);
  const normal =
    earlier.length === 0 ? null : earlier.reduce((total, check) => total + share(check), 0) / earlier.length;
  return { now, normal, low: normal !== null && now < COVERAGE_ALERT_SHARE * normal - 1e-12 };
}

// The judgement ---------------------------------------------------------------------------------------

/**
 * - `low_coverage`: too few valid answers to say anything, which we look into ourselves;
 * - `partial`: some of its answers never came back, so nothing is said (F7-09);
 * - `learning`: fewer than 4 checks to compare with, or σ not measured yet (F7-08);
 * - `no_alert` and `fires`: judged.
 */
export type SovOutcome = 'low_coverage' | 'partial' | SovDropOutcome;

export interface SovJudgement {
  readonly outcome: SovOutcome;
  /** The check judged; for daily prompts, its last 3 days read together. */
  readonly check: SovCheck;
  readonly drop: SovDrop;
  readonly coverage: CoverageCheck;
  /** The checks it was compared with, oldest first. */
  readonly earlier: readonly SovCheck[];
  /** Complete checks still to come before the rule can judge one: "available after N more checks". */
  readonly checks_left: number;
  /** Enough checks, but how much this engine swings by itself is not measured yet. */
  readonly swing_unknown: boolean;
}

export interface SovRule {
  readonly deff: number;
  /** σ_repeat of the series' engine, or null until the repeat has measured it. */
  readonly sigma: number | null;
  /** Drops in a row it takes: 1 for weekly prompts, 2 for daily ones (F7-02). */
  readonly in_a_row?: 1 | 2;
}

/**
 * Judges the last of a series' checks (oldest first). Coverage is looked at first: when an engine stops
 * answering, every brand drops, and that is no news about the client but something for us to look into,
 * also when it leaves the check partial (section 4.7). Two drops in a row are two drops from the same
 * normal: both are judged against the 4 checks before the first, or a drop that lasts would hide itself
 * in its own baseline.
 */
export function judgeSov(checks: readonly SovCheck[], rule: SovRule): SovJudgement {
  const current = checks.at(-1);
  if (!current) throw new RangeError('there is no check to judge');
  const inARow = rule.in_a_row ?? 1;
  const earlier = comparableChecks(current, checks.slice(0, -inARow));
  const coverage = coverageOfCheck(current, earlier);
  const drop = sovDrop({
    previous: earlier.map((check) => check.tally),
    current: current.tally,
    deff: rule.deff,
    sigma: rule.sigma,
  });
  const usable = earlier.length + checks.slice(-inARow).filter((check) => isUsable(check, current)).length;
  const judged = {
    check: current,
    drop,
    coverage,
    earlier,
    checks_left: Math.max(0, SOV_DROP_PREVIOUS_CHECKS + inARow - 1 - usable),
    swing_unknown: rule.sigma === null,
  };
  if (coverage.low) return { ...judged, outcome: 'low_coverage' };
  if (current.partial) return { ...judged, outcome: 'partial' };
  if (drop.outcome !== 'fires' || inARow === 1) return { ...judged, outcome: drop.outcome };
  const first = judgeSov(checks.slice(0, -1), { ...rule, in_a_row: 1 });
  return { ...judged, outcome: first.outcome === 'fires' ? 'fires' : 'no_alert' };
}

// Daily prompts ---------------------------------------------------------------------------------------

/**
 * A daily prompt's value is read over its last 3 daily checks (S06-06), so two values share no answer
 * only when they lie 3 checks apart. The rule compares such values alone: today's with the ones 3, 6, 9
 * and 12 checks back, and "two in a row" are two of them (S14-04).
 */
export const DAILY_READING_CHECKS = 3;

/** The learning state is a project's first 4 weeks (F7-08), however often it is asked. */
export const DAILY_LEARNING_CHECKS = 28;

/**
 * The readings a series of daily checks gives, oldest first, ending with the last day's. Each day comes
 * with the value of its own last 3 checks, as it is stored; a reading is partial when one of its days
 * is, and counts another set of prompts when one of its days does.
 */
export function dailyReadings(days: readonly SovCheck[]): SovCheck[] {
  const readings: SovCheck[] = [];
  for (let end = days.length - 1; end >= DAILY_READING_CHECKS - 1; end -= DAILY_READING_CHECKS) {
    const own = days.slice(end - DAILY_READING_CHECKS + 1, end + 1);
    const last = own[own.length - 1]!;
    readings.unshift({
      ...last,
      partial: own.some((day) => day.partial),
      prompts: [...new Set(own.flatMap((day) => day.prompts))].sort(),
    });
  }
  return readings;
}

/** How many daily checks asked the same prompts as today's, today's included, as far back as counts. */
function dailyChecksSame(days: readonly SovCheck[]): number {
  const today = days.at(-1);
  if (!today) return 0;
  return days.filter((day) => samePrompts(day, today) && daysBetween(day.on, today.on) <= SOV_LOOK_BACK_DAYS)
    .length;
}

/** Judges today's reading of a project's daily prompts: two drops in a row, after 4 weeks (F7-02, F7-08). */
export function judgeDailySov(days: readonly SovCheck[], rule: Omit<SovRule, 'in_a_row'>): SovJudgement {
  const readings = dailyReadings(days);
  const judged = judgeSov(readings.length > 0 ? readings : days, { ...rule, in_a_row: 2 });
  const young = Math.max(0, DAILY_LEARNING_CHECKS - dailyChecksSame(days));
  const settled = judged.outcome === 'fires' || judged.outcome === 'no_alert';
  return {
    ...judged,
    checks_left: Math.max(young, judged.checks_left * DAILY_READING_CHECKS),
    outcome: settled && young > 0 ? 'learning' : judged.outcome,
  };
}

// Who gained -------------------------------------------------------------------------------------------

/** The rival that came into the most prompts since the check before: "PipeLoop gained 6 prompts". */
export interface Gained {
  readonly brand_id: string;
  readonly name: string;
  readonly prompts: number;
}

/**
 * A rival gains a prompt when it goes from none of its runs to at least 2 of 3, and loses it the other
 * way round, as a report counts the client's (F6-13). What counts here is the difference, on one engine
 * or, over all of them, by prompt. Null when no rival gained any. Level rivals: the one named in more
 * of the week's answers.
 */
export function mostGained(input: {
  readonly now: readonly StoredCell[];
  readonly before: readonly StoredCell[];
  readonly engine: Engine | null;
  readonly rivals: readonly { readonly id: string; readonly name: string }[];
}): Gained | null {
  const inScope = (cells: readonly StoredCell[]) =>
    cells.filter((cell) => !cell.branded && (input.engine === null || cell.engine === input.engine));
  const now = inScope(input.now);
  const before = inScope(input.before);
  const prompts = (cells: readonly StoredCell[]) => new Set(cells.map((cell) => cell.prompt_id)).size;
  const mentions = (key: string): number =>
    now.reduce((most, cell) => {
      const own = cell.brands.find((brand) => brand.key === key);
      return Math.max(most, own?.week_mentions ?? 0);
    }, 0);
  const [first] = input.rivals
    .map((rival) => {
      const { won, lost } = movedCells(before, now, rival.id);
      return {
        brand_id: rival.id,
        name: rival.name,
        prompts: prompts(won) - prompts(lost),
        mentions: mentions(rival.id),
      };
    })
    .filter((rival) => rival.prompts > 0)
    .sort((a, b) => b.prompts - a.prompts || b.mentions - a.mentions || a.name.localeCompare(b.name));
  return first ? { brand_id: first.brand_id, name: first.name, prompts: first.prompts } : null;
}
