import { periodDay } from '@cq/core';
import { dayOf, periodFrom, type Interval, type Period } from './dates';
import { shareOf } from './money';

/**
 * Changing a plan (step 15 section 4.7; F8-13, F8-16). A bigger plan starts at once and what is left of
 * the period is charged now; a smaller one waits for the renewal, so nothing that was paid for is lost.
 */

/** What a workspace pays, or would pay. */
export interface Terms {
  readonly planId: string;
  /** The plan's place in the list of plans: a bigger plan has a higher one. */
  readonly rank: number;
  readonly interval: Interval;
  /** The price of one interval, before tax. */
  readonly priceMinor: number;
}

/**
 * When a change takes effect. `now`: a bigger plan, or a year paid at once in place of months.
 * `renewal`: a smaller plan, or months in place of a year. A bigger plan by the month waits too for
 * somebody who has paid for a year.
 */
export function changeWhen(from: Terms, to: Terms): 'same' | 'now' | 'renewal' {
  if (from.planId === to.planId && from.interval === to.interval) return 'same';
  if (from.interval === 'year' && to.interval === 'month') return 'renewal';
  return to.rank > from.rank || (to.rank === from.rank && to.interval === 'year') ? 'now' : 'renewal';
}

export interface UpgradeQuote {
  /** Today is day `day` of the `days` in the period; `left` are still to come. */
  readonly day: number;
  readonly days: number;
  readonly left: number;
  /** What is charged now, before tax. */
  readonly netMinor: number;
  /**
   * What the old plan had left, taken off the first year when a change to annual starts a new period
   * today; null when the period stays as it is.
   */
  readonly creditMinor: number | null;
  /** The period the workspace is in afterwards. */
  readonly period: Period;
}

/** How far a period has come, as the usage meter counts it. */
export const progress = (period: Period, now: Date): { readonly day: number; readonly days: number } =>
  periodDay({ start: period.start.toISOString(), end: period.end.toISOString() }, now);

/**
 * What an upgrade costs now. By the same interval it is the days left at the difference in price:
 * (days − day) ÷ days × (new − old). To a year paid at once it is the year less what was paid for today
 * and the days after it, because the year starts today.
 */
export function quoteUpgrade(from: Terms, to: Terms, period: Period, now: Date): UpgradeQuote {
  const { day, days } = progress(period, now);
  const left = now >= period.end ? 0 : days - day;
  if (from.interval === to.interval)
    return {
      day,
      days,
      left,
      netMinor: shareOf(Math.max(0, to.priceMinor - from.priceMinor), left, days),
      creditMinor: null,
      period,
    };
  const credit = shareOf(from.priceMinor, now >= period.end ? 0 : left + 1, days);
  return {
    day,
    days,
    left,
    netMinor: Math.max(0, to.priceMinor - credit),
    creditMinor: credit,
    period: periodFrom(dayOf(now), to.interval),
  };
}

/** The least a payment page takes: one rupee, dollar or pound. */
export const LEAST_CHARGE_MINOR = 100;
