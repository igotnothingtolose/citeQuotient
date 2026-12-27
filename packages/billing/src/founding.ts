import { addDays, addMonths, dayOf, type Day, type Interval, type Period } from './dates';

/**
 * The founding price (step 15 section 4.5, F8-11): 40% off the list price for the first agencies, kept for
 * 24 months from the first payment at it. The database counts the places (`founding_places`).
 */

/** How many agencies get it, as `founding_places` has rows. */
export const FOUNDING_PLACES = 25;
export const FOUNDING_MONTHS = 24;
/** How long before the price changes the customer is told, as the founding terms promise. */
export const FOUNDING_NOTICE_DAYS = 30;

/** The day a founding price is no longer kept, when it was first paid on `day`. */
export const foundingUntil = (day: Day): Day => addMonths(day, FOUNDING_MONTHS);

/**
 * The renewal from which the list price counts: the first on or after the day the founding price ends. A
 * period that was paid at the founding price is never charged again.
 */
export function listPriceFrom(until: Day, period: Period, interval: Interval, anchor: number): Day {
  let renewal = dayOf(period.end);
  while (renewal < until) renewal = addMonths(renewal, interval === 'year' ? 12 : 1, anchor);
  return renewal;
}

/** The day the customer is told of it. */
export const foundingNoticeOn = (listPriceDay: Day): Day => addDays(listPriceDay, -FOUNDING_NOTICE_DAYS);
