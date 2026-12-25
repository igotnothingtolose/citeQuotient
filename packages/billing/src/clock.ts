import { dayOf, type Day, type Interval, type Period } from './dates';
import { foundingNoticeOn } from './founding';
import { pauseIsDue } from './overdue';
import { linkOn, providerMustKnow } from './renewal';

/**
 * What time does to a plan that is paid for (step 15 sections 4.2 and 4.5 to 4.8; F8-11 to F8-14). The
 * worker takes a plan's next step, and the one after it, until nothing is due.
 *
 * - `end`: it was cancelled, and what was paid for is over;
 * - `pause`: its renewal is still not paid on day 8;
 * - `roll`: its period is over, and the next one begins on what was chosen for it;
 * - `stop_mandate`: the provider has to know that it must not charge the renewal: the plan ends then, or
 *   costs something else;
 * - `overdue`: the period that has begun is not paid for, and nothing is about to pay for it;
 * - `list_price`: the renewal is the first at the list price;
 * - `ask`: nothing pays for the renewal by itself, so a payment page is made for it.
 */
export const BILLING_STEPS = [
  'end',
  'pause',
  'roll',
  'stop_mandate',
  'overdue',
  'list_price',
  'ask',
] as const;
export type BillingStep = (typeof BILLING_STEPS)[number];

/** A plan that is paid for, with what pays for its renewal. */
export interface RunningPlan {
  readonly status: 'active' | 'past_due';
  readonly period: Period;
  /** The end of the last period that is paid for. */
  readonly paidUntil: Date;
  /** It was cancelled, so it runs until what is paid for is over. */
  readonly ending: boolean;
  readonly overdueSince: Date | null;
  /** Until when the founding price is kept; null at the list price. */
  readonly foundingUntil: Day | null;
  /** Something else was chosen for the renewal, or the list price waits for it. */
  readonly changes: boolean;
  readonly renewalInterval: Interval;
  /** What the mandate has to charge next, tax included; null while our or the customer's details are missing. */
  readonly renewalMinor: number | null;
  /** What it does charge; null without a mandate that lives. */
  readonly mandateMinor: number | null;
  /** A payment page is being made or open, or could not be made a while ago. */
  readonly asked: boolean;
}

export function nextStep(plan: RunningPlan, now: Date): BillingStep | null {
  const { status, period, paidUntil, ending, renewalMinor, mandateMinor } = plan;
  const today = dayOf(now);
  const unpaid = paidUntil <= period.start;
  const byMandate = mandateMinor !== null;

  if (ending && !unpaid && now >= period.end && now >= paidUntil) return 'end';
  // While the bank is still being asked for this period's money, a cancel waits for its answer.
  if (ending && unpaid && !(byMandate && status === 'active')) return 'end';
  if (plan.overdueSince && status === 'past_due' && pauseIsDue(plan.overdueSince, now)) return 'pause';
  if (now >= period.end) return 'roll';

  const wrong = renewalMinor !== null && mandateMinor !== renewalMinor;
  if (byMandate && (ending ? !unpaid : wrong) && providerMustKnow(paidUntil, now)) return 'stop_mandate';
  if (unpaid && status === 'active') return byMandate ? null : 'overdue';
  if (ending) return null;

  const renewsNext = paidUntil.getTime() === period.end.getTime();
  const renewal = dayOf(period.end);
  if (
    renewsNext &&
    !plan.changes &&
    plan.foundingUntil !== null &&
    renewal >= plan.foundingUntil &&
    today >= foundingNoticeOn(renewal)
  )
    return 'list_price';
  if (byMandate || plan.asked || renewalMinor === null) return null;
  return unpaid || (renewsNext && today >= linkOn(period, plan.renewalInterval)) ? 'ask' : null;
}
