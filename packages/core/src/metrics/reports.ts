import { brandInCell, type Cell } from './gaps';
import { Z_95, changeTest, type ChangeTest } from './stats';
import type { Verdict } from './value';

/*
 * Client reports and the before-and-after view (F5-12, F6-13; step 06 section 4.3): wins and
 * losses between two periods, the month-on-month test, and before and after a fix is done.
 */

export interface WinsAndLosses {
  /** The client went from 0 runs to at least 2 of 3. */
  readonly wins: number;
  /** From at least 2 of 3 runs to 0. */
  readonly losses: number;
  /** Other moves (to or from 1 run, or between 1 and 2): "unsettled" and not counted. */
  readonly unsettled: number;
  readonly net: number;
}

/** The cells behind them, as they are this period, in the order given. */
export interface MovedCells<T extends Cell> {
  readonly won: readonly T[];
  readonly lost: readonly T[];
  readonly unsettled: number;
}

const WIN_RUNS = 2;

/**
 * Which questions a client won and lost on which engine (F6-13): its presence in each cell this period
 * against the previous one, matched by prompt and engine. Cells without a value on either side are not
 * compared.
 */
export function movedCells<T extends Cell>(
  previous: readonly Cell[],
  current: readonly T[],
  clientKey: string,
): MovedCells<T> {
  const before = new Map(previous.map((cell) => [`${cell.prompt_id}\u0000${cell.engine}`, cell]));
  const won: T[] = [];
  const lost: T[] = [];
  let unsettled = 0;
  for (const cell of current) {
    const old = before.get(`${cell.prompt_id}\u0000${cell.engine}`);
    if (!old || old.state || cell.state) continue;
    const k0 = brandInCell(old, clientKey)?.k ?? 0;
    const k1 = brandInCell(cell, clientKey)?.k ?? 0;
    if (k0 === 0 && k1 >= WIN_RUNS) won.push(cell);
    else if (k0 >= WIN_RUNS && k1 === 0) lost.push(cell);
    else if (k0 !== k1 && !(k0 >= WIN_RUNS && k1 >= WIN_RUNS)) unsettled += 1;
  }
  return { won, lost, unsettled };
}

/** F6's wins and losses, counted. */
export function winsAndLosses(
  previous: readonly Cell[],
  current: readonly Cell[],
  clientKey: string,
): WinsAndLosses {
  const { won, lost, unsettled } = movedCells(previous, current, clientKey);
  return { wins: won.length, losses: lost.length, unsettled, net: won.length - lost.length };
}

/** Counts behind a rate over a window: x of n. */
export interface Tally {
  readonly x: number;
  readonly n: number;
}

/**
 * Month on month (F6-13): this month's total against last month's with the clustered z-test; a
 * rise or fall is reported only when it is significant (z_eff > 1.96).
 */
export function monthOnMonth(
  previous: Tally,
  current: Tally,
  deff: number,
): { readonly verdict: Verdict; readonly test: ChangeTest | null } {
  const test = changeTest(previous, current, deff);
  return { verdict: test && test.z_eff > Z_95 ? 'real_change' : 'within_normal_swing', test };
}

/** A before-and-after verdict needs this much "after" data, else "too early to tell". */
export const BEFORE_AFTER_MIN_AFTER_WEEKS = 2;
export const BEFORE_AFTER_MIN_RUNS = 100;

export interface BeforeAfterWindow {
  /** Brand mentions in the window's runs. */
  readonly mentions: number;
  /** Valid runs (answers) in the window. */
  readonly runs: number;
  /** Weeks of data in the window. */
  readonly weeks: number;
}

export interface BeforeAfter {
  /** Δ = mentions after ÷ runs after − mentions before ÷ runs before. */
  readonly delta: number | null;
  readonly test: ChangeTest | null;
  readonly verdict: Verdict;
}

/**
 * Before and after a fix (F5-12, F6-13): the 4 weeks before it was marked done against weeks 2–5
 * after, with the design effect. A verdict needs at least 2 weeks of "after" data and 100 runs in
 * each window; otherwise "too early to tell".
 */
export function beforeAfter(before: BeforeAfterWindow, after: BeforeAfterWindow, deff: number): BeforeAfter {
  const delta =
    before.runs > 0 && after.runs > 0 ? after.mentions / after.runs - before.mentions / before.runs : null;
  if (
    after.weeks < BEFORE_AFTER_MIN_AFTER_WEEKS ||
    before.runs < BEFORE_AFTER_MIN_RUNS ||
    after.runs < BEFORE_AFTER_MIN_RUNS
  )
    return { delta, test: null, verdict: 'too_early_to_tell' };
  const test = changeTest({ x: before.mentions, n: before.runs }, { x: after.mentions, n: after.runs }, deff);
  return { delta, test, verdict: test && test.z_eff > Z_95 ? 'real_change' : 'within_normal_swing' };
}

const DAY_MS = 86_400_000;

/** Monday 00:00 UTC of the week holding the time (weeks run Monday to Sunday, rule 9). */
export function weekStart(at: Date): Date {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const sinceMonday = (day.getUTCDay() + 6) % 7;
  return new Date(day.getTime() - sinceMonday * DAY_MS);
}

/** The week starts as `YYYY-MM-DD`, the way metric rows store them. */
export const weekKey = (at: Date): string => weekStart(at).toISOString().slice(0, 10);

/**
 * The before-and-after windows for an action marked done at `done`: week 0 is the week it was
 * done in; "before" is weeks −4 to −1 and "after" weeks 2 to 5 (week 1 is left for engines to
 * catch up). Each window is [from, to) in UTC.
 */
export function beforeAfterWindows(done: Date): {
  readonly before: { readonly from: Date; readonly to: Date };
  readonly after: { readonly from: Date; readonly to: Date };
} {
  const week0 = weekStart(done).getTime();
  const week = (n: number): Date => new Date(week0 + n * 7 * DAY_MS);
  return { before: { from: week(-4), to: week(0) }, after: { from: week(2), to: week(6) } };
}
