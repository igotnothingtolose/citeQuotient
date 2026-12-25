import { addDays, DAY_MS, dayOf, type Day, type Interval, type Period } from './dates';

/**
 * Renewals. A period that a saved card or mandate pays for renews by itself. One that is paid by a link
 * (section 4.6, F8-12) is asked for ahead of time, with a reminder 3 days before the renewal.
 */

export const REMINDER_DAYS = 3;
/** How long before the renewal the payment link goes out: longer for a year, which is a larger sum. */
export const LINK_AHEAD_DAYS: Readonly<Record<Interval, number>> = { month: 7, year: 30 };

export const linkOn = (period: Period, interval: Interval): Day =>
  addDays(dayOf(period.end), -LINK_AHEAD_DAYS[interval]);

export const reminderOn = (period: Period): Day => addDays(dayOf(period.end), -REMINDER_DAYS);

/**
 * How long before a renewal the provider learns that the plan ends or changes. A bank announces a debit a
 * day or two ahead, so it has to know before that; until then a customer can take it back without setting
 * up a new mandate.
 */
export const TELL_PROVIDER_DAYS = 3;

export const providerMustKnow = (chargedAt: Date, now: Date): boolean =>
  dayOf(now) >= addDays(dayOf(chargedAt), -TELL_PROVIDER_DAYS);

/** A bank may take its time over a debit. One it has neither paid nor refused by then was not paid. */
export const COLLECTED_WITHIN_DAYS = 2;
/** After a 29th, 30th or 31st the provider's next month can begin this much later than ours. */
export const PROVIDER_BEHIND_DAYS = 4;

/** Whether a charge that was due at a moment, and of which the provider says nothing, counts as failed. */
export function chargeIsLate(dueAt: Date, nextChargeAt: Date | null, now: Date): boolean {
  const days = (at: Date) => (at.getTime() - dueAt.getTime()) / DAY_MS;
  if (days(now) < COLLECTED_WITHIN_DAYS) return false;
  return !(nextChargeAt && nextChargeAt > now && days(nextChargeAt) <= PROVIDER_BEHIND_DAYS);
}
