import { addDays, dayOf, startOfDay, type Day } from './dates';

/**
 * A renewal that was not paid (step 15 section 4.8; F8-14, SP-33). The customer is told on days 1, 3 and 7
 * after the day it failed; on day 8 tracking pauses; 30 days after that the account closes and its data is
 * deleted, of which the email on day 8 gives notice.
 */

export const OVERDUE_EMAIL_DAYS = [1, 3, 7] as const;
export const PAUSE_DAY = 8;
/** How long the data of a paused or cancelled account is kept, and so the notice before it is deleted. */
export const KEEP_DAYS = 30;
/** A last word goes out this long before the data is deleted. */
export const LAST_NOTICE_DAYS = 7;

/** The days Razorpay itself charges a saved method again after a failure; it cannot be told other days. */
export const PROVIDER_RETRY_DAYS = [1, 2, 3] as const;

export interface OverdueDays {
  readonly failed: Day;
  readonly emails: readonly Day[];
  readonly pause: Day;
}

export function overdueDays(failedAt: Date): OverdueDays {
  const failed = dayOf(failedAt);
  return {
    failed,
    emails: OVERDUE_EMAIL_DAYS.map((after) => addDays(failed, after)),
    pause: addDays(failed, PAUSE_DAY),
  };
}

/** The number of the last email that is due by now, 1 to 3; 0 before the first. */
export function overdueEmailsDue(failedAt: Date, now: Date): number {
  const today = dayOf(now);
  return overdueDays(failedAt).emails.filter((day) => day <= today).length;
}

export const pauseIsDue = (failedAt: Date, now: Date): boolean => dayOf(now) >= overdueDays(failedAt).pause;

/** When an account that stopped at a moment closes and its data is deleted. */
export const closesAt = (stoppedAt: Date): Date => startOfDay(addDays(dayOf(stoppedAt), KEEP_DAYS));

/** When its last notice goes out. */
export const lastNoticeAt = (closes: Date): Date => startOfDay(addDays(dayOf(closes), -LAST_NOTICE_DAYS));
